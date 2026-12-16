import type { Topic } from "../lib/pushShared";
import { usePush, useInstall } from "../lib/push";

const CHOICES: { topic: Topic; label: string; line: string }[] = [
  { topic: "games", label: "My games", line: "Someone sits down at your board, a cup opponent opens your game, or it's your move in a game without a clock." },
  { topic: "cups", label: "Cups", line: "Half an hour before each cup starts." },
];

const HOME_SCREEN = "On iPhone and iPad, notifications need Away Chess on your Home Screen: tap Share, then Add to Home Screen, and open it from there.";

/** Notifications and "install the app", in the wallet panel. Only what the player picks: no promotions. */
export function NotificationsSection() {
  const push = usePush();
  const { how, install } = useInstall();
  if (push.support === "off" && how === null) return null;
  const on = push.topics ?? [];

  const toggle = (topic: Topic) => {
    const next = on.includes(topic) ? on.filter((t) => t !== topic) : [...on, topic];
    if (push.topics === null) void push.enable(next);
    else void push.choose(next);
  };

  return (
    <section className="mt-6">
      <h3 className="field-label">Notifications</h3>
      {push.support === "ok" && (
        <>
          <p className="soft text-sm">Only about your own games and the cups you choose. We never send promotions.</p>
          <div className="mt-3 flex flex-col gap-2">
            {CHOICES.map((c) => (
              <button
                key={c.topic}
                className="rank__square flex min-h-[44px] w-full flex-col items-start px-3 py-2 text-left"
                aria-pressed={on.includes(c.topic)}
                disabled={push.busy}
                onClick={() => toggle(c.topic)}
              >
                <span className="font-medium">
                  {c.label}: {on.includes(c.topic) ? "on" : "off"}
                </span>
                <span className="soft text-xs">{c.line}</span>
              </button>
            ))}
          </div>
          {push.topics === null && <p className="soft mt-1 text-xs">Switching one on asks the browser, then your passkey, once on this device.</p>}
        </>
      )}
      {push.support === "home-screen" && <p className="soft text-sm">{HOME_SCREEN}</p>}
      {push.support === "blocked" && <p className="soft text-sm">Notifications are blocked for this site. Allow them in the browser&apos;s site settings, then come back here.</p>}
      <Confirm push={push} />
      {how === "prompt" && (
        <button className="act act--sm act--bone mt-3" onClick={() => void install()}>
          Install the app
        </button>
      )}
    </section>
  );
}

/** On the waiting screen: one tap to be told when someone sits down. */
export function NotifyWhenSeated() {
  const push = usePush();
  if (push.support === "home-screen") return <p className="soft text-xs">{HOME_SCREEN}</p>;
  if (push.support !== "ok" || push.topics?.includes("games")) {
    return push.topics?.includes("games") ? <p className="soft text-xs">Notifications are on: we&apos;ll tell you when someone sits down.</p> : null;
  }
  return (
    <>
      <button className="act act--bone w-full" disabled={push.busy} onClick={() => void (push.topics ? push.choose([...push.topics, "games"]) : push.enable(["games"]))}>
        {push.busy ? "Turning on..." : "Notify me when someone sits down"}
      </button>
      <Confirm push={push} />
    </>
  );
}

function Confirm({ push }: { push: ReturnType<typeof usePush> }) {
  return (
    <>
      {push.confirm && (
        <button className="act act--sm mt-2" disabled={push.busy} onClick={() => void push.confirm?.()}>
          Confirm with your passkey
        </button>
      )}
      {push.error && (
        <p className="mt-1 text-xs" style={{ color: "var(--alert)" }}>
          {push.error}
        </p>
      )}
    </>
  );
}
