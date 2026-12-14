import Link from "next/link";
import { useEffect, useState } from "react";
import { DISCORD_URL, IS_MAINNET } from "../config";
import { useNow } from "../lib/clock";
import { countdown, EVENTS_LIVE, upcoming } from "../lib/events";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The next test cup or the launch, counting down in the visitor's own time. */
export function NextUp({ className = "" }: { className?: string }) {
  const now = useNow();
  // Dates are in the visitor's time zone, which the server doesn't know: draw only in the browser.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const up = EVENTS_LIVE && !IS_MAINNET && mounted ? upcoming(now) : null;
  if (!up) return null;
  const { next, on, startsIn, launch } = up;
  return (
    <section aria-label="Next event" className={className}>
      <p className="font-bold">
        {next.name} <span className="amount">{on ? "is on now" : `in ${countdown(startsIn)}`}</span>
      </p>
      <p className="soft mt-1 text-sm">
        {when(next.at)}, your time. {next.line}{" "}
        {next.launch ? (
          <Link className="link" href="/mainnet">
            What changes
          </Link>
        ) : next.tournament !== undefined ? (
          <Link className="link" href={`/tournaments?t=${next.tournament}`}>
            {on ? "Watch it" : "Join it"}
          </Link>
        ) : (
          DISCORD_URL && (
            <a className="link" href={DISCORD_URL} target="_blank" rel="noreferrer">
              Get a place on Discord
            </a>
          )
        )}
      </p>
      {launch && <p className="soft mt-1 text-sm">Real money opens {when(launch.at)}.</p>}
    </section>
  );
}
