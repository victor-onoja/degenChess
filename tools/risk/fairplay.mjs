// The fair-play records the website keeps off the chain (Upstash, see src/lib/fairPlay.ts): whether each player
// left the game page during their own moves, and players' reports about games. This reads them and lines the
// focus record up with the anti-cheat service's view of each move. An engine looked up on just the critical
// moves hides well in the moves themselves; leaving the page on exactly those moves, game after game, doesn't.
// Everything here only advises: nothing freezes on it.
import { decodeFocus, focusKey, reportsKey } from "../../src/lib/fairPlay.ts";

export const FOCUS = {
  /** Over a player's games, left the page on at least this many critical moves... */
  minCriticalAway: 3,
  /** ...which is at least this share of their critical moves... */
  minCriticalRate: 0.25,
  /** ...and this many times as often as on their other moves (at least `floor`, so a player who never leaves
   *  otherwise isn't flagged for three trips in a hundred games' worth of critical moves). */
  ratio: 3,
  floor: 0.03,
  /** In one game: left the page and then found the engine's first choice on a critical move this many times. */
  gameCriticalTop: 2,
  /** Distinct opponents who reported a player before it goes on their record (no promotion until cleared). */
  reporters: 2,
};

/** The website's store, or null when it isn't configured. */
export function openStore(env = process.env) {
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return async function run(...commands) {
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`store answered ${res.status}`);
    const out = await res.json();
    const failed = out.find((r) => r.error);
    if (failed) throw new Error(`store: ${failed.error}`);
    return out.map((r) => r.result);
  };
}

const pairs = (list) => {
  const out = [];
  for (let i = 0; i + 1 < (list?.length ?? 0); i += 2) out.push([list[i], list[i + 1]]);
  return out;
};

/** One game's focus record: ply -> { count, ms, hiddenMs }. */
export async function readFocus(run, chainId, chess, gameId) {
  const [list] = await run(["HGETALL", focusKey(chainId, chess, String(gameId))]);
  const out = new Map();
  for (const [ply, value] of pairs(list)) {
    const f = decodeFocus(value);
    if (f && Number(ply) > 0) out.set(Number(ply), f);
  }
  return out;
}

/** Every report on this game contract: [key, report]. */
export async function readReports(run, chainId, chess) {
  const [list] = await run(["HGETALL", reportsKey(chainId, chess)]);
  return pairs(list).flatMap(([key, value]) => {
    try {
      return [[key, JSON.parse(value)]];
    } catch {
      return [];
    }
  });
}

/**
 * The focus record of one move, or null when that player's device wasn't recording it. A device sends its first
 * move whatever happened, then only the moves its player left the page on; so from a side's first record on, a
 * move with no record means they stayed.
 */
export function awayAt(entries, ply) {
  let from = null;
  for (const p of entries.keys()) if (p % 2 === ply % 2 && (from === null || p < from)) from = p;
  if (from === null || ply < from) return null;
  return entries.get(ply) ?? { count: 0, ms: 0, hiddenMs: 0 };
}

const counted = (m) => !m.book && !m.skip && !m.forced && !m.decided;

/**
 * One side of one game: how often they left the page on their moves, split by what the anti-cheat service
 * made of each move (`moves`: its per-move list for that side; empty when the game wasn't analysed).
 * @param plies the moves in the game, so an unanalysed game can still be summed up
 */
export function focusSummary(entries, side, moves = [], plies = 0) {
  const parity = side === "white" ? 1 : 0;
  const mine = moves.length ? moves.filter((m) => m.ply % 2 === parity && counted(m)) : Array.from({ length: plies }, (_, i) => ({ ply: i + 1 })).filter((m) => m.ply % 2 === parity);
  const watched = mine.map((m) => ({ m, away: awayAt(entries, m.ply) })).filter((x) => x.away !== null);
  const left = watched.filter((x) => x.away.count > 0);
  const critical = watched.filter((x) => x.m.critical);
  return {
    tracked: watched.length > 0,
    moves: watched.length,
    away: left.length,
    awayMs: left.reduce((s, x) => s + x.away.ms, 0),
    critical: critical.length,
    criticalAway: critical.filter((x) => x.away.count > 0).length,
    criticalTopAway: critical.filter((x) => x.away.count > 0 && x.m.top1).length,
    awayPlies: left.map((x) => x.m.ply),
  };
}

/** Adds a game's summary to the player's running totals. */
export function addToCareer(career = { games: 0, moves: 0, away: 0, critical: 0, criticalAway: 0, flaggedAt: 0 }, s) {
  if (!s.tracked) return career;
  return {
    ...career,
    games: career.games + 1,
    moves: career.moves + s.moves,
    away: career.away + s.away,
    critical: career.critical + s.critical,
    criticalAway: career.criticalAway + s.criticalAway,
  };
}

/** Whether a player's running totals say they leave the page on critical moves far more than on others. */
export function careerVerdict(c, cfg = FOCUS) {
  if (c.criticalAway < cfg.minCriticalAway || !c.critical) return null;
  const criticalRate = c.criticalAway / c.critical;
  const other = c.moves - c.critical;
  const otherRate = other > 0 ? (c.away - c.criticalAway) / other : 0;
  if (criticalRate < cfg.minCriticalRate || criticalRate < cfg.ratio * Math.max(otherRate, cfg.floor)) return null;
  return { criticalRate, otherRate };
}

const pct = (x) => `${Math.round(x * 100)}%`;

/** One line for a reviewer. */
export function describeFocus(s) {
  if (!s) return "Page focus: not recorded.";
  if (!s.tracked) return "Page focus: no record from their device.";
  const secs = Math.round(s.awayMs / 1000);
  return (
    `Page focus: left the page on ${s.away} of ${s.moves} moves${s.away ? ` (${secs}s away in all)` : ""}` +
    (s.critical ? `; on ${s.criticalAway} of ${s.critical} critical moves${s.criticalTopAway ? `, ${s.criticalTopAway} of them then the engine's first choice` : ""}` : "") +
    "."
  );
}

export function describeCareer(c, v) {
  return `Over ${c.games} game(s): left the page on ${pct(v.criticalRate)} of critical moves (${c.criticalAway} of ${c.critical}) against ${pct(v.otherRate)} of other moves.`;
}
