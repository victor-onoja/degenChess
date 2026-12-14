// Playing strength from our own games (Glicko-1, one game per rating period), for the anti-cheat service: it
// judges how surprising a move is for a player of that rating. The scale is chess.com blitz. A player with a
// verified chess.com account starts from that rating; everyone else starts at 1200 and very unsure.

export const START = { rating: 1200, deviation: 350 };
export const SEEDED_DEVIATION = 150;
const MIN_DEVIATION = 45;
const Q = Math.log(10) / 400;
const g = (rd) => 1 / Math.sqrt(1 + (3 * Q * Q * rd * rd) / (Math.PI * Math.PI));

/** One player's new rating after scoring `s` (1, 0.5, 0) against an opponent. */
export function update(me, them, s) {
  const gj = g(them.deviation);
  const e = 1 / (1 + 10 ** ((-gj * (me.rating - them.rating)) / 400));
  const precision = 1 / me.deviation ** 2 + Q * Q * gj * gj * e * (1 - e);
  return {
    rating: Math.max(100, Math.min(3200, me.rating + (Q / precision) * gj * (s - e))),
    deviation: Math.max(MIN_DEVIATION, Math.sqrt(1 / precision)),
    games: me.games + 1,
  };
}

/**
 * Ratings before and after every finished game.
 * @param games finished games ({ id, white, black, result, moveCount, lastMoveAt })
 * @param seeds Map(address lower -> verified chess.com rating)
 * @param minPlies shorter games say nothing about strength and don't move ratings
 * @returns Map(game id -> { white: { before, after }, black: { before, after } })
 */
export function rateGames(games, seeds = new Map(), minPlies = 10) {
  const now = new Map();
  const get = (a) => {
    const k = a.toLowerCase();
    const seed = seeds.get(k);
    return now.get(k) ?? (seed ? { rating: seed, deviation: SEEDED_DEVIATION, games: 0 } : { ...START, games: 0 });
  };
  const out = new Map();
  for (const game of [...games].sort((a, b) => a.lastMoveAt - b.lastMoveAt || a.id - b.id)) {
    const w = get(game.white);
    const b = get(game.black);
    const score = { 1: 1, 2: 0, 3: 0.5 }[game.result];
    const counts = score !== undefined && game.moveCount >= minPlies;
    const w2 = counts ? update(w, b, score) : w;
    const b2 = counts ? update(b, w, 1 - score) : b;
    now.set(game.white.toLowerCase(), w2);
    now.set(game.black.toLowerCase(), b2);
    out.set(game.id, { white: { before: w, after: w2 }, black: { before: b, after: b2 } });
  }
  return out;
}
