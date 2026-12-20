import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { erc20Abi, isAddress, keccak256, parseUnits, toBytes, zeroAddress } from "viem";
import { useReadContract } from "wagmi";
import { IS_MAINNET, TOKEN_DECIMALS, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { chessContract, tokenContract, useTokenState } from "../lib/contract";
import { formatToken, sameAddress } from "../lib/format";
import { cleanName, NAME_RULE, namesContract, useNames } from "../lib/names";
import { inviteUrl, shareInvite } from "../lib/share";
import { Icon } from "./Icon";

// The parts of "Your money", each shown on its own in the wallet and in the steps after sign-up.

/** Your address, as a code to scan or text to copy. */
export function AddFunds() {
  const { address } = useDegenAccount();
  const [qr, setQr] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!address) return;
    QRCode.toString(address, { type: "svg", margin: 0, color: { dark: "#0a0a14", light: "#f1e9d6" } }).then(setQr, () => setQr(""));
  }, [address]);
  if (!address) return null;
  return (
    <>
      <p className="soft text-sm">
        Send {TOKEN_SYMBOL} on Monad to your account address. It arrives in about a second. Only send on Monad: other
        networks won&apos;t reach you.
      </p>
      <div className="mt-3 flex items-center gap-4">
        {qr && <div className="h-28 w-28 shrink-0 rounded-[3px] bg-[var(--bone)] p-2" dangerouslySetInnerHTML={{ __html: qr }} />}
        <div className="min-w-0">
          <code className="block break-all text-xs">{address}</code>
          <button
            className="act act--sm act--bone mt-2"
            onClick={() => {
              void navigator.clipboard?.writeText(address).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? "Copied" : "Copy address"}
          </button>
        </div>
      </div>
      <p className="soft mt-3 text-xs">
        {IS_MAINNET
          ? "Each stake and withdrawal uses a little MON for gas. You can send MON to the same address."
          : "This is the test network: new players get 100 test dollars at sign-up, and they have no value."}
      </p>
    </>
  );
}

/** What this player has earned from the games of people they invited. */
export function useInviteEarnings(): bigint {
  const { address } = useDegenAccount();
  const { data } = useReadContract({ ...chessContract, functionName: "referralEarnings", args: [address ?? zeroAddress], query: { enabled: !!address } });
  return data ?? 0n;
}

export function Invites() {
  const { address, busy, sendMoney } = useDegenAccount();
  const { nameOf } = useNames([address]);
  const earned = useInviteEarnings();
  const myRef = (address && nameOf(address)) || address || "";
  return (
    <>
      <p className="soft text-sm">
        Every link you share carries your name. When someone signs up through it, you earn 20% of the fee on each game
        they finish. Draws are free for everyone.
      </p>
      <div className="mt-3 flex items-stretch">
        <code className="flex min-h-[44px] min-w-0 flex-1 items-center truncate rounded-l-[3px] bg-[var(--field)] px-3 text-xs">
          {myRef ? inviteUrl(myRef).replace(/^https?:\/\//, "") : ""}
        </code>
        <button className="act act--sm act--bone shrink-0" style={{ minHeight: 44, borderRadius: "0 3px 3px 0" }} onClick={() => void shareInvite(myRef)}>
          <Icon name="share" size={18} /> Share
        </button>
      </div>
      {address && !nameOf(address) && <p className="soft mt-1 text-xs">Choose a username for a shorter link.</p>}
      <div className="mt-3 flex items-center justify-between gap-3">
        <span>
          Earned{" "}
          <span className="amount">
            {formatToken(earned)} {TOKEN_SYMBOL}
          </span>
        </span>
        <button
          className="act act--sm"
          disabled={!earned || busy !== null}
          onClick={() => sendMoney("Withdraw invite earnings", () => [{ ...chessContract, functionName: "withdrawReferralEarnings" }])}
        >
          Withdraw
        </button>
      </div>
    </>
  );
}

/** Winnings returned to you after an opponent was found cheating (see the contract's `penalize`). */
export function ReturnedWinnings() {
  const { address, busy, sendMoney } = useDegenAccount();
  const { data: credit } = useReadContract({ ...chessContract, functionName: "credits", args: [address ?? zeroAddress], query: { enabled: !!address } });
  if (!credit) return null;
  return (
    <div className="mt-3 flex items-center justify-between gap-3">
      <span>
        Returned after a fair-play review{" "}
        <span className="amount">
          {formatToken(credit)} {TOKEN_SYMBOL}
        </span>
      </span>
      <button
        className="act act--sm"
        disabled={busy !== null}
        onClick={() => sendMoney("Withdraw returned winnings", () => [{ ...chessContract, functionName: "withdrawCredit" }])}
      >
        Withdraw
      </button>
    </div>
  );
}

/** Send to anyone by username or address. Asks for the passkey, like every money action. */
export function SendMoney() {
  const { address, busy, sendMoney } = useDegenAccount();
  const { balance } = useTokenState();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");

  // The recipient: an address as typed, or the owner of a username.
  const name = to.startsWith("0x") ? "" : cleanName(to);
  const { data: holder } = useReadContract({
    ...namesContract,
    functionName: "ownerOfName",
    args: [keccak256(toBytes(NAME_RULE.test(name) ? name : "_"))],
    query: { enabled: NAME_RULE.test(name) },
  });
  const recipient = isAddress(to) ? to : holder && holder !== zeroAddress ? holder : null;
  const { label } = useNames([recipient]);
  let value: bigint | null = null;
  try {
    value = amount.trim() ? parseUnits(amount.trim(), TOKEN_DECIMALS) : null;
  } catch {}
  const problem = !to
    ? null
    : !recipient
      ? NAME_RULE.test(name) && holder === zeroAddress
        ? "No player has that username."
        : isAddress(to) || NAME_RULE.test(name)
          ? null
          : "Enter a username or a 0x address."
      : sameAddress(recipient, address ?? undefined)
        ? "That's you."
        : value !== null && balance !== undefined && value > balance
          ? `You have ${formatToken(balance)} ${TOKEN_SYMBOL}.`
          : null;
  const canSend = !!recipient && !problem && value !== null && value > 0n && busy === null;

  async function send() {
    if (!recipient || value === null) return;
    const done = await sendMoney(`Send ${amount} ${TOKEN_SYMBOL} to ${label(recipient)}`, () => [
      { address: tokenContract.address, abi: erc20Abi, functionName: "transfer", args: [recipient, value] },
    ]);
    if (done) {
      setTo("");
      setAmount("");
    }
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSend) void send();
      }}
    >
      <input
        value={to}
        onChange={(e) => setTo(e.target.value.trim())}
        placeholder="username or 0x address"
        aria-label="Send to"
        className="min-h-[44px] px-3"
        autoComplete="off"
      />
      <div className="flex items-stretch">
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder={`amount in ${TOKEN_SYMBOL}`}
          aria-label="Amount"
          inputMode="decimal"
          className="min-h-[44px] w-full min-w-0 px-3"
        />
        <button type="submit" className="act act--sm shrink-0" style={{ minHeight: 44, borderRadius: 0 }} disabled={!canSend}>
          Send
        </button>
      </div>
      <span className="text-xs" style={{ color: problem ? "var(--alert)" : "var(--bone-soft)" }}>
        {problem ?? (recipient ? `To ${label(recipient)}. Asks for your passkey.` : "Asks for your passkey.")}
      </span>
    </form>
  );
}
