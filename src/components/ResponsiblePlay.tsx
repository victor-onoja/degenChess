import { useState } from "react";
import { parseUnits } from "viem";
import { useReadContract } from "wagmi";
import { TOKEN_DECIMALS, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { chessContract, formatWait, isCapped, useLimits } from "../lib/contract";
import { useNow } from "../lib/clock";
import { formatToken } from "../lib/format";

const BREAKS = [
  { label: "1 day", days: 1 },
  { label: "1 week", days: 7 },
  { label: "1 month", days: 30 },
  { label: "6 months", days: 182 },
];

/**
 * The player's own limits, kept by the contract: a cap on their stakes (lowering applies at once,
 * raising waits a day) and a break from staking they can extend but not end early.
 */
export function ResponsiblePlay() {
  const { address, busy, sendMoney } = useDegenAccount();
  const limits = useLimits(address);
  const { data: own } = useReadContract({
    ...chessContract,
    functionName: "selfLimitsOf",
    args: address ? [address] : undefined,
    query: { enabled: !!address, refetchInterval: 30_000 },
  });
  const [input, setInput] = useState("");
  const now = useNow();
  if (!address || !own) return null;

  const [cap, pendingCap, pendingAt, excludedUntil] = own;
  const onBreak = Number(excludedUntil) > now;
  let value: bigint | null = null;
  try {
    value = input.trim() === "" ? null : parseUnits(input.trim(), TOKEN_DECIMALS);
  } catch {}

  function takeBreak(days: number) {
    const ok = window.confirm(
      `Pause staking for ${days === 1 ? "a day" : `${days} days`}? You can still withdraw and play the practice board, but you can't stake, and the pause can't be ended early.`
    );
    if (!ok) return;
    const until = BigInt(Math.max(now, Number(excludedUntil)) + days * 86400);
    void sendMoney("Pause staking", () => [{ ...chessContract, functionName: "selfExclude", args: [until] }]);
  }

  return (
    <section className="mt-6">
      <h3 className="field-label">Your limits</h3>
      {isCapped(limits) && (
        <p className="soft text-sm">
          Account limit: {formatToken(limits!.maxStake)} {TOKEN_SYMBOL} a game. It rises as you play.
        </p>
      )}
      <p className="mt-1 text-sm">
        Your own limit:{" "}
        <span className="amount">{cap > 0n ? `${formatToken(cap)} ${TOKEN_SYMBOL} a game` : "none"}</span>
        {Number(pendingAt) > now && (
          <span className="soft">
            {" "}
            (changing to {pendingCap > 0n ? `${formatToken(pendingCap)} ${TOKEN_SYMBOL}` : "none"} in {formatWait(Number(pendingAt) - now)})
          </span>
        )}
      </p>
      <div className="mt-2 flex items-stretch gap-2">
        <input
          className="min-h-[44px] min-w-0 flex-1 rounded-[3px] bg-[var(--field)] px-3 text-sm"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={`Most you want to stake, in ${TOKEN_SYMBOL}`}
          inputMode="decimal"
          aria-label="Your own stake limit"
        />
        <button
          className="act act--sm"
          disabled={busy !== null || value === null}
          onClick={() => value !== null && sendMoney("Set your stake limit", () => [{ ...chessContract, functionName: "setSelfStakeLimit", args: [value!] }])}
        >
          Set
        </button>
      </div>
      <p className="soft mt-1 text-xs">
        Lowering it works straight away. Raising or removing it (enter 0) takes 24 hours, so a decision made mid-game can&apos;t undo it.
      </p>

      <p className="mt-4 text-sm">{onBreak ? `Staking paused until ${new Date(Number(excludedUntil) * 1000).toLocaleString()}.` : "Take a break from staking:"}</p>
      <div className="rank mt-2" role="group" aria-label={onBreak ? "Extend your break" : "Take a break"}>
        {BREAKS.map((b) => (
          <button key={b.days} className="rank__square" disabled={busy !== null} onClick={() => takeBreak(b.days)}>
            {onBreak ? `+${b.label}` : b.label}
          </button>
        ))}
      </div>
    </section>
  );
}
