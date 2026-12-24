// The Away Chess risk service: the off-chain half of the fair-play trust layer in DegenChess.sol.
//
// Each pass it reads every newly finished game from the contract and
//   1. checks both players' moves against Stockfish (if a binary is available),
//   2. looks for collusion between pairs of accounts (one-way results, quick losses),
//   3. posts every new flag to Discord, and on a strong flag freezes the accounts involved
//      (the contract bounds a freeze to 14 days, with a 7-day cooldown, so a false alarm costs a wait),
//   4. promotes players who have built a clean record to a higher trust tier (bigger stakes, shorter hold).
// It never penalizes on its own: taking a game's winnings is a human decision, made with
// `penalize` below after reading the game.
//
//   node tools/risk/risk-watch.mjs                 watch, a pass every RISK_INTERVAL_SECONDS (default 300)
//   node tools/risk/risk-watch.mjs once            one pass
//   node tools/risk/risk-watch.mjs status <addr>   an account's tier, limits and flags
//   node tools/risk/risk-watch.mjs tier <addr> <0-3>
//   node tools/risk/risk-watch.mjs freeze <addr> <hours>
//   node tools/risk/risk-watch.mjs unfreeze <addr>
//   node tools/risk/risk-watch.mjs penalize <gameId> <cheater>
//   node tools/risk/risk-watch.mjs policy <tier> <maxStake tokens> <hold hours>   (owner key only)
//   node tools/risk/risk-watch.mjs anticheat       what the anti-cheat service has said so far
//   node tools/risk/risk-watch.mjs ratings         every player's rating from our games beside their chess.com one
//   node tools/risk/risk-watch.mjs replay          run every finished game through it and print; saves nothing
//
// Env: RISK_PRIVATE_KEY (the contract's riskOperator; without it the service only reports),
// DISCORD_RISK_WEBHOOK or DISCORD_ALERTS_WEBHOOK, STOCKFISH_PATH, ENGINE_DEPTH, RISK_AUTO_FREEZE (default 1),
// RISK_FREEZE_HOURS (default 72), RISK_DRY_RUN=1 (decide and report, send nothing), STATE_FILE,
// ANTICHEAT_URL + ANTICHEAT_KEY (the anti-cheat service, see anticheat.mjs; off when unset), ANTICHEAT_MODE
// ("trial", the default: post its verdicts to Discord and do nothing else; "review": a hold or worse also goes on
// the account's record, so it isn't promoted until a person has looked. Neither ever freezes an account),
// APP_URL (for links), CHAIN=localhost + CHESS_ADDRESS for a local chain, TOKEN_DECIMALS (default 6).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createWalletClient, http, isAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { analyse, connect, describe, isNews, moveLog, report, ServiceDown, standings, verdicts } from "./anticheat.mjs";
import { chessAbi, readChessCom, readClock, readGames, readLimits, readMoves, readSeeds, STATUS, target, toUci } from "./chain.mjs";
import { openEngine } from "./engine.mjs";
import { describeRating, farAbove, ownRatings, rateGames, SETTLED_DEVIATION } from "./ratings.mjs";
import { moveTimes } from "./times.mjs";
import { DEFAULTS, careerVerdict, counts, engineScore, engineVerdict, pairFlags, promotions } from "./signals.mjs";

const cfg = DEFAULTS;
const STATE_FILE = process.env.STATE_FILE ?? "tools/risk/.state.json";
const APP_URL = process.env.APP_URL ?? "https://test.awaychess.com";
const DRY = process.env.RISK_DRY_RUN === "1";
const AUTO_FREEZE = process.env.RISK_AUTO_FREEZE !== "0";
const FREEZE_HOURS = Number(process.env.RISK_FREEZE_HOURS ?? 72);
const INTERVAL = Number(process.env.RISK_INTERVAL_SECONDS ?? 300) * 1000;
const DECIMALS = Number(process.env.TOKEN_DECIMALS ?? 6);

const ANTICHEAT_MODE = process.env.ANTICHEAT_MODE ?? "trial";
const anticheat = process.env.ANTICHEAT_URL ? connect({ url: process.env.ANTICHEAT_URL, key: process.env.ANTICHEAT_KEY ?? "" }) : null;
const ANTICHEAT_MIN_PLIES = 20;
const ANTICHEAT_BUDGET = 240_000; // per pass, so a backlog never starves the rest of the service

