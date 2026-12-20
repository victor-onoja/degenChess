import { useEffect, useState, type ReactNode } from "react";
import { RATINGS_ADDRESS, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { useTokenState } from "../lib/contract";
import { formatToken } from "../lib/format";
import { useUsername } from "../lib/names";
import { useInstall, usePush } from "../lib/push";
import { saveWelcome, welcomeStep } from "../lib/welcome";
import { NotificationsSection } from "./Notifications";
import { RatingLink } from "./RatingLink";
import { ResponsiblePlay } from "./ResponsiblePlay";
import { Sheet } from "./Sheet";
import { AddFunds, Invites } from "./WalletSections";

/** After an account and its username exist: the things worth setting up, one at a time, each one skippable. */
export function Welcome() {
  const { address, busy } = useDegenAccount();
  const name = useUsername(address);
  const { balance } = useTokenState();
  const { support } = usePush();
  const { how } = useInstall();
  const [step, setStep] = useState<number | null>(null);

  // Opens once the sign-up has finished; after that a step's own passkey prompts don't close it.
  useEffect(() => {
    if (step === null && address && name && busy === null) setStep(welcomeStep());
  }, [step, address, name, busy]);
  if (step === null || !address || !name) return null;

  const steps: { title: string; body: ReactNode }[] = [
    ...(RATINGS_ADDRESS ? [{ title: "Connect your chess.com account", body: <RatingLink /> }] : []),
    { title: "Invite friends and earn", body: <Invites /> },
    ...(support !== "off" || how !== null ? [{ title: "Turn on notifications", body: <NotificationsSection /> }] : []),
    {
      title: "Add, receive and send money",
      body: (
        <>
          <p className="mb-3">
            You have{" "}
            <span className="amount">
              {formatToken(balance)} {TOKEN_SYMBOL}
            </span>
            . To send some, tap your balance at the top of the page, then Send: a username is all you need.
          </p>
          <AddFunds />
        </>
      ),
    },
    { title: "Set your limits", body: <ResponsiblePlay /> },
  ];
  const at = Math.min(step, steps.length - 1);
  const last = at === steps.length - 1;
  const go = (to: number) => {
    saveWelcome(to);
    setStep(to);
  };
  const finish = () => {
    saveWelcome("done");
    setStep(null);
  };

  return (
    <Sheet labelledBy="welcome-title">
      <div className="flex items-baseline justify-between gap-4 text-sm">
        <p className="min-w-0 truncate font-bold">Welcome, {name}</p>
        <p className="soft shrink-0">
          {at + 1} of {steps.length}
        </p>
      </div>
      <div className="steps mt-3" aria-hidden="true">
        {steps.map((s, i) => (
          <span key={s.title} data-done={i <= at} />
        ))}
      </div>
      <h2 id="welcome-title" className="mb-3 mt-5 text-2xl font-extrabold">
        {steps[at].title}
      </h2>
      <div key={steps[at].title}>{steps[at].body}</div>
      <div className="sheet__foot">
        {at > 0 && (
          <button className="ghost" style={{ minHeight: 56 }} onClick={() => go(at - 1)}>
            Back
          </button>
        )}
        <button className="act act--bone flex-1" onClick={() => (last ? finish() : go(at + 1))}>
          {last ? "Start playing" : "Next"}
        </button>
      </div>
      {!last && (
        <button className="link mx-auto mt-3 block min-h-[44px] text-sm" onClick={finish}>
          Skip, I&apos;ll do this later
        </button>
      )}
    </Sheet>
  );
}
