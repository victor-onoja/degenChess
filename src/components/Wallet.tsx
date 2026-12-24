import { useState, type ReactNode } from "react";
import { useBalance } from "wagmi";
import { CHAIN, RATINGS_ADDRESS, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { useTokenState } from "../lib/contract";
import { formatToken } from "../lib/format";
import { useInstall, usePush } from "../lib/push";
import { Icon } from "./Icon";
import { NotificationsSection } from "./Notifications";
import { RatingLink } from "./RatingLink";
import { ResponsiblePlay } from "./ResponsiblePlay";
import { Sheet } from "./Sheet";
import { AddFunds, Invites, ReturnedWinnings, SendMoney, useInviteEarnings } from "./WalletSections";

/** Your money outside a game: the balance, then one line for each thing you can do. Each opens on its own. */
export function Wallet({ onClose }: { onClose: () => void }) {
  const { address } = useDegenAccount();
  const { balance } = useTokenState();
  const { data: gas } = useBalance({ address: address ?? undefined, chainId: CHAIN.id, query: { enabled: !!address } });
  const earned = useInviteEarnings();
  const { support } = usePush();
  const { how } = useInstall();
  const [open, setOpen] = useState<string | null>(null);
  if (!address) return null;

  const parts: { title: string; hint?: ReactNode; body: ReactNode }[] = [
    { title: "Add funds", body: <AddFunds /> },
    { title: "Send", body: <SendMoney /> },
    { title: "Invites", hint: earned > 0n && <span className="amount">{`+${formatToken(earned)} ${TOKEN_SYMBOL}`}</span>, body: <Invites /> },
    // Hidden where no ratings register is deployed (mainnet, until one is).
    ...(RATINGS_ADDRESS ? [{ title: "Chess.com rating", body: <RatingLink /> }] : []),
    ...(support !== "off" || how !== null ? [{ title: "Notifications", body: <NotificationsSection /> }] : []),
    { title: "Your limits", body: <ResponsiblePlay /> },
  ];
  const part = parts.find((p) => p.title === open);

  return (
    <Sheet labelledBy="wallet-title" onClose={onClose}>
      <div className="flex items-center gap-3">
        {part && (
          <button className="ghost" aria-label="Back to your money" onClick={() => setOpen(null)}>
            <Icon name="back" />
          </button>
        )}
        <h2 id="wallet-title" className="min-w-0 flex-1 text-lg font-bold">
          {part ? part.title : "Your money"}
        </h2>
        <button className="ghost" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      {part ? (
        <div className="mt-5">{part.body}</div>
      ) : (
        <>
          <p className="amount text-3xl">
            {formatToken(balance)} {TOKEN_SYMBOL}
          </p>
          <p className="soft text-xs">{gas ? `${Number(gas.formatted).toFixed(3)} MON for gas` : "\u00a0"}</p>
          <ReturnedWinnings />
          <ul className="facts mt-5">
            {parts.map((p) => (
              <li key={p.title}>
                <button className="menu-row" onClick={() => setOpen(p.title)}>
                  <span className="flex-1">{p.title}</span>
                  {p.hint}
                  <Icon name="next" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}
