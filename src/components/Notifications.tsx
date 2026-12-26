import { TOPICS, type Topic } from "../lib/pushShared";
import { usePush, useInstall } from "../lib/push";
import { Info } from "./Info";

const CHOICES: { topic: Topic; label: string; line: string }[] = [
  { topic: "games", label: "My games", line: "Someone sits down at your board, a cup opponent opens your game, or it's your move in a game without a clock." },
  { topic: "cups", label: "My tournaments", line: "30, 5 and 1 minute before one you joined starts, and when the host starts it." },
  { topic: "open", label: "New games", line: "Someone created a game and is waiting for an opponent. At most one every 5 minutes, never above your stake limit." },
];

const HOME_SCREEN = "On iPhone and iPad, notifications need Away Chess on your Home Screen: tap Share, then Add to Home Screen, open it from there and tap Sign in.";

/** Notifications and "install the app", in the wallet and the steps after sign-up. Only what the player picks: no promotions. */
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
    <section>
      {push.support === "ok" && (
        <>
          <p className="soft text-sm">Only about games and tournaments. We never send promotions.</p>
          <div className="mt-3 flex flex-col">
            {CHOICES.map((c) => (
              <div key={c.topic} className="flex min-h-[48px] items-center justify-between gap-3">
                <span className="font-medium">
                  {c.label} <Info about={c.label}>{c.line}</Info>
                </span>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-label={c.label}
                  aria-checked={on.includes(c.topic)}
                  disabled={push.busy}
                  onClick={() => toggle(c.topic)}
                />
              </div>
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

/** Straight after sign-up: one tap turns on everything. The toggles are in the wallet for turning things off. */
export function TurnOnNotifications() {
  const push = usePush();
  if (push.topics !== null)
    return (
      <>
        <p className="mb-3 font-bold">Notifications are on.</p>
        <NotificationsSection />
      </>
    );
  if (push.support !== "ok") return <NotificationsSection />;
  return (
    <section>
      <p>Know when someone sits down at your board, when it&apos;s your move, and before a tournament you joined starts.</p>
      <p className="soft mt-1 text-sm">Nothing else, and never promotions. You can turn either off in your wallet.</p>
      <button className="act act--bone mt-4 w-full" disabled={push.busy} onClick={() => void push.enable([...TOPICS])}>
        {push.busy ? "Turning on..." : "Turn on notifications"}
      </button>
      <p className="soft mt-1 text-xs">The browser asks first, then your passkey.</p>
      <Confirm push={push} />
    </section>
  );
}

/** One tap to be told about one thing, where it matters: on the waiting screen, or in a tournament you joined. */
export function NotifyMe({ topic, ask, on }: { topic: Topic; ask: string; on: string }) {
  const push = usePush();
  // Beside a game or a tournament, a short line; the how and the why are behind the "i".
  if (push.support === "home-screen")
    return (
      <p className="soft text-xs">
        Notifications need the Home Screen app <Info about="notifications on iPhone">{HOME_SCREEN}</Info>
      </p>
    );
  if (push.topics?.includes(topic))
    return (
      <p className="soft text-xs">
        Notifications on <Info about="these notifications">{on}</Info>
      </p>
    );
  if (push.support !== "ok") return null;
  return (
    <>
      <button className="act act--bone w-full" disabled={push.busy} onClick={() => void (push.topics ? push.choose([...push.topics, topic]) : push.enable([...TOPICS]))}>
        {push.busy ? "Turning on..." : ask}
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
