import { Chess, type Move } from "chess.js";
import { toast } from "react-toastify";

/**
 * Look back over a finished game: open it on Lichess's free analysis board, or copy the moves for any other.
 * Only ever shown once a game is over; during a game it would be outside help.
 */
export function GameReview({ history }: { history: readonly Move[] }) {
  if (history.length === 0) return null;
  const copy = async () => {
    const game = new Chess();
    for (const m of history) game.move(m.san);
    try {
      await navigator.clipboard.writeText(game.pgn());
      toast.success("Moves copied. Paste them into any chess site.");
    } catch {
      toast.error("Could not copy the moves on this device.");
    }
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      <a className="ghost justify-center" href={`https://lichess.org/analysis/pgn/${history.map((m) => encodeURIComponent(m.san)).join("_")}`} target="_blank" rel="noreferrer">
        Analyse
      </a>
      <button className="ghost justify-center" onClick={() => void copy()}>
        Copy moves
      </button>
    </div>
  );
}
