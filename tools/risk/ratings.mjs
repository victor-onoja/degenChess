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

/** A rating counts as settled once it is this sure: 15 to 20 games, then within about 130 of the truth. */
export const SETTLED_DEVIATION = 130;
/** Settled this far above their chess.com rating: worth a reviewer's look. */
export const FAR_ABOVE = 300;

/**
 * Each player's strength from Away Chess games, to set beside the chess.com rating they linked. Everyone
 * else who linked one is held at it as a reference point, but never the player themselves: so their own
 * chess.com number can't steer what their games say. (A pool of new players alone floats around 1200 and
 * would make strong players look weak and weak ones strong.)
 * @param seeds Map(address lower -> chess.com rating)
 * @returns Map(address lower -> { rating, deviation, games })
 */
export function ownRatings(games, seeds = new Map(), minPlies = 10) {
  const order = [...games].sort((a, b) => a.lastMoveAt - b.lastMoveAt || a.id - b.id);
  const latest = (rated, out, only) => {
    for (const game of order) {
      const r = rated.get(game.id);
      for (const side of ["white", "black"]) {
        const p = game[side].toLowerCase();
        if (!only || p === only) out.set(p, r[side].after);
      }
    }
  };
  const out = new Map();
  latest(rateGames(games, seeds, minPlies), out); // players with no chess.com account
  for (const p of seeds.keys()) {
    if (!games.some((g) => g.white.toLowerCase() === p || g.black.toLowerCase() === p)) continue;
    const others = new Map([...seeds].filter(([q]) => q !== p));
    latest(rateGames(games, others, minPlies), out, p);
  }
  return out;
}

const signed = (n) => (n >= 0 ? `+${n}` : String(n));

/** "1480 ± 95 over 12 games, settled; chess.com 1350 (+130)", for logs, Discord and the status command. */
export function describeRating(r, chessCom) {
  const own = !r?.games
    ? "no rated games here yet"
    : `${Math.round(r.rating)} ± ${Math.round(r.deviation)} over ${r.games} game(s), ${r.deviation <= SETTLED_DEVIATION ? "settled" : "still settling"}`;
  const theirs = chessCom ? `chess.com ${chessCom}${r?.games ? ` (${signed(Math.round(r.rating - chessCom))})` : ""}` : "no chess.com account linked";
  return `${own}; ${theirs}`;
}

/** Settled, and far above the chess.com rating they linked. */
export const farAbove = (r, chessCom) => !!chessCom && !!r?.games && r.deviation <= SETTLED_DEVIATION && r.rating - chessCom >= FAR_ABOVE;

