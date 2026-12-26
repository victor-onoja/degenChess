import { useEffect, useRef } from "react";
import { CHAIN, CONTRACT_ADDRESS } from "../config";
import { focusMessage, type Focus } from "./fairPlay";

// Fair play: notes whether the player leaves the game page while it is their move (another tab or app, or
// another window), and for how long. A move or two looked up in an engine app is the hardest cheating to see
// in the moves themselves; leaving the page on exactly those moves, game after game, is not. After each move
// the record is signed by the game key (no prompt) and sent to /api/focus; the risk service lines it up with
// the anti-cheat service's view of each move. Leaving while the opponent thinks is nobody's business and is
// not recorded. The first move a page records is always sent, so a missing record means "not watched", and
// after it only moves the player left the page on.

const SENT = "awaychess.focus.sent";
const OPEN = "awaychess.focus.open"; // a turn in progress when the player went to another page of the app

interface Turn extends Focus {
  ply: number;
  awaySince: number | null;
  hiddenSince: number | null;
  /** The page was already away when the turn began (the opponent moved while they were elsewhere): their
   *  return is not a departure. */
  absentAtStart: boolean;
}

const isHidden = () => document.visibilityState === "hidden";
const isAway = () => isHidden() || !document.hasFocus();
const session = <T,>(key: string, fallback: T): T => {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
};
const remember = (key: string, value: unknown) => {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

/**
 * @param side the player's colour in this active game, or null (not playing, or the game isn't on)
 * @param plies moves played so far on the chain; the player's move to come is ply `plies + 1`
 * @param sign the game key's prompt-free signature (null while locked)
 */
export function useTurnFocus(gameId: bigint, side: "w" | "b" | null, plies: number, sign: (message: string) => Promise<`0x${string}` | null>) {
  const turn = useRef<Turn | null>(null);
  const signRef = useRef(sign);
  signRef.current = sign;
  const id = `${CHAIN.id}:${CONTRACT_ADDRESS.toLowerCase()}:${gameId}`;
  const myTurn = side !== null && (plies % 2 === 0 ? "w" : "b") === side;
  const ply = plies + 1;
  // Whether the turn below ends because the game moved on (a move landed, or the game ended) rather than
  // because the player went to another page of the app. Set while rendering, before the effect's cleanup.
  const ended = useRef(false);
  const shown = useRef({ ply, myTurn });
  if (shown.current.ply !== ply || shown.current.myTurn !== myTurn) {
    ended.current = true;
    shown.current = { ply, myTurn };
  }

  // One set of listeners for the life of the page: they only touch the turn in progress, if any.
  useEffect(() => {
    const update = () => {
      const t = turn.current;
      if (!t) return;
      const now = Date.now();
      if (t.hiddenSince === null && isHidden()) t.hiddenSince = now;
      if (t.hiddenSince !== null && !isHidden()) {
        t.hiddenMs += now - t.hiddenSince;
        t.hiddenSince = null;
      }
      const away = isAway();
      if (away && t.awaySince === null) {
        t.awaySince = now;
        if (!t.absentAtStart) t.count++;
      } else if (!away && t.awaySince !== null) {
        if (!t.absentAtStart) t.ms += now - t.awaySince;
        else t.hiddenMs = 0; // nothing they did on their move
        t.awaySince = null;
        t.absentAtStart = false;
      }
    };
    const events = ["visibilitychange", "blur", "focus", "pagehide", "pageshow"] as const;
    for (const e of events) window.addEventListener(e, update);
    document.addEventListener("visibilitychange", update);
    return () => {
      for (const e of events) window.removeEventListener(e, update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  useEffect(() => {
    ended.current = false;
    if (!myTurn) return;
    const open = session<Record<string, Turn>>(OPEN, {});
    const saved = open[id];
    const away = isAway();
    turn.current =
      saved && saved.ply === ply
        ? // Back from another page of the app mid-turn: that trip counts as a departure.
          { ...saved, count: saved.count + 1, awaySince: away ? Date.now() : null, hiddenSince: isHidden() ? Date.now() : null, absentAtStart: false }
        : { ply, count: 0, ms: 0, hiddenMs: 0, awaySince: away ? Date.now() : null, hiddenSince: isHidden() ? Date.now() : null, absentAtStart: away };
    if (saved) {
      delete open[id];
      remember(OPEN, open);
    }

    return () => {
      const t = turn.current;
      turn.current = null;
      if (!t) return;
      const now = Date.now();
      if (t.awaySince !== null && !t.absentAtStart) t.ms += now - t.awaySince;
      if (t.hiddenSince !== null && !t.absentAtStart) t.hiddenMs += now - t.hiddenSince;
      const focus: Focus = { count: t.count, ms: Math.round(t.ms), hiddenMs: Math.round(Math.min(t.hiddenMs, t.ms)) };
      if (!ended.current) {
        // Left the game for another page of the app before moving: pick the turn up again on return.
        remember(OPEN, { ...session<Record<string, Turn>>(OPEN, {}), [id]: { ...t, ...focus, awaySince: null, hiddenSince: null } });
        return;
      }
      const sent = session<string[]>(SENT, []);
      if (focus.count === 0 && sent.includes(id)) return;
      void (async () => {
        const signature = await signRef.current(focusMessage(CHAIN.id, CONTRACT_ADDRESS, gameId.toString(), t.ply, focus)).catch(() => null);
        if (!signature) return;
        const body = JSON.stringify({ game: gameId.toString(), ply: t.ply, ...focus, signature });
        const res = await fetch("/api/focus", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => null);
        if (res?.ok && !session<string[]>(SENT, []).includes(id)) remember(SENT, [...session<string[]>(SENT, []), id].slice(-200));
      })();
    };
  }, [myTurn, ply, id, gameId]);
}
