// The Away Chess notifier: watches the game contract and sends the notifications players asked for
// (signed up on the website through /api/push, kept in Upstash Redis). Nothing promotional, ever:
//
//   games  someone sat down at your board; a cup opponent opened a game you can take; your last opponent
//          wants a rematch; your move, in a game without a clock
//   cups   to the players in a tournament: half an hour before the start time its host picked, and when
//          the host starts it (not to anyone on a self-chosen break)
//   open   to everyone else: someone created a game and is still waiting for an opponent 15 seconds later.
//          Not tournament games, not to anyone the stake isn't allowed for (a break, a freeze, a limit), and
//          at most one every 5 minutes to each player
//
// Environment: KV_REST_API_URL, KV_REST_API_TOKEN (the same store as the website), VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY (the website has the public one as NEXT_PUBLIC_VAPID_PUBLIC_KEY), VAPID_SUBJECT (the
// site's https address, which push services contact if something goes wrong; default https://test.awaychess.com), CHAIN (monad for mainnet, localhost, testnet by default), RPC_URL,
// CHESS_ADDRESS / TOURNAMENTS_ADDRESS / NAMES_ADDRESS, STATE_FILE, NOTIFY_INTERVAL_SECONDS (default 4),
// NOTIFY_STARTS_SECONDS (how often start times are read from the store, default 60), NOTIFY_OPEN_DELAY_SECONDS
// (15) and NOTIFY_OPEN_EVERY_SECONDS (300) for waiting games, NOTIFY_DRY_RUN=1 (log instead of sending).
//
//   node --no-warnings tools/notify/notify.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseAbi, parseAbiItem } from "viem";
import * as webpush from "web-push";
import { MONAD_MAINNET, MONAD_TESTNET } from "../../src/deployments.ts";
import { isPushEndpoint, keys } from "../../src/lib/pushShared.ts";
import { REMIND_AT, REMIND_MIN_PLAYERS, startsKey } from "../../src/lib/startTime.ts";
import { chessAbi, readGames, STATUS, target } from "../risk/chain.mjs";

const extraAbi = parseAbi([
  "function selfExcludedUntil(address) view returns (uint64)",
  "function count() view returns (uint256)",
  "function get(uint256) view returns (address host, string name, uint256 stake, uint32 clockBase, uint32 clockIncrement, uint64 createdAt, uint256 firstGameId, bool started, address[] players)",
  "function getPrize(uint256) view returns (uint256 entryFee, uint8 prizeMode, uint64 deadline, uint256 pot, bool settled, bool cancelled, uint16 recorded, uint16[] playerPoints, uint256[] prizes)",
  "function namesOf(address[]) view returns (string[])",
  "function stakeAllowed(address, uint256) view returns (bool)",
]);
const EVENTS_ABI = [
  parseAbiItem("event GameCreated(uint256 indexed gameId, address indexed white, uint256 stake)"),
  parseAbiItem("event PlayerJoined(uint256 indexed gameId, address indexed black)"),
  parseAbiItem("event MoveMade(uint256 indexed gameId, address indexed player, uint16 move, uint8 captured, uint256 value)"),
];
const STARTED = parseAbiItem("event Started(uint256 indexed id, uint256 firstGameId, uint64 deadline)");

const OPEN_DELAY_MS = 15_000; // a game joined at once (a friend with the link) is nobody else's business
const OPEN_EVERY_MS = 5 * 60_000; // at most one "game waiting" notification per player in this time
const NO_STAKE = 39n; // the stake a no-stake tournament game carries (src/lib/tournaments.ts)
const MAX_RANGE = 90n; // Monad's RPC answers getLogs for at most 100 blocks
const RECENT_TOURNAMENTS = 20;

const lower = (a) => a.toLowerCase();
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// ---- Messages (pure, tested in notify.test.mjs) ----

