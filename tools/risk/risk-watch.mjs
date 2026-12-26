// The Away Chess risk service: the off-chain half of the fair-play trust layer in DegenChess.sol.
//
// Each pass it reads every newly finished game from the contract and
//   1. checks both players' moves against Stockfish (if a binary is available),
//   2. looks for collusion between pairs of accounts (one-way results, quick losses),
//   3. posts every new flag to Discord. The anti-cheat service's Hold (or worse) freezes the account until a
//      person reviews it, and a strong collusion flag freezes both accounts (the contract bounds a freeze to
//      14 days, with a 7-day cooldown, so a false alarm costs a wait). Our own Stockfish check only alerts:
//      its thresholds were never calibrated, the anti-cheat service's were (on real Lichess players),
//   4. lines up the website's page-focus record (did the player leave the page during their own move?) with
//      the anti-cheat service's view of each move: leaving on the critical moves far more than on others goes
//      to Discord and on the record (no promotion), never a freeze; and posts players' reports with the
//      verdict and focus record of the game (fairplay.mjs),
//   5. promotes players who have built a clean record to a higher trust tier (bigger stakes, shorter hold).
// It never penalizes on its own: taking a game's winnings is a human decision, made with
// `penalize` below after reading the game.
//
//   node tools/risk/risk-watch.mjs                 watch, a pass every RISK_INTERVAL_SECONDS (default 300)
//   node tools/risk/risk-watch.mjs once            one pass
//   node tools/risk/risk-watch.mjs status <addr>   an account's tier, limits and flags
//   node tools/risk/risk-watch.mjs tier <addr> <0-3>
//   node tools/risk/risk-watch.mjs freeze <addr> <hours>
//   node tools/risk/risk-watch.mjs unfreeze <addr>
//   node tools/risk/risk-watch.mjs clear <addr>    a reviewer found fair play: unfreeze, and forget its anti-cheat flags
//   node tools/risk/risk-watch.mjs penalize <gameId> <cheater>
//   node tools/risk/risk-watch.mjs policy <tier> <maxStake tokens> <hold hours>   (owner key only)
//   node tools/risk/risk-watch.mjs anticheat       what the anti-cheat service has said so far
//   node tools/risk/risk-watch.mjs ratings         every player's rating: chess.com when linked, else from their games
//   node tools/risk/risk-watch.mjs replay          run every finished game through it and print; saves nothing
//
// Env: RISK_PRIVATE_KEY (the contract's riskOperator; without it the service only reports),
// DISCORD_RISK_WEBHOOK or DISCORD_ALERTS_WEBHOOK, STOCKFISH_PATH, ENGINE_DEPTH, RISK_AUTO_FREEZE (default 1),
// RISK_FREEZE_HOURS (default 72), RISK_DRY_RUN=1 (decide and report, send nothing), STATE_FILE,
// ANTICHEAT_URL + ANTICHEAT_KEY (the anti-cheat service, see anticheat.mjs; off when unset), ANTICHEAT_MODE
// ("enforce", the default and the launch policy: a Hold or worse freezes the account and goes on its record, and
// a person reviews it within 24 hours, then runs `clear` or `penalize`; "review": on the record only, no freeze;
// "trial": Discord only). While the service is down, players whose games are waiting are moved to level 0, the
// longest payout hold, so no winnings leave unchecked; the usual promotions bring them back afterwards.
// KV_REST_API_URL + KV_REST_API_TOKEN (the website's Upstash store, for page focus and reports; off when unset),
// APP_URL (for links), CHAIN=localhost + CHESS_ADDRESS for a local chain, TOKEN_DECIMALS (default 6).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createWalletClient, http, isAddress, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { analyse, connect, describe, isNews, moveLog, report, ServiceDown, standings, verdicts } from "./anticheat.mjs";
import { addToCareer, careerVerdict as focusVerdict, describeCareer, describeFocus, FOCUS, focusSummary, openStore, readFocus, readReports } from "./fairplay.mjs";
import { chessAbi, readChessCom, readClock, readGames, readLimits, readMoves, readSeeds, STATUS, target, toUci } from "./chain.mjs";
import { openEngine } from "./engine.mjs";
import { describeRating, playerRatings, rateGames, SETTLED_DEVIATION } from "./ratings.mjs";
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

