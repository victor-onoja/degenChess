// When a tournament starts. The contract has no start time (the host presses Start), so the one the host
// picks is kept beside the notification sign-ups, signed with their passkey. Shared by the website
// (/api/starts) and the notifier (tools/notify). No imports, so Node can load it directly.

/** Hash for one Tournaments contract: tournament number -> unix seconds it is due to start. */
export const startsKey = (chainId: number, tournaments: string) => `${chainId}:starts:${tournaments.toLowerCase()}`;

/** When its players are reminded, in seconds before the start: 30, 5 and 1 minute. */
export const REMIND_AT = [30 * 60, 5 * 60, 60];
/** A tournament with fewer players than this has no reminders: it isn't on yet. */
export const REMIND_MIN_PLAYERS = 2;
export const MAX_AHEAD_SECONDS = 90 * 86_400;

/** What the host signs to set or move the start of their tournament. */
export const startMessage = (tournament: string, startsAt: number, issuedAt: string) =>
  `Away Chess tournament\n\nTournament ${tournament} starts at ${new Date(startsAt * 1000).toISOString()}.\n\nTime: ${issuedAt}`;

/** "5d 3h", "3h 20m", "4m 10s": the two units that matter. */
export function countdown(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`;
}