/** The creator of a game someone just joined: who sat down, and which colour they have. */
export function seatedMessage({ gameId, joinerName, creatorIsWhite }) {
  return {
    title: `${joinerName} sat down`,
    body: creatorIsWhite ? "Your game has started. You're White: your move, and your clock is running." : "Your game has started. You're Black: they move first.",
    url: `/?game=${gameId}`,
    tag: `game-${gameId}`,
  };
}

/** "5 tUSD", "0.5 USDC"; the smallest stake is a no-stake game. */
export function stakeText(stake, symbol, decimals = 6) {
  if (BigInt(stake) <= NO_STAKE) return "no stake";
  return `${(Number(stake) / 10 ** decimals).toFixed(2).replace(/\.?0+$/, "")} ${symbol}`;
}

/** Everyone else: a game is waiting for an opponent. One tag, so a newer one replaces the last on the device. */
export function openGameMessage({ gameId, creatorName, stake, clock }) {
  return {
    title: `Game waiting: ${stake}, ${clock}`,
    body: `${creatorName} is looking for an opponent. Tap to join.`,
    url: `/?game=${gameId}`,
    tag: "open-game",
  };
}

/**
 * Once per chain: devices signed up before "open" existed get it, so every player hears about waiting games
 * until they switch it off. Returns how many devices changed.
 */
export async function addOpenTopic(run, k) {
  const [first] = await run(["SET", `${k.all}:open-added`, "1", "NX"]);
  if (first !== "OK") return 0;
  const [players] = await run(["SMEMBERS", k.all]);
  let changed = 0;
  for (const p of players ?? []) {
    const [list] = await run(["HGETALL", k.player(p)]);
    for (let i = 0; i + 1 < (list?.length ?? 0); i += 2) {
      try {
        const device = JSON.parse(list[i + 1]);
        if (!Array.isArray(device.topics) || device.topics.includes("open")) continue;
        await run(["HSET", k.player(p), list[i], JSON.stringify({ ...device, topics: [...device.topics, "open"] })]);
        changed++;
      } catch {}
    }
  }
  return changed;
}

const REMATCH_WINDOW = 3600; // seconds after a game's last move in which a new game at its stake is a rematch

/**
 * Whether a new game is a rematch, as the app reads it: the creator's previous game was a finished game at
 * the same stake, within the last hour. Returns the opponent of that game, or null.
 */
export function rematchOf({ gameId, creator, stake, games, now }) {
  const ZERO = "0x0000000000000000000000000000000000000000";
  const mine = games.filter((g) => BigInt(g.id) < BigInt(gameId) && g.black !== ZERO && [lower(g.white), lower(g.black)].includes(lower(creator)));
  const last = mine.reduce((m, g) => (m === null || g.id > m.id ? g : m), null);
  if (!last || Number(last.status) !== STATUS.Finished || BigInt(last.stake) !== BigInt(stake) || now - last.lastMoveAt > REMATCH_WINDOW) return null;
  return lower(last.white) === lower(creator) ? last.black : last.white;
}

export function rematchMessage({ gameId, creatorName }) {
  return { title: `${creatorName} wants a rematch`, body: "Same stake, colours swapped. Tap to play.", url: `/?game=${gameId}`, tag: `game-${gameId}` };
}

export function cupGameMessage({ gameId, creatorName, cup }) {
  return {
    title: `${creatorName} is ready to play`,
    body: `They opened your game in ${cup}. The first opponent to sit down plays them.`,
    url: `/?game=${gameId}`,
    tag: `cup-${gameId}`,
  };
}

export function yourMoveMessage({ gameId, moverName }) {
  return { title: "Your move", body: `${moverName} has moved in your game without a clock.`, url: `/?game=${gameId}`, tag: `game-${gameId}` };
}

/** To a tournament's players before it starts. `seconds` is how long is left; the host is told what only they can do. */
export function cupReminder({ id, name, seconds, host = false }) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return { title: `${name} starts in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`, body: host ? "You're the host: press Start once everyone is in." : "Be ready when the host starts it.", url: `/tournaments?t=${id}`, tag: `tournament-${id}` };
}

