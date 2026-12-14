// The road to launch: test tournaments, then real money. Times are UTC. The cups show by default
// (NEXT_PUBLIC_EVENTS_LIVE=false hides them). The launch date shows only with NEXT_PUBLIC_LAUNCH_ANNOUNCED=true:
// it should wait for an auditor's report date in writing (docs/LAUNCH.md).
export interface LaunchEvent {
  name: string;
  /** ISO time it starts. */
  at: string;
  /** How long it counts as "on now", in hours. */
  hours: number;
  line: string;
  /** The tournament's number on the site, once it has been created: the button then opens it. */
  tournament?: number;
  launch?: boolean;
}

const ANNOUNCED = process.env.NEXT_PUBLIC_LAUNCH_ANNOUNCED === "true";

const EIGHT = "8 players, 3 + 2 blitz, everyone plays everyone. Test dollars.";

export const EVENTS: LaunchEvent[] = [
  { name: "Test Cup 1", at: "2026-12-18T18:00:00Z", hours: 3, line: EIGHT },
  { name: "Test Cup 2", at: "2026-12-20T18:00:00Z", hours: 3, line: EIGHT },
  { name: "Christmas Eve Cup", at: "2026-12-24T18:00:00Z", hours: 3, line: EIGHT },
  { name: "Test Cup 4", at: "2026-12-27T18:00:00Z", hours: 3, line: EIGHT },
  { name: "New Year Cup", at: "2027-01-01T18:00:00Z", hours: 3, line: "16 players in two groups, 3 + 2 blitz. The last one on test dollars." },
  { name: "Real money launch", at: "2027-01-10T18:00:00Z", hours: 24, line: "Away Chess opens for real stakes.", launch: true },
];

export const EVENTS_LIVE = process.env.NEXT_PUBLIC_EVENTS_LIVE !== "false";

/** What is on now or next, and the launch if that is still to come. `now` in unix seconds. */
export function upcoming(now: number, events = EVENTS.filter((e) => ANNOUNCED || !e.launch)) {
  const start = (e: LaunchEvent) => Date.parse(e.at) / 1000;
  const left = events.filter((e) => now < start(e) + e.hours * 3600).sort((a, b) => start(a) - start(b));
  const next = left[0];
  if (!next) return null;
  const launch = left.find((e) => e.launch && e !== next);
  return { next, startsIn: Math.max(0, start(next) - now), on: now >= start(next), launch };
}

/** "5d 3h", "3h 20m", "4m 10s": the two units that matter. */
export function countdown(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`;
}
