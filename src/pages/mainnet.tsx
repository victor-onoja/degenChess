import Link from "next/link";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { createPublicClient, formatUnits, http } from "viem";
import { monad } from "viem/chains";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { AccountBar } from "../components/AccountBar";
import { Seo } from "../components/Seo";
import { Wordmark } from "../components/Wordmark";
import { IS_MAINNET, MAINNET_URL, TESTNET_URL } from "../config";
import { degenChessAbi, tournamentsAbi } from "../contracts/abi";
import { MONAD_MAINNET } from "../deployments";
import { formatBps } from "../lib/format";

// This page describes the real-money site, from either site, so it reads the mainnet contracts
// directly rather than whichever chain the app is pointed at. Until they are deployed it says the same
// things without the numbers.
const USDC = "USDC";
const USDC_DECIMALS = 6;

const host = (url: string) =>
  url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** 86400 -> "24 hours", 600 -> "10 minutes", 0 -> null (no wait). */
function waitWords(seconds: number): string | null {
  if (seconds <= 0) return null;
  if (seconds % 3600 === 0)
    return `${seconds / 3600} hour${seconds === 3600 ? "" : "s"}`;
  const m = Math.round(seconds / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

interface Terms {
  /** Per-game limit for a new account, in USDC; null when there is none. */
  maxStake: string | null;
  hold: string | null;
  fee: number;
  cut: number | undefined;
}

/** What a new account starts with and what we charge, read from the mainnet contracts. */
function useMainnetTerms() {
  const chess = MONAD_MAINNET.chess as `0x${string}` | "";
  const tournaments = MONAD_MAINNET.tournaments as `0x${string}` | "";
  const { data } = useQuery({
    queryKey: ["mainnet-terms", chess, tournaments],
    enabled: !!chess,
    staleTime: 60_000,
    queryFn: async (): Promise<Terms> => {
      const client = createPublicClient({ chain: monad, transport: http() });
      const address = chess as `0x${string}`;
      const [[maxStake, payoutHold], fee, cut] = await Promise.all([
        client.readContract({
          address,
          abi: degenChessAbi,
          functionName: "tierPolicy",
          args: [0n],
        }),
        client.readContract({
          address,
          abi: degenChessAbi,
          functionName: "feeBps",
        }),
        tournaments
          ? client
              .readContract({
                address: tournaments,
                abi: tournamentsAbi,
                functionName: "feeBps",
              })
              .catch(() => undefined)
          : undefined,
      ]);
      return {
        maxStake:
          maxStake >= 2n ** 255n
            ? null
            : Number(formatUnits(maxStake, USDC_DECIMALS)).toLocaleString(),
        hold: waitWords(Number(payoutHold)),
        fee: Number(fee),
        cut: cut === undefined ? undefined : Number(cut),
      };
    },
  });
  return data;
}

export default function MainnetPage() {
  const terms = useMainnetTerms();
  const mainnet = host(MAINNET_URL);
  const testnet = host(TESTNET_URL);

  const sections: { title: string; body: ReactNode[] }[] = [
    {
      title: "Every account starts fresh",
      body: [
        <>
          A passkey belongs to the web address it was made on. The one you made
          on {testnet} only works there, so at {mainnet} you make a new account
          with a new passkey. Your test games, rating and test dollars stay on
          the test site. Test dollars were never money, and they don&apos;t move
          across.
        </>,
        <>
          Usernames start fresh too. Pick yours again when you sign up: first
          come, first served.
        </>,
      ],
    },
    {
      title: `Stakes are ${USDC} on Monad`,
      body: [
        <>
          Your wallet (top right, once you&apos;re in) shows your account&apos;s
          address. Send {USDC} to it <strong>on the Monad network</strong> from
          an exchange or another wallet. Sending on any other network can lose
          the money. To take money out, send it from your wallet to any Monad
          address. There is no faucet.
        </>,
        <>
          Every move is a transaction on Monad, so your account also needs a
          little MON for network fees. Keep some next to your {USDC}.
        </>,
      ],
    },
    {
      title: "New accounts start small",
      body: [
        terms === undefined ? (
          <>
            A new account has a per-game stake limit, and its winnings wait a
            short time after each game before they can be withdrawn.
          </>
        ) : (
          <>
            A new account can stake{" "}
            {terms.maxStake === null
              ? "any amount"
              : `up to ${terms.maxStake} ${USDC}`}{" "}
            per game
            {terms.hold ? (
              <>
                , and its winnings wait {terms.hold} after each game before they
                can be withdrawn
              </>
            ) : null}
            . That wait is when a flagged game gets reviewed.
          </>
        ),
        <>
          The limit rises and the wait gets shorter as you play fair games
          against different opponents. The{" "}
          <Link className="link" href="/fair-play">
            fair-play page
          </Link>{" "}
          explains how. You can also set a lower limit of your own, or pause
          staking, in your wallet.
        </>,
      ],
    },
    {
      title: "What we charge",
      body: [
        <>
          {terms === undefined ? "A small share" : formatBps(terms.fee)} of the
          pot on games that end in a win. Draws are free. Tournaments with a
          prize pot pay{" "}
          {terms?.cut === undefined ? "a share" : formatBps(terms.cut)} of the
          pot. The fee is fixed when a game or tournament is created, and the
          contract caps it at 20%.
          {IS_MAINNET && (
            <>
              {" "}
              Live totals are on the{" "}
              <Link className="link" href="/stats">
                stats page
              </Link>
              .
            </>
          )}
        </>,
      ],
    },
    {
      title: "Who can play",
      body: [
        <>You must be 18 or older. Only stake what you can afford to lose.</>,
      ],
    },
    {
      title: "The test site stays open",
      body: [
        <>
          {testnet} keeps running with test dollars, for practice and for trying
          new features first. Nothing there is real money.
        </>,
      ],
    },
  ];

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-24 sm:px-10">
      <Seo title={IS_MAINNET ? "New here" : "Real money"} />
      <header className="flex items-center justify-between gap-4 py-4 sm:py-6">
        <Link href="/" aria-label="Away Chess home">
          <Wordmark compact />
        </Link>
        <AccountBar />
      </header>
      <main className="mt-8 max-w-2xl">
        <h1 className="heading">
          {IS_MAINNET
            ? "Real money, fresh accounts"
            : `Real money at ${mainnet}`}
        </h1>
        <p className="lead mb-8 mt-2">
          {IS_MAINNET
            ? `Coming from ${testnet}? Same game, real stakes. Here is what's different.`
            : `The same game with real ${USDC} stakes, at ${mainnet}. Here is what changes from this test site.`}
        </p>
        {sections.map((s) => (
          <section key={s.title} className="mb-6">
            <h2 className="panel-title">{s.title}</h2>
            {s.body.map((p, i) => (
              <p key={i} className="mt-2">
                {p}
              </p>
            ))}
          </section>
        ))}
        <p className="mt-10">
          {IS_MAINNET ? (
            <Link className="act" href="/">
              Make an account
            </Link>
          ) : (
            <a className="act" href={MAINNET_URL}>
              Go to {mainnet}
            </a>
          )}
        </p>
      </main>
      <ToastContainer position="bottom-right" theme="dark" />
    </div>
  );
}