export function cupStarted({ id, name }) {
  return { title: `${name} has started`, body: "Your games are ready. Open it and press Play.", url: `/tournaments?t=${id}`, tag: `tournament-${id}` };
}

/** Remembers one reminder. A start time the host moves is a new one, so its players hear about it again. */
export const reminderKey = ({ id, startsAt }, lead) => `${id}@${startsAt}@${lead}`;

/**
 * The reminders due at `now` (unix seconds): for each tournament, the latest of 30, 5 and 1 minute before
 * its start that has passed, if not sent yet. One at a time: a notifier that was down sends the one that
 * matters now, not all three.
 */
export function dueReminders(now, reminded, starts) {
  return starts.flatMap((s) => {
    const passed = REMIND_AT.filter((lead) => now >= s.startsAt - lead);
    if (now >= s.startsAt || passed.length === 0) return [];
    const lead = Math.min(...passed);
    return reminded.includes(reminderKey(s, lead)) ? [] : [{ ...s, lead }];
  });
}

/**
 * The cup players to tell about a game `creator` just opened: the tournament is running, the game counts
 * for it (same stake, after its first game), and they have not played the creator yet.
 */
export function cupOpponents({ tournament, gameId, creator, stake, games }) {
  const t = tournament;
  const players = t.players.map(lower);
  if (!t.started || !players.includes(lower(creator)) || stake !== t.stake || BigInt(gameId) < t.firstGameId) return [];
  const played = new Set();
  for (const g of games) {
    if (BigInt(g.id) < t.firstGameId || g.stake !== t.stake) continue;
    if (g.status !== STATUS.Active && g.status !== STATUS.Finished) continue;
    const [w, b] = [lower(g.white), lower(g.black)];
    if (w === lower(creator)) played.add(b);
    if (b === lower(creator)) played.add(w);
  }
  return players.filter((p) => p !== lower(creator) && !played.has(p));
}

// ---- Storage ----

export function connectStore({ url, token }) {
  return async function run(...commands) {
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`store answered ${res.status}`);
    const out = await res.json();
    const failed = out.find((r) => r.error);
    if (failed) throw new Error(`store: ${failed.error}`);
    return out.map((r) => r.result);
  };
}

/**
 * Sends `message` to every device of `player` signed up for `topic`. Devices the push service says are
 * gone (404, 410) are forgotten. Returns how many were sent.
 */