const ANTICHEAT_MODE = process.env.ANTICHEAT_MODE ?? "enforce";
const CLEARED_FILE = STATE_FILE.replace(/\.json$/, "") + ".cleared.json"; // written by `clear`, applied by the watcher
const anticheat = process.env.ANTICHEAT_URL ? connect({ url: process.env.ANTICHEAT_URL, key: process.env.ANTICHEAT_KEY ?? "" }) : null;
const ANTICHEAT_MIN_PLIES = 20;
const ANTICHEAT_BUDGET = 240_000; // per pass, so a backlog never starves the rest of the service
const kv = openStore(); // the website's store: page-focus records and players' reports (fairplay.mjs)
const REPORT_WAIT_MS = 60 * 60_000; // a report waits this long for the anti-cheat service's view of its game

const t = target();
if (!t.chess) throw new Error("CHESS_ADDRESS is required on a local chain");
const key = process.env.RISK_PRIVATE_KEY;
const wallet = key ? createWalletClient({ account: privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`), chain: t.chain, transport: http(t.rpc) }) : null;

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const gameLink = (id) => `${APP_URL}/?game=${id}`;
const log = (...a) => console.log(new Date().toISOString(), ...a);

function loadState() {
  const empty = { chess: t.chess, cursor: 0, finished: [], engine: {}, flags: [], anticheat: { games: {}, reported: {}, down: 0 }, focus: {}, reports: [] };
  if (!existsSync(STATE_FILE)) return empty;
  const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  // Game numbers start again at 0 on a new game contract: what was kept about the old one would skip them.
  if ((s.chess ?? "").toLowerCase() !== (t.chess ?? "").toLowerCase()) {
    log(`new game contract ${t.chess}: starting a fresh record`);
    return empty;
  }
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

/** Move players at level 1 or 2 down to level 0, the longest payout hold. Level 3 is only ever set by hand. */
async function demote(players, why) {
  if (!wallet) return "no risk key: hold their payouts by hand";
  const limits = await readLimits(t, players);
  const down = players.filter((p) => [1, 2].includes(limits.get(p.toLowerCase())?.tier));
  if (!down.length) return "already at the longest payout hold";
  try {
    await send("setTrustTier", [down, 0]);
    return `moved ${down.map(short).join(", ")} to level 0, the longest payout hold (${why})`;
  } catch (e) {
    return `could not move them to level 0: ${e.shortMessage ?? e.message}`;
  }
}

/** The launch policy for a Hold or worse: freeze until a person has looked; if a freeze isn't allowed (its 7-day
 *  cooldown), the longest payout hold instead. */
async function hold(player, gameId, why) {
  let action = await tryFreeze(player, why);
  if (!action.startsWith("frozen") && action !== "already frozen") action += `; ${await demote([player], why)}`;
  return `${action}. Review within 24 hours: \`clear ${player}\` if it was fair play, \`penalize ${gameId} ${player}\` if not.`;
}

/** Reviewers' `clear` rulings, written to a file of their own so the running watcher's state isn't overwritten. */
function applyCleared(state) {
  if (!existsSync(CLEARED_FILE)) return;
  const cleared = new Set(JSON.parse(readFileSync(CLEARED_FILE, "utf8")).map((a) => a.toLowerCase()));
  const reviewed = ["anticheat", "focus", "reports"];
  state.flags = state.flags.filter((f) => !(reviewed.includes(f.kind) && f.players.some((p) => cleared.has(p.toLowerCase()))));
  for (const p of cleared) delete state.anticheat.reported[p];
  writeFileSync(CLEARED_FILE, "[]");
  if (cleared.size) log(`cleared by a reviewer: ${[...cleared].map(short).join(", ")}`);
}

/** One finished game through the anti-cheat service: its verdicts, or why it was left out. */
async function askAnticheat(game, ratings) {
  const clock = await readClock(t, game.id);
  // It was built on blitz games. Days-long games also can't be timed, and a missing time reads as suspicious.
  if (clock.base === 0) return { skipped: "no clock" };
  const stamps = await moveTimes(t, game);
  if (!stamps) return { skipped: "move times not found" };
  const uci = (await readMoves(t, game.id)).map(Number).map(toUci);
  const focus = await gameFocus(game.id);
  const d = describe({ contract: t.chess, game, uci, stamps, ratings, clock, focus });
  log(`anti-cheat: game ${game.id}, ${d.moves.length} moves, ${clock.base / 60}+${clock.increment}, sent`);
  const result = await analyse(anticheat, d);
  for (const line of moveLog(result, game.id, focus)) log(`anti-cheat: ${line}`);
  const sides = result.status === "done" ? Object.fromEntries(["white", "black"].map((side) => [side, focusSummary(focus, side, result.players[side].moves ?? [])])) : null;
  return { verdicts: verdicts(result, await standings(anticheat, result), ratings), ...(sides && { focus: sides }) };
}

/** A game's page-focus record; empty when the store isn't set up or can't be read. */
async function gameFocus(id) {
  if (!kv) return new Map();
  try {
    return await readFocus(kv, t.chain.id, t.chess, id);
  } catch (e) {
    log(`focus record of game ${id} unreadable: ${e.message}`);
    return new Map();
  }
}

/**
 * Page focus over a player's games. Never freezes (the thresholds are a first guess, not calibrated): it alerts,
 * and goes on the record, so the player isn't promoted until a reviewer runs `clear`.
 */
async function focusChecks(state, game, outcome) {
  for (const side of ["white", "black"]) {
    const s = outcome.focus?.[side];
    if (!s?.tracked) continue;
    const player = (side === "white" ? game.white : game.black).toLowerCase();
    const career = (state.focus[player] = addToCareer(state.focus[player], s));
    const verdict = focusVerdict(career);
    const reasons = [];
    if (s.criticalTopAway >= FOCUS.gameCriticalTop) reasons.push(`In this game: left the page and came back with the engine's first choice on ${s.criticalTopAway} critical moves.`);
    // A career verdict is news the first time, then again after three more critical moves away.
    if (verdict && career.criticalAway >= (career.flaggedAt || 0) + FOCUS.minCriticalAway) {
      reasons.push(describeCareer(career, verdict));
      career.flaggedAt = career.criticalAway;
    }
    if (!reasons.length) continue;
    state.flags.push({ key: `focus:${game.id}:${player}`, kind: "focus", severity: "watch", players: [player], gameId: game.id, detail: reasons.join(" "), at: new Date().toISOString() });
    await alert(
      [
        `**Fair play: leaves the page on critical moves** ${short(player)} in game ${game.id}`,
        ...reasons,
        describeFocus(s),
        gameLink(game.id),
        `Action: on the record (no promotion). Review the game with the anti-cheat log; \`clear ${player}\` if it was fair play, \`penalize ${game.id} ${player}\` if not.`,
      ].join("\n")
    );
  }
}

/** Players' reports: each one goes to Discord once, with what the anti-cheat service and page focus say. */
async function reportsPass(state) {
  if (!kv) return;
  const done = new Set(state.reports);
  const every = await readReports(kv, t.chain.id, t.chess);
  const fresh = every.filter(([key]) => !done.has(key));
  for (const [key, r] of fresh) {
    const game = state.finished.find((g) => String(g.id) === r.game);
    const outcome = state.anticheat.games[r.game];
    // Give the anti-cheat service time to look at the game first, unless it never will.
    const waiting = anticheat && game && game.moveCount >= ANTICHEAT_MIN_PLIES && !outcome;
    if ((waiting || !game) && Date.now() - Date.parse(r.at) < REPORT_WAIT_MS) continue;
    const side = game && r.against === game.white.toLowerCase() ? "white" : "black";
    const v = outcome?.verdicts?.find((x) => x.player.toLowerCase() === r.against);
    const all = every.filter(([, x]) => x.against === r.against);
    const by = new Set(all.map(([, x]) => x.by));
    let action = "none. Review the game.";
    if (by.size >= FOCUS.reporters && !state.flags.some((f) => f.kind === "reports" && f.players.includes(r.against))) {
      state.flags.push({ key: `reports:${r.against}`, kind: "reports", severity: "watch", players: [r.against], gameId: Number(r.game), detail: `reported by ${by.size} opponents`, at: new Date().toISOString() });
      action = "reported by more than one opponent: on the record (no promotion) until a reviewer clears it.";
    }
    await alert(
      [
        `**Fair-play report** game ${r.game}: ${short(r.by)} reports ${short(r.against)}. ${REASONS[r.reason] ?? r.reason}`,
        r.note ? `Note: "${r.note.replace(/[`@<>]/g, " ").slice(0, 300)}"` : null,
        v
          ? `Anti-cheat: ${v.gameFlag} in this game (cheat score ${v.cheatScore}/100, ${v.engineMatchPct ?? "?"}% engine moves); account ${v.accountFlag}.`
          : `Anti-cheat: ${outcome?.skipped ? `not checked (${outcome.skipped})` : game && game.moveCount < ANTICHEAT_MIN_PLIES ? "too short to check" : "no verdict"}.`,
        describeFocus(outcome?.focus?.[side] ?? (game ? focusSummary(await gameFocus(game.id), side, [], game.moveCount) : null)),
        `Reports against this player: ${all.length} from ${by.size} opponent(s).`,
        gameLink(r.game),
        `Action: ${action} \`clear ${r.against}\` if it was fair play, \`penalize ${r.game} ${r.against}\` if not.`,
      ]
        .filter(Boolean)
        .join("\n")
    );
    state.reports.push(key);
    saveState(state);
  }
}

