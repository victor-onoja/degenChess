import { Chess, type Color, type Move, type Square } from "chess.js";

// Premoves: a move chosen during the opponent's turn and played the moment they have moved. Nothing goes
// on-chain until then, so cancelling is free, and one that turns out illegal is simply dropped.

export interface Premove {
  from: Square;
  to: Square;
  /** How many moves the game will have when this one is due. */
  ply: number;
}

const file = (s: Square) => s.charCodeAt(0) - 97;
const rank = (s: Square) => Number(s[1]) - 1;
const square = (f: number, r: number) => (f >= 0 && f < 8 && r >= 0 && r < 8 ? ((String.fromCharCode(97 + f) + (r + 1)) as Square) : null);

const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];

/** Dropping the king on its own rook means castling, as on other chess sites. Other moves come back as they are. */
export function castleTarget(game: Chess, from: Square, to: Square): Square {
  const king = game.get(from);
  const rook = game.get(to);
  const castles = king && rook && king.type === "k" && rook.type === "r" && king.color === rook.color && file(from) === 4 && rank(from) === rank(to);
  return castles ? ((file(to) > 4 ? "g" : "c") + from[1]) as Square : to;
}

/**
 * Everywhere a piece could go if the board were otherwise empty. Pieces in the way are ignored, since they
 * may have moved or been taken by then, and so are your own (that is how a recapture is premoved).
 */
export function premoveTargets(game: Chess, from: Square): Square[] {
  const piece = game.get(from);
  if (!piece) return [];
  const [f, r] = [file(from), rank(from)];
  const steps = (dirs: number[][], reach: number) =>
    dirs.flatMap(([df, dr]) => Array.from({ length: reach }, (_, i) => square(f + df * (i + 1), r + dr * (i + 1))));
  let to: (Square | null)[] = [];
  if (piece.type === "n") to = steps(KNIGHT, 1);
  if (piece.type === "b") to = steps(DIAGONAL, 7);
  if (piece.type === "r") to = steps(STRAIGHT, 7);
  if (piece.type === "q") to = steps([...DIAGONAL, ...STRAIGHT], 7);
  if (piece.type === "p") {
    const up = piece.color === "w" ? 1 : -1;
    to = [square(f, r + up), square(f - 1, r + up), square(f + 1, r + up)];
    if (r === (piece.color === "w" ? 1 : 6)) to.push(square(f, r + 2 * up));
  }
  if (piece.type === "k") {
    to = steps([...DIAGONAL, ...STRAIGHT], 1);
    const rights = game.fen().split(" ")[2];
    const [short, long] = piece.color === "w" ? ["K", "Q"] : ["k", "q"];
    if (rights.includes(short)) to.push(square(6, r), square(7, r));
    if (rights.includes(long)) to.push(square(2, r), square(0, r));
  }
  return to.filter((s): s is Square => s !== null);
}

/** The move a premove becomes in the position it is due in, or null if it is not legal there. Pawns become queens. */
export function resolvePremove(game: Chess, { from, to }: Pick<Premove, "from" | "to">): Move | null {
  const last = game.get(from)?.type === "p" && (to[1] === "8" || to[1] === "1");
  try {
    return new Chess(game.fen()).move({ from, to: castleTarget(game, from, to), promotion: last ? "q" : undefined });
  } catch {
    return null;
  }
}

export function kingSquare(game: Chess, color: Color): Square | null {
  return game.board().flat().find((p) => p?.type === "k" && p.color === color)?.square ?? null;
}
