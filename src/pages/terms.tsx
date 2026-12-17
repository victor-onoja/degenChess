import Link from "next/link";
import { CONTRACT_ADDRESS, EXPLORER_URL, TOKEN_SYMBOL } from "../config";
import { Contact, DocPage, type DocSection } from "../components/DocPage";
import { useFeeBps } from "../lib/contract";
import { useTournamentFee } from "../lib/tournaments";

const UPDATED = "17 December 2026";
const percent = (bps: number | undefined, fallback: string) => (bps === undefined ? fallback : `${bps / 100}%`);

export default function TermsPage() {
  const gameFee = percent(useFeeBps(), "a small share");
  const cupCut = percent(useTournamentFee(), "a share");

  const sections: DocSection[] = [
    {
      title: "Who can play",
      body: [
        "You must be 18 or older. One account per person.",
        "Only stake what you can afford to lose. It is up to you to make sure that playing chess for money is allowed where you are.",
      ],
    },
    {
      title: "Your account is your passkey",
      body: [
        "Your account is made from a passkey on your device. Your keys are worked out on your device each time and never reach us, so we cannot see them, use them, or move your money for you.",
        "That also means we cannot recover an account if the passkey is lost. Keep it in a password manager that backs it up, such as iCloud Keychain, Google Password Manager or 1Password.",
      ],
    },
    {
      title: "How the money moves",
      body: [
        <>
          Stakes are held by the game{" "}
          <a className="link" href={`${EXPLORER_URL}/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer">
            contract
          </a>{" "}
          on Monad, not by us. Each capture moves its piece&apos;s share of the stake as the game is played, and the
          contract pays out when the game ends.
        </>,
        <>
          When a game is won, the contract keeps a fee of {gameFee} of the pot. Draws are free. The fee a game charges is
          fixed when it is created.
        </>,
        `Payments on Monad are final. Nobody can reverse them, including us. Moves are Monad transactions, and their network fees are paid in MON from your account. Stakes are in ${TOKEN_SYMBOL}.`,
      ],
    },
    {
      title: "How a game is decided",
      body: [
        "The contract applies the rules: checkmate, resignation, an agreed draw, and running out of time. Your clock runs on the blockchain, so it keeps running if your connection drops or you close the page. Running out of time against an opponent who has too little left to checkmate with is a draw.",
        "Our referee service replays every game as it is played. It settles checkmates and draws, and a player who plays an illegal move loses the game.",
      ],
    },
    {
      title: "Tournaments",
      body: [
        `In a tournament with an entry fee, the fees form a pot held by the tournament contract. When it ends the pot is paid out by points, after a cut of ${cupCut} for the house. Prizes wait the same fair-play hold as game winnings.`,
        "Before a tournament starts you can leave it and get your entry fee back, and if the host calls it off every entry fee goes back.",
      ],
    },
    {
      title: "Fair play",
      body: [
        <>
          No engines, no help from another person, no playing your own accounts against each other, and no losing on purpose
          to move money. How we check, and what happens if a game is flagged, is on the{" "}
          <Link className="link" href="/fair-play">
            fair play
          </Link>{" "}
          page. In short: an account can be paused for review for at most 14 days, and if we find cheating, the
          cheater&apos;s unwithdrawn winnings from that game go to their opponent.
        </>,
      ],
    },
    {
      title: "Limits, holds and withdrawals",
      body: [
        "New accounts start with small stakes, and their winnings wait a short time after each game before they can be withdrawn. Both ease as you play fair games.",
        "You can set your own stake limit and take a break from staking at any time in your wallet. A break can be made longer but not ended early.",
        "You can always withdraw what is yours, except winnings still in their hold, and while your account is paused for a review.",
      ],
    },
    {
      title: "No guarantees",
      body: [
        "Away Chess is software running on a public blockchain. Software, smart contracts, networks and devices can fail. We work to prevent that, and the contract code is public, but we cannot promise the site will always be available or free of errors.",
        "As far as the law allows, we are not responsible for losses caused by a lost passkey or device, by your connection, by outages of Monad or other services we rely on, or by a game you lost.",
      ],
    },
    {
      title: "Changes",
      body: [
        "We may update these terms. The date at the top shows when they last changed, and we announce significant changes in our Discord. The rules of a game that has started never change.",
      ],
    },
    { title: "Contact", body: [<Contact key="c" />] },
  ];

  return <DocPage title="Terms" updated={UPDATED} lead="The rules for playing on Away Chess, in plain words." sections={sections} />;
}