export async function notify({ run, k, send, player, topic, message, ttl, testHost, log = console.log }) {
  const [list] = await run(["HGETALL", k.player(player)]);
  let sent = 0;
  for (let i = 0; i + 1 < (list?.length ?? 0); i += 2) {
    const id = list[i];
    let device;
    try {
      device = JSON.parse(list[i + 1]);
    } catch {
      continue;
    }
    if (!device.topics?.includes(topic)) continue;
    if (!isPushEndpoint(device.subscription?.endpoint, testHost)) continue; // checked on the way in too
    try {
      await send(device.subscription, JSON.stringify(message), { TTL: ttl, urgency: "high", timeout: 10_000 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        await run(["HDEL", k.player(player), id], ["DEL", k.device(id)]);
        const [left] = await run(["HLEN", k.player(player)]);
        if (Number(left) === 0) await run(["SREM", k.all, player]);
        log(`forgot a device of ${short(player)} (push service answered ${e.statusCode})`);
      } else log(`push to ${short(player)} failed: ${e.statusCode ?? ""} ${e.body ?? e.message}`.trim());
    }
  }
  return sent;
}

// ---- The watcher ----

function config() {
  const t = target();
  const live = process.env.CHAIN === "monad" ? MONAD_MAINNET : process.env.CHAIN === "localhost" ? {} : MONAD_TESTNET;
  return {
    ...t,
    tournaments: process.env.TOURNAMENTS_ADDRESS ?? (live.tournaments || undefined),
    names: process.env.NAMES_ADDRESS ?? (live.names || undefined),
    stateFile: process.env.STATE_FILE ?? "tools/notify/.state.json",
    interval: Number(process.env.NOTIFY_INTERVAL_SECONDS ?? 4) * 1000,
    startsEvery: Number(process.env.NOTIFY_STARTS_SECONDS ?? 60) * 1000,
    dryRun: process.env.NOTIFY_DRY_RUN === "1",
    testHost: process.env.CHAIN === "localhost" ? process.env.PUSH_TEST_HOST : undefined,
    symbol: process.env.TOKEN_SYMBOL ?? (process.env.CHAIN === "monad" ? "USDC" : "tUSD"),
    decimals: Number(process.env.TOKEN_DECIMALS ?? 6),
    openDelay: Number(process.env.NOTIFY_OPEN_DELAY_SECONDS ?? OPEN_DELAY_MS / 1000) * 1000,
    openEvery: Number(process.env.NOTIFY_OPEN_EVERY_SECONDS ?? OPEN_EVERY_MS / 1000) * 1000,
  };
}

async function main() {
  const c = config();
  if (!c.chess) throw new Error("No game contract: set CHESS_ADDRESS.");
  const kvUrl = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const kvToken = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!kvUrl || !kvToken) throw new Error("Set KV_REST_API_URL and KV_REST_API_TOKEN (the website's Upstash store).");
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) throw new Error("Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.");
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "https://test.awaychess.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);

  const run = connectStore({ url: kvUrl, token: kvToken });
  const k = keys(c.chain.id);
  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const send = c.dryRun ? async (sub, payload) => log(`dry run: would send ${payload}`) : (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
  const read = (address, abi, functionName, args) => c.public.readContract({ address, abi, functionName, args });

  // State: which contract and block we are up to, and the tournaments already reminded about.
  let state = existsSync(c.stateFile) ? JSON.parse(readFileSync(c.stateFile, "utf8")) : {};
  if (lower(state.chess ?? "") !== lower(c.chess)) state = { chess: c.chess, nextBlock: null, reminded: [] };
  const save = () => writeFileSync(c.stateFile, JSON.stringify(state, null, 1)); // also the uptime heartbeat

  const names = new Map();
  async function nameOf(a) {
    if (!names.has(lower(a)) && c.names) {
      const [n] = await read(c.names, extraAbi, "namesOf", [[a]]).catch(() => [""]);
      if (n) names.set(lower(a), n);
    }
    return names.get(lower(a)) ?? short(a);
  }
  const noClock = new Map(); // gameId -> true when the game has no clock (never changes)
  async function hasNoClock(id) {
    if (!noClock.has(id)) {
      const [base] = await read(c.chess, chessAbi, "getClock", [id]);
      noClock.set(id, Number(base) === 0);
    }
    return noClock.get(id);
  }

  async function runningCups() {
    if (!c.tournaments) return [];
    const count = Number(await read(c.tournaments, extraAbi, "count"));
    const out = [];
    for (let i = count - 1; i >= 0 && i >= count - RECENT_TOURNAMENTS; i--) {
      const [host, name, stake, , , , firstGameId, started, players] = await read(c.tournaments, extraAbi, "get", [BigInt(i)]);
      if (!started) continue;
      const [, , deadline, , settled, cancelled] = await read(c.tournaments, extraAbi, "getPrize", [BigInt(i)]);
      if (settled || cancelled || (deadline > 0n && Number(deadline) * 1000 < Date.now())) continue;
      out.push({ id: i, host, name, stake, firstGameId, started, players });
    }
    return out;
  }

  const games = (player, message, ttl) => notify({ run, k, send, player: lower(player), topic: "games", message, ttl, testHost: c.testHost, log });

  /** Sends each player in a tournament the message `messageFor` gives for them (none: skipped), leaving out players on a break they chose. */
  async function tellPlayers({ players, messageFor, ttl }) {
    let sent = 0;
    for (const p of players) {
      const message = messageFor(p);
      if (!message) continue;
      const until = await read(c.chess, extraAbi, "selfExcludedUntil", [p]).catch(() => 0n);
      if (Number(until) * 1000 > Date.now()) continue;
      sent += await notify({ run, k, send, player: lower(p), topic: "cups", message, ttl, testHost: c.testHost, log });
    }
    return sent;
  }

  async function handle(ev) {
    if (ev.eventName === "Started") {
      const id = ev.args.id;
      const [host, name, , , , , , , players] = await read(c.tournaments, extraAbi, "get", [id]);
      const n = await tellPlayers({ players, messageFor: (p) => (lower(p) === lower(host) ? null : cupStarted({ id, name })), ttl: 1800 }); // the host pressed the button
      return log(`tournament ${id}: told ${n} device(s) it started`);
    }
    const id = ev.args.gameId;
    if (ev.eventName === "PlayerJoined") {
      const [white, black] = await read(c.chess, chessAbi, "getGame", [id]);
      const joiner = ev.args.black;
      const creator = lower(white) === lower(joiner) ? black : white;
      const n = await games(creator, seatedMessage({ gameId: id, joinerName: await nameOf(joiner), creatorIsWhite: lower(creator) === lower(white) }), 300);
      if (n) log(`game ${id}: told ${short(creator)} someone sat down`);
    } else if (ev.eventName === "GameCreated") {
      const creator = ev.args.white;
      const cups = (await runningCups()).filter((t) => t.players.some((p) => lower(p) === lower(creator)) && t.stake === ev.args.stake);
      if (!cups.length) {
        // A rematch goes to the last opponent only; any other game, to everyone once it has waited a moment.
        const { games: recent } = await readGames(c, Math.max(0, Number(id) - 200));
        const opponent = rematchOf({ gameId: id, creator, stake: ev.args.stake, games: recent, now: Date.now() / 1000 });
        if (opponent) {
          const n = await games(opponent, rematchMessage({ gameId: id, creatorName: await nameOf(creator) }), 900);
          if (n) log(`game ${id}: told ${short(opponent)} about the rematch`);
        } else waiting.push({ id, creator, due: Date.now() + c.openDelay });
        return;
      }
      const from = Number(cups.reduce((m, t) => (t.firstGameId < m ? t.firstGameId : m), cups[0].firstGameId));
      const { games: all } = await readGames(c, from);
      for (const t of cups) {
        for (const p of cupOpponents({ tournament: t, gameId: id, creator, stake: ev.args.stake, games: all })) {
          const n = await games(p, cupGameMessage({ gameId: id, creatorName: await nameOf(creator), cup: t.name }), 900);
          if (n) log(`game ${id}: told ${short(p)} a cup opponent is ready`);
        }
      }
    } else if (ev.eventName === "MoveMade") {
      if (!(await hasNoClock(id))) return;
      const [white, black, , , , status] = await read(c.chess, chessAbi, "getGame", [id]);
      if (Number(status) !== STATUS.Active) return;
      const mover = ev.args.player;
      const other = lower(mover) === lower(white) ? black : white;
      await games(other, yourMoveMessage({ gameId: id, moverName: await nameOf(mover) }), 86_400);
    }
  }

  // Games just created, told to everyone else once they've waited OPEN_DELAY_MS without an opponent.
  const waiting = [];
  const lastOpen = new Map(); // player -> when they were last told about a waiting game
  async function announceWaiting() {
    while (waiting.length && waiting[0].due <= Date.now()) {
      const { id, creator } = waiting.shift();
      const [, , stake, , , status] = await read(c.chess, chessAbi, "getGame", [id]);
      if (Number(status) !== STATUS.Open) continue;
      const [base, increment] = await read(c.chess, chessAbi, "getClock", [id]);
      const message = openGameMessage({
        gameId: id,
        creatorName: await nameOf(creator),
        stake: stakeText(stake, c.symbol, c.decimals),
        clock: Number(base) === 0 ? "no clock" : `${Number(base) / 60} + ${Number(increment)}`,
      });
      const [players] = await run(["SMEMBERS", k.all]);
      let told = 0;
      for (const p of players ?? []) {
        if (lower(p) === lower(creator) || Date.now() - (lastOpen.get(p) ?? 0) < c.openEvery) continue;
        // Not to anyone who couldn't take the seat: on a break, frozen, or the stake above their limit.
        if (!(await read(c.chess, extraAbi, "stakeAllowed", [p, stake]).catch(() => false))) continue;
        const n = await notify({ run, k, send, player: lower(p), topic: "open", message, ttl: 600, testHost: c.testHost, log });
        if (n) {
          lastOpen.set(p, Date.now());
          told++;
        }
      }
      log(`game ${id}: told ${told} player(s) it's waiting for an opponent`);
    }
  }

  let startsReadAt = 0;
  let starts = [];
  async function remindCups() {
    if (!c.tournaments) return;
    if (Date.now() - startsReadAt >= c.startsEvery) {
      const [list] = await run(["HGETALL", startsKey(c.chain.id, c.tournaments)]);
      starts = [];
      for (let i = 0; i + 1 < (list?.length ?? 0); i += 2) starts.push({ id: list[i], startsAt: Number(list[i + 1]) });
      startsReadAt = Date.now();
    }
    for (const s of dueReminders(Date.now() / 1000, state.reminded, starts)) {
      const [host, name, , , , , , started, players] = await read(c.tournaments, extraAbi, "get", [BigInt(s.id)]);
      const [, , , , , cancelled] = await read(c.tournaments, extraAbi, "getPrize", [BigInt(s.id)]);
      state.reminded = [...state.reminded, reminderKey(s, s.lead)].slice(-500);
      save(); // before sending: a restart must not remind twice
      if (started || cancelled) continue;
      if (players.length < REMIND_MIN_PLAYERS) {
        log(`tournament ${s.id}: ${players.length} player(s), not on yet: no reminder`);
        continue;
      }
      const seconds = s.startsAt - Date.now() / 1000;
      const n = await tellPlayers({ players, messageFor: (p) => cupReminder({ id: s.id, name, seconds, host: lower(p) === lower(host) }), ttl: Math.max(60, Math.floor(seconds)) });
      log(`tournament ${s.id}: reminded ${n} device(s)`);
    }
  }

  const added = await addOpenTopic(run, k).catch((e) => log(`could not add "new games" to existing sign-ups: ${e.message}`));
  if (added) log(`"new games" switched on for ${added} existing device(s)`);
  log(`notifier watching ${c.chess} on chain ${c.chain.id}${c.dryRun ? " (dry run)" : ""}`);
  for (;;) {
    try {
      const head = await c.public.getBlockNumber();
      if (state.nextBlock === null) state.nextBlock = head.toString();
      let from = BigInt(state.nextBlock);
      while (from <= head) {
        const to = from + MAX_RANGE - 1n < head ? from + MAX_RANGE - 1n : head;
        const logs = await c.public.getLogs({ address: c.tournaments ? [c.chess, c.tournaments] : c.chess, events: [...EVENTS_ABI, STARTED], fromBlock: from, toBlock: to });
        for (const ev of logs) {
          try {
            await handle(ev);
          } catch (e) {
            log(`event ${ev.eventName} ${ev.args.gameId ?? ev.args.id}: ${e.shortMessage ?? e.message}`);
          }
        }
        from = to + 1n;
        state.nextBlock = from.toString();
      }
      await remindCups();
      await announceWaiting();
      save();
    } catch (e) {
      log(`pass failed: ${e.shortMessage ?? e.message}`);
    }
    await new Promise((r) => setTimeout(r, c.interval));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
