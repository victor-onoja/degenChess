import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useBalance } from "wagmi";
import { CHAIN, NAMES_ADDRESS } from "../config";
import { useDegenAccount } from "../lib/account";
import { cleanName, NAME_HINT, useNameStatus, useUsername } from "../lib/names";
import { Icon } from "./Icon";
import { Info } from "./Info";
import { NameEditor } from "./NameEditor";
import { Sheet } from "./Sheet";
import { AddFunds } from "./WalletSections";

/** A username, then the passkey: an account is never made without a name. */
export function SignUpForm({ action = "Play now", autoFocus = false }: { action?: string; autoFocus?: boolean }) {
  const { busy, signUp, unlock } = useDegenAccount();
  const [name, setName] = useState("");
  const [asked, setAsked] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const status = useNameStatus(name, null);
  // Without a names register (a bare local chain) there is nothing to check a name against.
  const ready = !NAMES_ADDRESS || status === "available";
  const hint = status === "empty" ? (asked ? "Pick a username first: 3 to 16 letters, numbers or _" : null) : NAME_HINT[status];
  return (
    <>
      <form
        className="entry"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) return void signUp(name);
          setAsked(true);
          input.current?.focus();
        }}
      >
        <input
          ref={input}
          autoFocus={autoFocus}
          value={name}
          onChange={(e) => setName(cleanName(e.target.value))}
          placeholder="pick a username"
          aria-label="Username"
          aria-describedby="signup-hint"
          maxLength={16}
          autoComplete="off"
          autoCapitalize="none"
        />
        <button type="submit" className="act" disabled={busy !== null || (!ready && status !== "empty")}>
          {busy ?? action}
        </button>
      </form>
      <p
        id="signup-hint"
        aria-live="polite"
        className={hint ? "mt-2 text-sm" : ""}
        style={{ color: status === "taken" || status === "empty" ? "var(--alert)" : status === "available" ? "var(--gold)" : "var(--bone-soft)" }}
      >
        {hint && (hint.endsWith(".") ? hint : `${hint}.`)}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="soft">Played here before?</span>
        <button type="button" className="act min-w-[9rem]" disabled={busy !== null} onClick={() => void unlock()}>
          Sign in
        </button>
        <Info about="your passkey">One tap with Face ID or a fingerprint. Opponents see your username, never your address.</Info>
      </div>
      <p className="soft mt-2 text-xs">
        By playing you confirm you&apos;re 18 or older and agree to the{" "}
        <Link className="link" href="/terms">
          terms
        </Link>{" "}
        and{" "}
        <Link className="link" href="/privacy">
          privacy notice
        </Link>
        .
      </p>
    </>
  );
}

/** The same form on every other page, opened by "Play now". */
export function SignUpSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet labelledBy="signup-title" onClose={onClose}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id="signup-title" className="text-lg font-bold">
          Pick a username
        </h2>
        <button className="ghost" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <SignUpForm action="Create account" autoFocus />
    </Sheet>
  );
}

/**
 * An account without a username (made before names were required, or whose name was taken while it was
 * signing up) chooses one before playing. `hold` keeps it away from a player whose clock is running.
 */
export function UsernameGate({ hold = false }: { hold?: boolean }) {
  const { address, busy, signOut } = useDegenAccount();
  const name = useUsername(address);
  const missing = !!address && name === null;
  const { data: gas } = useBalance({ address: address ?? undefined, chainId: CHAIN.id, query: { enabled: missing, refetchInterval: 4000 } });
  const [show, setShow] = useState(false);
  // A sign-up claims the name a moment after the account exists, so give it that moment. Once shown,
  // it stays through the player's own claim.
  useEffect(() => {
    if (!missing) return setShow(false);
    if (busy !== null) return;
    const t = setTimeout(() => setShow(true), 1500);
    return () => clearTimeout(t);
  }, [missing, busy]);
  if (!show || hold) return null;
  return (
    <Sheet labelledBy="gate-title">
      <h2 id="gate-title" className="text-lg font-bold">
        Choose a username
      </h2>
      <p className="soft mb-4 mt-1 text-sm">You need one to play. Opponents and spectators see it instead of your address.</p>
      <NameEditor autoFocus />
      {gas?.value === 0n && (
        <section className="mt-6">
          <h3 className="field-label">Your account needs a little MON first</h3>
          <AddFunds />
        </section>
      )}
      <p className="soft mt-5 text-sm">
        Not your account?{" "}
        <button className="link" disabled={busy !== null} onClick={signOut}>
          Switch account
        </button>
      </p>
    </Sheet>
  );
}
