// Fair-play data kept off the chain, beside the notification sign-ups (Upstash): whether a player left the
// game page during their own turn, and players' reports about a game. Shared by the website (/api/focus,
// /api/report) and the risk service (tools/risk), which reads both after each game. No imports, so Node can
// load it directly.

/** Hash for one game: ply -> "count:ms:hiddenMs", written once per ply by that side's game key. */
export const focusKey = (chainId: number, chess: string, gameId: string) => `${chainId}:focus:${chess.toLowerCase()}:${gameId}`;

/** Hash for one game contract: "<gameId>:<reporter>" -> the report as JSON. One report per player per game. */
export const reportsKey = (chainId: number, chess: string) => `${chainId}:reports:${chess.toLowerCase()}`;

/** How long the focus record of a game is kept: long enough for a review, then it goes by itself. */
export const FOCUS_TTL_SECONDS = 90 * 86_400;
/** A report is taken up to this long after the game ends. */
export const REPORT_WINDOW_SECONDS = 7 * 86_400;
export const REPORT_NOTE_MAX = 300;

export const REPORT_REASONS = { engine: "Moves looked like an engine's", other: "Something else" } as const;
export type ReportReason = keyof typeof REPORT_REASONS;

export interface Focus {
  /** Times the player left the page (another tab or app, or another window) while it was their move. */
  count: number;
  /** For how long in all, in milliseconds. */
  ms: number;
  /** The part of `ms` the page was hidden (another tab or app, or the screen off), not just out of focus. */
  hiddenMs: number;
}

/** What a player's game key signs about one of their moves. Prompt-free: the key is already in memory. */
export const focusMessage = (chainId: number, chess: string, gameId: string, ply: number, f: Focus) =>
  `Away Chess fair play\n\nGame ${chainId}:${chess.toLowerCase()}:${gameId}, move ${ply}: left ${f.count} times, ${f.ms} ms away, ${f.hiddenMs} ms hidden.`;

export const encodeFocus = (f: Focus) => `${f.count}:${f.ms}:${f.hiddenMs}`;
export function decodeFocus(value: string): Focus | null {
  const [count, ms, hiddenMs] = value.split(":").map(Number);
  return [count, ms, hiddenMs].every((n) => Number.isInteger(n) && n >= 0) ? { count, ms, hiddenMs } : null;
}

/** What a player signs to report a game. */
export const reportMessage = (chainId: number, chess: string, gameId: string, reason: string, note: string, issuedAt: string) =>
  `Away Chess fair-play report\n\nGame ${chainId}:${chess.toLowerCase()}:${gameId}\nReason: ${reason}\nNote: ${note}\n\nTime: ${issuedAt}`;

export interface Report {
  game: string;
  by: string;
  against: string;
  reason: ReportReason;
  note: string;
  at: string;
}