const REASONS = { engine: "Moves looked like an engine's.", other: "Something else." };

/** Send every game it hasn't seen, oldest first: the service builds each player's history in that order. */
async function anticheatPass(state) {
  const seen = state.anticheat.games;
  const queue = state.finished.filter((g) => !(g.id in seen) && g.moveCount >= ANTICHEAT_MIN_PLIES).sort((a, b) => a.lastMoveAt - b.lastMoveAt);
  if (!queue.length) return;
  log(`anti-cheat: ${queue.length} game(s) to check`);
  const seeds = await readSeeds(t, [...new Set(state.finished.flatMap((g) => [g.white, g.black]))]);
  const ratings = rateGames(state.finished, seeds);
  const shown = playerRatings(state.finished, seeds);
  const until = Date.now() + ANTICHEAT_BUDGET;
  for (const g of queue) {
    if (Date.now() > until) break;
    let outcome;
    try {
      outcome = await askAnticheat(g, ratings.get(g.id));
      if (state.anticheat.down) await alert("**Anti-cheat service is back.** Catching up on the games it missed.");
      state.anticheat.down = 0;
      state.anticheat.heldDown = [];
    } catch (e) {
      if (e instanceof ServiceDown) {
        // Keep the game for the next pass, and say so once rather than every five minutes.
        state.anticheat.down++;
        log(`anti-cheat down: ${e.message}`);
        if (state.anticheat.down === 3) await alert(`**Anti-cheat service is not answering** (${e.message}). ${queue.length} game(s) waiting; our own checks still run.`);
        // Two passes down (about ten minutes): hold the money of everyone whose games are waiting.
        if (state.anticheat.down >= 2) {
          const held = new Set(state.anticheat.heldDown ?? []);
          const waiting = [...new Set(queue.flatMap((q) => [q.white.toLowerCase(), q.black.toLowerCase()]))].filter((p) => !held.has(p));
          if (waiting.length) {
            const action = await demote(waiting, "anti-cheat down");
            state.anticheat.heldDown = [...held, ...waiting];
            await alert(`**Anti-cheat down: holding payouts.** ${waiting.length} player(s) with unchecked games: ${action}.`);
          }
        }
        saveState(state);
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
      let action;
      if (ANTICHEAT_MODE !== "trial" && v.severity >= 2) {
        // On the record: not promoted until a reviewer clears it.
        state.flags.push({ key: `anticheat:${g.id}:${v.player}`, kind: "anticheat", severity: "watch", players: [v.player], gameId: g.id, detail: v.reasons.join("; "), at: new Date().toISOString() });
        action = ANTICHEAT_MODE === "enforce" ? await hold(v.player, g.id, `anti-cheat ${v.flag}`) : "on the account's record (no promotion) until a person has looked.";
      }
      await alert(report(v, { gameId: g.id, link: gameLink(g.id), trial: ANTICHEAT_MODE === "trial", rating: describeRating(shown.get(v.player.toLowerCase())), action, focus: outcome.focus ? describeFocus(outcome.focus[v.side]) : null }));
    }
    if (outcome.focus) await focusChecks(state, g, outcome);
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
  applyCleared(state);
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
    // Our own engine check only alerts (see the top of this file); collusion flags still freeze.
    if (f.severity === "strong" && AUTO_FREEZE && !f.kind.startsWith("engine")) {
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
        f.kind.startsWith("engine") ? "Our own engine check: advice only. The anti-cheat service's verdict decides." : null,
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
  try {
    await reportsPass(state);
  } catch (e) {
    log(`reports pass failed: ${e.shortMessage ?? e.message}`);
  }

  // Promotions: everyone with a counted game, minus anyone ever flagged.
  const players = [...new Set(state.finished.flatMap((g) => [g.white.toLowerCase(), g.black.toLowerCase()]))];

  // Each player's rating for reviews: chess.com when linked, otherwise from their games here until it settles.
  if (fresh.length) {
    const shown = playerRatings(state.finished, await readSeeds(t, players));
    for (const p of new Set(fresh.flatMap((g) => [g.white.toLowerCase(), g.black.toLowerCase()]))) log(`rating: ${short(p)} ${describeRating(shown.get(p))}`);
  }

  if (players.length) {
    // Anyone ever flagged, and anyone held back while the anti-cheat service is down, stays where they are.
    const flagged = new Set([...state.flags.flatMap((f) => f.players.map((p) => p.toLowerCase())), ...(state.anticheat.heldDown ?? [])]);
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
          return describeRating(playerRatings(state.finished, linked).get(a.toLowerCase()));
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
    case "clear": {
      // Picked up by the watcher on its next pass; the unfreeze happens now.
      const a = addr(args[0]);
      const list = existsSync(CLEARED_FILE) ? JSON.parse(readFileSync(CLEARED_FILE, "utf8")) : [];
      writeFileSync(CLEARED_FILE, JSON.stringify([...list, a]));
      log(`${short(a)} cleared: its anti-cheat flags go on the next pass`);
      const [, , , frozen] = await t.public.readContract({ address: t.chess, abi: chessAbi, functionName: "limitsOf", args: [a] });
      return frozen > BigInt(Math.floor(Date.now() / 1000)) ? send("unfreeze", [a]) : log("not frozen");
    }
    case "penalize":
      return send("penalize", [BigInt(args[0]), addr(args[1])]);
    case "anticheat":
      return printVerdicts(loadState().anticheat.games);
    case "ratings": {
      const state = loadState();
      const shown = playerRatings(state.finished, await readSeeds(t, [...new Set(state.finished.flatMap((g) => [g.white, g.black]))]));
      const rows = [...shown].sort((a, b) => b[1].rating - a[1].rating).map(([p, r]) => ({
        player: short(p),
        rating: r.source === "games" && !r.games ? "" : Math.round(r.rating),
        from: r.source === "chess.com" ? "chess.com" : "games here",
        "±": r.source === "games" ? Math.round(r.deviation) : "",
        games: r.source === "games" ? r.games : "",
        settled: r.source === "games" && r.games ? (r.deviation <= SETTLED_DEVIATION ? "yes" : "not yet") : "",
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
