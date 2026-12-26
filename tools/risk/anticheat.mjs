// Sends finished games to the anti-cheat service (the private awaychess-anticheat repo: Stockfish plus a model
// of how humans play) and turns its verdicts into something a reviewer can read. The service only advises.
// Nothing here freezes an account or holds money; what happens with a verdict is risk-watch.mjs's business.
import { Chess } from "chess.js";
import { awayAt } from "./fairplay.mjs";
import { thinkingTimes } from "./times.mjs";

export class ServiceDown extends Error {}

/** A client for its HTTP API. Throws ServiceDown when it can't be reached or is failing, Error when it says no. */
export function connect({ url, key }) {
  return async function call(method, path, body) {
    let res;
    try {
      res = await fetch(url.replace(/\/$/, "") + path, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new ServiceDown(e.cause?.code ?? e.message);
    }
    if (res.status >= 500 || res.status === 401) throw new ServiceDown(`answered ${res.status}`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error?.code ?? ""} ${json.error?.message ?? ""}`.trim());
    return json;
  };
}

/**
 * How many of the moves are legal chess from the start. The contract accepts an illegal move and the referee
 * then forfeits whoever played it, so a finished game can end in moves no chess program will take.
 */
export function legalPlies(uci) {
  const chess = new Chess();
  for (let i = 0; i < uci.length; i++) {
    try {
      chess.move({ from: uci[i].slice(0, 2), to: uci[i].slice(2, 4), promotion: uci[i][4] });
    } catch {
      return i;
    }
  }
  return uci.length;
}

const RESULT = { 1: "1-0", 2: "0-1", 3: "1/2-1/2" };
const ratingOf = (r) => ({ rating: Math.round(r.rating), ratingDeviation: Math.round(r.deviation), ratedGames: r.games });

/**
 * The three kinds of request that describe one finished game. Pure, so it can be tested. `focus` is the game's
 * page-focus record (fairplay.mjs): each move the player's device watched carries `away`, how often and how long
 * they left the page while it was their move.
 */
export function describe({ contract, game, uci, stamps, ratings, clock, focus = new Map() }) {
  const plies = legalPlies(uci);
  const times = thinkingTimes(stamps);
  const gameId = `${contract.slice(0, 10).toLowerCase()}:${game.id}`;
  return {
    gameId,
    start: {
      gameId,
      timeControl: { baseSeconds: clock.base, incrementSeconds: clock.increment },
      white: { playerId: game.white.toLowerCase(), ...ratingOf(ratings.white.before) },
      black: { playerId: game.black.toLowerCase(), ...ratingOf(ratings.black.before) },
    },
    moves: uci.slice(0, plies).map((m, i) => {
      const away = awayAt(focus, i + 1);
      return { ply: i + 1, uci: m, timeMs: times[i], ...(away && { away }) };
    }),
    end: {
      result: RESULT[game.result] ?? "aborted",
      plies,
      endedAt: new Date(game.lastMoveAt * 1000).toISOString(),
      white: ratingOf(ratings.white.after),
      black: ratingOf(ratings.black.after),
    },
  };
}

/** Sends a game and waits for its result. Every call is safe to repeat, so a half-sent game just goes again. */
export async function analyse(call, d, { timeoutMs = 180_000, pollMs = 1000 } = {}) {
  const path = `/v1/games/${encodeURIComponent(d.gameId)}`;
  await call("POST", "/v1/games", d.start);
  for (const m of d.moves) await call("POST", `${path}/moves`, m);
  await call("POST", `${path}/end`, d.end);
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await call("GET", `${path}?include=moves`);
    if (r.status === "done" || r.status === "aborted") return r;
    if (r.status === "failed") throw new ServiceDown("analysis failed");
    if (Date.now() > until) throw new ServiceDown("analysis is taking too long");
    await new Promise((ok) => setTimeout(ok, pollMs));
  }
}

const SEVERITY = { clean: 0, watch: 1, hold: 2, high: 3 };

/**
 * The account's standing over its recent games. This is the verdict that matters: a single game is rarely
 * enough to tell (an account playing nothing but engine moves can look clean in three games out of four).
 */
export async function standings(call, result) {
  if (result.status !== "done") return {};
  const out = {};
  for (const side of ["white", "black"]) out[side] = await call("GET", `/v1/players/${encodeURIComponent(result.players[side].playerId)}`);
  return out;
}

/** What we keep about each side of an analysed game. `flag` is the more serious of the game and the account. */
export function verdicts(result, accounts, ratings) {
  if (result.status !== "done") return [];
  return ["white", "black"].map((side) => {
    const game = result.players[side];
    const account = accounts[side];
    const level = (x) => SEVERITY[x.flag] ?? 0;
    const worse = level(account) >= level(game) ? account : game;
    return {
      player: game.playerId,
      side,
      flag: worse.flag,
      severity: level(worse),
      gameFlag: game.flag,
      accountFlag: account.flag,
      scope: worse === account ? "account" : "game",
      games: Math.min(10, account.gamesAnalysed ?? 1),
      cheatScore: worse.cheatScore,
      points: worse.moveCheck?.points ?? null,
      holdAt: worse.moveCheck?.holdAt ?? null,
      countedMoves: worse.countedMoves,
      engineMatchPct: worse.engineMatchPct ?? null,
      rating: Math.round(ratings[side].after.rating),
      // Until a rating settles the service compares the player with the wrong people. Say so to the reviewer.
      ratingUnsure: ratings[side].after.deviation >= 110,
      reasons: worse.reasons ?? [],
    };
  });
}

/**
 * Whether a verdict is news. An account's standing covers its last ten games, so it would otherwise be
 * repeated after every game: it is reported when it gets worse, and a game of its own when that game is flagged.
 * @param before the severity last reported for this account
 */
export const isNews = (v, before = 0) => v.severity > before || (SEVERITY[v.gameFlag] ?? 0) >= 2;

/**
 * The log lines for one analysed game: a line for each move as the service judged it, then each side's
 * verdict. Pure, so it can be tested. Discord only hears about flags; the log hears everything.
 */
export function moveLog(result, gameId, focus = new Map()) {
  if (result.status !== "done") return [`game ${gameId}: ${result.status}`];
  const out = [];
  const moves = ["white", "black"].flatMap((side) => (result.players[side].moves ?? []).map((m) => ({ ...m, side })));
  for (const m of moves.sort((a, b) => a.ply - b.ply)) {
    const n = `${Math.ceil(m.ply / 2)}${m.ply % 2 ? "." : "..."}`;
    const away = awayAt(focus, m.ply);
    const tags = [away?.count && `left the page ${away.count}x, ${(away.ms / 1000).toFixed(1)}s`, m.book && "book", m.forced && "only move", m.decided && "already decided", m.skip && "not counted", m.blunder && "blunder", m.top1 && "engine's first choice", m.critical && "critical", m.unnatural && m.unnatural.toLowerCase()].filter(Boolean);
    out.push(
      `game ${gameId} ${n} ${m.san}` +
        (m.best && m.best !== m.san ? ` (engine: ${m.best})` : "") +
        ` loss ${m.loss ?? "-"} accuracy ${m.accuracy ?? "-"}` +
        (m.timeMs == null ? "" : ` ${(m.timeMs / 1000).toFixed(1)}s`) +
        (m.humanPct == null ? "" : ` human ${m.humanPct}%`) +
        (tags.length ? ` [${tags.join(", ")}]` : "")
    );
  }
  for (const side of ["white", "black"]) {
    const p = result.players[side];
    const level = p.playingLevel?.text ? `, moves look like ${p.playingLevel.text}` : "";
    out.push(`game ${gameId} ${side} ${p.playerId.slice(0, 6)}…${p.playerId.slice(-4)}: ${p.flag}, cheat score ${p.cheatScore}/100, ${p.engineMatchPct ?? "?"}% engine moves over ${p.countedMoves} counted${level}${p.reasons?.length ? `; ${p.reasons.slice(0, 3).join("; ")}` : ""}`);
  }
  return out;
}

/** The Discord message for one flagged side. */
export function report(v, { gameId, link, trial, rating, action, focus }) {
  return [
    `**Anti-cheat${trial ? " (trial)" : ""}: ${v.flag}** ${v.player.slice(0, 6)}…${v.player.slice(-4)} ${v.scope === "account" ? `over their last ${v.games} game(s), latest ${gameId}` : `in game ${gameId}`}`,
    `Cheat score ${v.cheatScore}/100, ${v.engineMatchPct ?? "?"}% engine moves over ${v.countedMoves} counted moves${v.points === null ? "" : `, ${v.points} unnatural-move points (hold is ${v.holdAt})`}`,
    ...v.reasons.slice(0, 4).map((r) => `• ${r}`),
    focus,
    rating ? `Rating: ${rating}` : v.ratingUnsure ? `Rating ${v.rating} is still a guess, so a strong newcomer can look like this.` : `Rating ${v.rating}`,
    link,
    `Action: ${action ?? "none. Advice for a reviewer only."}`,
  ]
    .filter(Boolean)
    .join("\n");
}
