import { useEffect, useState } from "react";
import { publicClient } from "./account";
import { describeClock } from "./clock";
import { chessContract, Status, toGameInfo } from "./contract";
import type { ListedGame } from "./games";
import { sameAddress } from "./format";

// Quick pairing: sit down with someone who wants the same stake and clock, or open a board and wait.
// The boards are ordinary open games; what makes one a "seek" is that its creator asked for anyone and
// still has the page open (src/pages/api/seek.ts).

const BEAT_MS = 3_000;
const ASK = 4; // see the note in api/seek.ts: one copy of the server may not have heard of everyone
const MOST = 12;
const MARK = "degenchess.seeking";

/** Remembers, for this tab, that a board was opened to play anyone rather than a friend. */
export function markSeeking(game: bigint) {
  try {
    sessionStorage.setItem(MARK, game.toString());
  } catch {}
}
export function isSeeking(game: bigint) {
  try {
    return sessionStorage.getItem(MARK) === game.toString();
  } catch {
    return false;
  }
}

const post = (game: string, here: boolean) =>
  fetch("/api/seek", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ game, here }), keepalive: !here });

/** Everyone waiting for an opponent right now except `me`, longest wait first, read from the contract. */
export async function openSeeks(me?: string | null): Promise<ListedGame[]> {
  const answers = await Promise.all(
    Array.from({ length: ASK }, (_, i) =>
      fetch(`/api/seek?n=${i}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((b) => (Array.isArray(b.games) ? (b.games as string[]) : []))
        .catch(() => [])
    )
  );
  const ids = [...new Set(answers.flat())].filter((g) => /^\d{1,12}$/.test(g)).map(BigInt);
  ids.sort((a, b) => (a < b ? -1 : 1));
  const games = await Promise.all(
    ids.slice(0, MOST).map(async (id): Promise<ListedGame | null> => {
      try {
        const args = [id] as const;
        const [game, clock, side] = await Promise.all([
          publicClient.readContract({ ...chessContract, functionName: "getGame", args }),
          publicClient.readContract({ ...chessContract, functionName: "getClock", args }),
          publicClient.readContract({ ...chessContract, functionName: "getCreatorSide", args }),
        ]);
        return { id, clock: describeClock(clock[0], clock[1]), creatorSide: Number(side), ...toGameInfo(game) };
      } catch {
        return null;
      }
    })
  );
  return games.filter((g): g is ListedGame => g !== null && g.status === Status.Open && !sameAddress(g.white, me ?? undefined));
}

/** The same list, kept up to date while `on`. */
export function useSeeks(me: string | null | undefined, on = true): ListedGame[] {
  const [seeks, setSeeks] = useState<ListedGame[]>([]);
  useEffect(() => {
    if (!on) return setSeeks([]);
    let stopped = false;
    const load = async () => {
      if (document.hidden) return;
      const found = await openSeeks(me);
      if (!stopped) setSeeks(found);
    };
    void load();
    const timer = setInterval(() => void load(), BEAT_MS * 2);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [me, on]);
  return seeks;
}

/** Tells the server this board's creator is here and waiting, for as long as `on`. */
export function useSeekBeat(game: bigint, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const id = game.toString();
    const beat = () => void post(id, true).catch(() => undefined);
    beat();
    const timer = setInterval(beat, BEAT_MS);
    return () => {
      clearInterval(timer);
      void post(id, false).catch(() => undefined);
    };
  }, [game, on]);
}