const t = target();
if (!t.chess) throw new Error("CHESS_ADDRESS is required on a local chain");
const key = process.env.RISK_PRIVATE_KEY;
const wallet = key ? createWalletClient({ account: privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`), chain: t.chain, transport: http(t.rpc) }) : null;

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const gameLink = (id) => `${APP_URL}/?game=${id}`;
const log = (...a) => console.log(new Date().toISOString(), ...a);

function loadState() {
  const empty = { cursor: 0, finished: [], engine: {}, flags: [], anticheat: { games: {}, reported: {}, down: 0 }, ratingNotes: {} };
  if (!existsSync(STATE_FILE)) return empty;
  const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  s.finished = s.finished.map((g) => ({ ...g, stake: BigInt(g.stake) }));
  return { ...empty, ...s };
}

function saveState(s) {
  writeFileSync(STATE_FILE, JSON.stringify({ ...s, finished: s.finished.map((g) => ({ ...g, stake: g.stake.toString() })) }, null, 1));
}

async function alert(text) {
  log(text.replace(/\n/g, " | "));
  const url = process.env.DISCORD_RISK_WEBHOOK ?? process.env.DISCORD_ALERTS_WEBHOOK;
  if (!url || DRY) return;
  await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: text.slice(0, 1900) }) }).catch((e) =>
    log("discord failed:", e.message)
  );
}

async function send(functionName, args) {
  if (!wallet) throw new Error("RISK_PRIVATE_KEY is not set");
  if (DRY) return log(`[dry run] ${functionName}(${args.map(String).join(", ")})`);
  const hash = await wallet.writeContract({ address: t.chess, abi: chessAbi, functionName, args });
  const receipt = await t.public.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`${functionName} reverted (${hash})`);
  log(`${functionName} ok ${hash}`);
  return hash;
}

/** Freeze, unless the account is already frozen or still in its cooldown. */
async function tryFreeze(player, why) {
  const limits = (await readLimits(t, [player])).get(player.toLowerCase());
  const now = Math.floor(Date.now() / 1000);
  if (!limits) return "could not read limits";
  if (limits.frozenUntil > now) return "already frozen";
  if (limits.frozenUntil !== 0 && now < limits.frozenUntil + 7 * 86400) return "in freeze cooldown: review by hand";
  if (!wallet) return "no risk key: freeze by hand";
  try {
    await send("freeze", [player, BigInt(now + FREEZE_HOURS * 3600)]);
    return `frozen for ${FREEZE_HOURS}h (${why})`;
  } catch (e) {
    return `freeze failed: ${e.shortMessage ?? e.message}`;
  }
}

async function analyseGame(engine, game) {
  const moves = (await readMoves(t, game.id)).map(Number);
  if (moves.length < cfg.skipPlies + cfg.minAnalysedMoves * 2) return [];
  const played = moves.map(toUci);
  const evals = await engine.analyse(played);
  return [0, 1].map((side) => ({ side, player: side === 0 ? game.white : game.black, score: engineScore(evals, played, side, cfg) }));
}

/** One finished game through the anti-cheat service: its verdicts, or why it was left out. */
async function askAnticheat(game, ratings) {
  const clock = await readClock(t, game.id);
  // It was built on blitz games. Days-long games also can't be timed, and a missing time reads as suspicious.
  if (clock.base === 0) return { skipped: "no clock" };
  const stamps = await moveTimes(t, game);
  if (!stamps) return { skipped: "move times not found" };
  const uci = (await readMoves(t, game.id)).map(Number).map(toUci);
  const d = describe({ contract: t.chess, game, uci, stamps, ratings, clock });
  log(`anti-cheat: game ${game.id}, ${d.moves.length} moves, ${clock.base / 60}+${clock.increment}, sent`);
  const result = await analyse(anticheat, d);
  for (const line of moveLog(result, game.id)) log(`anti-cheat: ${line}`);
  return { verdicts: verdicts(result, await standings(anticheat, result), ratings) };
}

/** Send every game it hasn't seen, oldest first: the service builds each player's history in that order. */
async function anticheatPass(state) {
  const seen = state.anticheat.games;
  const queue = state.finished.filter((g) => !(g.id in seen) && g.moveCount >= ANTICHEAT_MIN_PLIES).sort((a, b) => a.lastMoveAt - b.lastMoveAt);
  if (!queue.length) return;
  log(`anti-cheat: ${queue.length} game(s) to check`);
  const seeds = await readSeeds(t, [...new Set(state.finished.flatMap((g) => [g.white, g.black]))]);
  const ratings = rateGames(state.finished, seeds);
  const own = ownRatings(state.finished, seeds);
  const until = Date.now() + ANTICHEAT_BUDGET;
  for (const g of queue) {
    if (Date.now() > until) break;
    let outcome;
    try {
      outcome = await askAnticheat(g, ratings.get(g.id));
      if (state.anticheat.down) await alert("**Anti-cheat service is back.** Catching up on the games it missed.");
      state.anticheat.down = 0;
    } catch (e) {
      if (e instanceof ServiceDown) {
        // Keep the game for the next pass, and say so once rather than every five minutes.
        state.anticheat.down++;
        log(`anti-cheat down: ${e.message}`);
        if (state.anticheat.down === 3) await alert(`**Anti-cheat service is not answering** (${e.message}). ${queue.length} game(s) waiting; our own checks still run.`);
        return;
      }
      outcome = { skipped: `error: ${(e.shortMessage ?? e.message).slice(0, 160)}` };
    }
    seen[g.id] = outcome;
    if (outcome.skipped) log(`anti-cheat left out game ${g.id}: ${outcome.skipped}`);
    for (const v of outcome.verdicts ?? []) {
      const news = isNews(v, state.anticheat.reported[v.player]);
      state.anticheat.reported[v.player] = v.severity; // also when it falls, so a later rise is news again
      if (!news) continue;
      await alert(report(v, { gameId: g.id, link: gameLink(g.id), trial: ANTICHEAT_MODE !== "review", rating: describeRating(own.get(v.player.toLowerCase()), seeds.get(v.player.toLowerCase())) }));
      if (ANTICHEAT_MODE === "review" && v.severity >= 2) {
        state.flags.push({ key: `anticheat:${g.id}:${v.player}`, kind: "anticheat", severity: "watch", players: [v.player], gameId: g.id, detail: v.reasons.join("; "), at: new Date().toISOString() });
      }
    }
    saveState(state);
  }
}

function printVerdicts(games) {
  const rows = Object.entries(games).flatMap(([id, o]) =>
    o.skipped
      ? [{ game: id, player: "", account: `left out: ${o.skipped}` }]
      : o.verdicts.map((v) => ({ game: id, player: short(v.player), "this game": v.gameFlag, account: v.accountFlag, score: v.cheatScore, points: v.points, "engine %": v.engineMatchPct, moves: v.countedMoves, rating: `${v.rating}${v.ratingUnsure ? "?" : ""}` }))
  );
  console.table(rows);
}

async function pass(state, engine) {
  const { count, games } = await readGames(t, state.cursor);
  const known = new Set(state.finished.map((g) => g.id));
  const fresh = games.filter((g) => g.status === STATUS.Finished && !known.has(g.id));
  // The cursor stops at the oldest game that can still change.
  const open = games.find((g) => g.status === STATUS.Open || g.status === STATUS.Active);
  state.cursor = open ? open.id : count;

  const newFlags = [];
  const flagKeys = new Set(state.flags.map((f) => f.key));
  const addFlag = (f) => {
    if (flagKeys.has(f.key)) return;
    flagKeys.add(f.key);
    f.at = new Date().toISOString();
    state.flags.push(f);
    newFlags.push(f);
  };

  for (const g of fresh) {
    state.finished.push({ id: g.id, white: g.white, black: g.black, stake: g.stake, result: g.result, moveCount: g.moveCount, lastMoveAt: g.lastMoveAt });
    if (!engine || !counts(g, cfg)) continue;
    try {
      for (const { player, score } of await analyseGame(engine, g)) {
        const k = player.toLowerCase();
        const career = (state.engine[k] ??= { moves: 0, matches: 0, games: 0 });
        career.moves += score.moves;
        career.matches += score.matches;
        career.games += score.moves > 0 ? 1 : 0;
        const verdict = engineVerdict(score, cfg);
        if (verdict) {
          addFlag({
            key: `engine:${g.id}:${k}`,
            kind: "engine",
            severity: verdict,
            players: [player],
            gameId: g.id,
            detail: `${Math.round(score.match * 100)}% engine moves, ${score.acpl.toFixed(1)} avg centipawn loss over ${score.moves} moves`,
          });
        }
        if (careerVerdict(career, cfg)) {
          addFlag({
            key: `engine-career:${k}:${Math.floor(career.moves / 100)}`,
            kind: "engine-career",
            severity: "strong",
            players: [player],
            gameId: g.id,
            detail: `${Math.round((career.matches / career.moves) * 100)}% engine moves over ${career.moves} moves in ${career.games} games`,
          });
        }
      }
    } catch (e) {
      log(`engine failed on game ${g.id}: ${e.message}`);
    }
  }

  for (const f of pairFlags(state.finished, cfg)) addFlag({ key: `${f.kind}:${f.players.join(":")}`, ...f, gameId: null });

  for (const f of newFlags) {
    const who = f.players.map(short).join(" vs ");
    let action = "alert only";
    if (f.severity === "strong" && AUTO_FREEZE) {
      // A pair flag freezes both sides: the money is on its way from one to the other.
      const outcomes = [];
      for (const p of f.players) outcomes.push(`${short(p)}: ${await tryFreeze(p, f.kind)}`);
      action = outcomes.join("; ");
    }
    await alert(
      [
        `**Fair play: ${f.kind}** (${f.severity}) ${who}`,
        f.detail,
        f.gameId !== null ? gameLink(f.gameId) : null,
        `Action: ${action}`,
        f.severity === "strong" ? `Review the game(s); to rule, \`node tools/risk/risk-watch.mjs penalize <gameId> <cheater>\`` : null,
      ]
        .filter(Boolean)
        .join("\n")
    );
  }

  if (anticheat) {
    try {
      await anticheatPass(state);
    } catch (e) {
      log(`anti-cheat pass failed: ${e.shortMessage ?? e.message}`);
    }
  }

  // Promotions: everyone with a counted game, minus anyone ever flagged.
  const players = [...new Set(state.finished.flatMap((g) => [g.white.toLowerCase(), g.black.toLowerCase()]))];

  // Ratings from our games alone, until they settle, beside the chess.com rating each player linked.
  if (fresh.length) {
    const linked = await readSeeds(t, players);
    const own = ownRatings(state.finished, linked);
    for (const p of new Set(fresh.flatMap((g) => [g.white.toLowerCase(), g.black.toLowerCase()]))) log(`rating: ${short(p)} ${describeRating(own.get(p), linked.get(p))}`);
    for (const [p, r] of own) {
      if (state.ratingNotes[p] || !farAbove(r, linked.get(p))) continue;
      state.ratingNotes[p] = new Date().toISOString();
      await alert(`**Rating check** ${short(p)} plays far above the chess.com rating they linked: ${describeRating(r, linked.get(p))}. Not a flag on its own: look at it with their games (`status ${p}`).`);
    }
  }
  if (players.length) {
    const flagged = new Set(state.flags.flatMap((f) => f.players.map((p) => p.toLowerCase())));
    const limits = await readLimits(t, players);
    const tiers = new Map([...limits].map(([p, l]) => [p, l.tier]));
    const chessCom = await readChessCom(t, players);
    for (const [tier, list] of promotions(state.finished, tiers, flagged, chessCom, cfg)) {
      log(`promote ${list.length} to tier ${tier}: ${list.map(short).join(", ")}`);
      if (!wallet) continue;
      for (let i = 0; i < list.length; i += 100) {
        try {
          await send("setTrustTier", [list.slice(i, i + 100), tier]);
        } catch (e) {
          log(`promotion failed: ${e.shortMessage ?? e.message}`);
        }
      }
    }
  }

  saveState(state);
  log(`pass done: ${fresh.length} newly finished, ${newFlags.length} new flags, cursor ${state.cursor}/${count}`);
}

