import Link from "next/link";
import { useNow } from "../lib/clock";
import { startLabel, useStartTimes } from "../lib/starts";
import { countdown } from "../lib/startTime";
import { useTournamentList } from "../lib/tournaments";

const GRACE = 3600; // a host can be late: an hour past its time, an open tournament is still about to start

/** The next tournament with a start time, counting down. Nothing when none is planned. */
export function NextUp({ className = "" }: { className?: string }) {
  const now = useNow();
  const { list } = useTournamentList(12);
  const startOf = useStartTimes();
  const next = list
    .flatMap((x) => {
      const at = startOf(x.t.id);
      return x.state === "open" && at !== undefined && now < at + GRACE ? [{ ...x, at }] : [];
    })
    .sort((a, b) => a.at - b.at)[0];
  if (!next) return null;
  const { t, at } = next;
  return (
    <section aria-label="Next tournament" className={className}>
      <p className="font-bold">
        {t.name} <span className="amount">{at > now ? `in ${countdown(at - now)}` : "is about to start"}</span>
      </p>
      <p className="soft mt-1 text-sm">
        {startLabel(at)}, your time. {t.players.length} {t.players.length === 1 ? "player" : "players"} so far.
      </p>
      <Link className="act act--sm act--bone mt-3" href={`/tournaments?t=${t.id}`}>
        Open it
      </Link>
    </section>
  );
}