async function command(cmd, args) {
  const addr = (a) => {
    if (!isAddress(a ?? "")) throw new Error(`not an address: ${a}`);
    return a;
  };
  switch (cmd) {
    case "status": {
      const a = addr(args[0]);
      const [tier, maxStake, hold, frozen] = await t.public.readContract({ address: t.chess, abi: chessAbi, functionName: "limitsOf", args: [a] });
      const state = loadState();
      console.log({
        tier,
        maxStake: maxStake > 2n ** 255n ? "unlimited" : maxStake.toString(),
        payoutHoldHours: hold / 3600,
        frozenUntil: frozen ? new Date(Number(frozen) * 1000).toISOString() : "never",
        engine: state.engine[a.toLowerCase()] ?? null,
        rating: await (async () => {
          const linked = await readSeeds(t, [...new Set(state.finished.flatMap((g) => [g.white, g.black]))]);
          return describeRating(ownRatings(state.finished, linked).get(a.toLowerCase()), linked.get(a.toLowerCase()));
        })(),
        flags: state.flags.filter((f) => f.players.some((p) => p.toLowerCase() === a.toLowerCase())),
      });
      return;
    }
    case "tier":
      return send("setTrustTier", [[addr(args[0])], Number(args[1])]);
    case "freeze":
      return send("freeze", [addr(args[0]), BigInt(Math.floor(Date.now() / 1000) + Number(args[1]) * 3600)]);
    case "unfreeze":
      return send("unfreeze", [addr(args[0])]);
    case "penalize":
      return send("penalize", [BigInt(args[0]), addr(args[1])]);
    case "anticheat":
      return printVerdicts(loadState().anticheat.games);
    case "ratings": {
      const state = loadState();
      const linked = await readSeeds(t, [...new Set(state.finished.flatMap((g) => [g.white, g.black]))]);
      const own = ownRatings(state.finished, linked);
      const rows = [...own].sort((a, b) => b[1].rating - a[1].rating).map(([p, r]) => ({
        player: short(p),
        "our rating": Math.round(r.rating),
        "±": Math.round(r.deviation),
        games: r.games,
        settled: r.deviation <= SETTLED_DEVIATION ? "yes" : "not yet",
        "chess.com": linked.get(p) ?? "",
        gap: linked.get(p) && r.games ? Math.round(r.rating - linked.get(p)) : "",
      }));
      return console.table(rows);
    }
    case "replay": {
      if (!anticheat) throw new Error("set ANTICHEAT_URL and ANTICHEAT_KEY");
      const finished = (await readGames(t)).games.filter((g) => g.status === STATUS.Finished);
      const ratings = rateGames(finished, await readSeeds(t, [...new Set(finished.flatMap((g) => [g.white, g.black]))]));
      const out = {};
      for (const g of finished.filter((g) => g.moveCount >= ANTICHEAT_MIN_PLIES).sort((a, b) => a.lastMoveAt - b.lastMoveAt)) out[g.id] = await askAnticheat(g, ratings.get(g.id));
      return printVerdicts(out);
    }
    case "policy":
      return send("setTierPolicy", [Number(args[0]), args[1] === "unlimited" ? 2n ** 256n - 1n : parseUnits(args[1], DECIMALS), Number(args[2]) * 3600]);
  }
  throw new Error(`unknown command ${cmd}`);
}

const [cmd = "watch", ...args] = process.argv.slice(2);
if (cmd === "watch" || cmd === "once") {
  const engine = await openEngine();
  log(`risk service on ${t.chain.name}, game contract ${t.chess}; engine ${engine ? "on" : "OFF (no Stockfish binary)"}; anti-cheat ${anticheat ? ANTICHEAT_MODE : "off"}; key ${wallet ? wallet.account.address : "none (report only)"}${DRY ? "; DRY RUN" : ""}`);
  const state = loadState();
  for (;;) {
    try {
      await pass(state, engine);
    } catch (e) {
      log("pass failed:", e.shortMessage ?? e.message);
    }
    if (cmd === "once") break;
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
  engine?.close();
} else {
  await command(cmd, args);
}
