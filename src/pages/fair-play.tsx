import Link from "next/link";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { AccountBar } from "../components/AccountBar";
import { Seo } from "../components/Seo";
import { Wordmark } from "../components/Wordmark";

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "Play your own game",
    body: [
      "No engines, no help from another person, and one account per person. Playing your own accounts against each other, or losing on purpose to move money to someone, is cheating too.",
    ],
  },
  {
    title: "What we check",
    body: [
      "After every finished game we compare both players' moves with a chess engine: how often they match its first choice, and how much they give away move by move. We also look at who plays whom: an account that keeps losing to the same opponent, or losing games in a handful of moves, gets a second look.",
      "During your own moves, the app also notes whether you leave the game page (another tab, app or window) and for how long. Checking your phone now and then is fine. What we look for is leaving on exactly the hardest moves, game after game.",
      "After a game, either player can report it. A person reads every report, and the other player isn't told.",
      "These checks only raise a flag. A person reviews every flagged game before anything is decided.",
    ],
  },
  {
    title: "New accounts start small",
    body: [
      "Every account has a level. A new account can stake small amounts, and its winnings wait a short time after each game before they can be withdrawn. That's the window in which a flagged game gets reviewed. As you play fair games against different opponents, your level rises: bigger stakes and a shorter wait. Linking a chess.com account helps too.",
      "The level, the limits and the wait are kept by the game contract on Monad, so anyone can check them.",
    ],
  },
  {
    title: "If your game is flagged",
    body: [
      "Your account may be paused while we review: no new stakes and no withdrawals. A pause lasts at most 14 days and cannot be renewed for 7 days after it ends. The contract enforces this, so no account can be held indefinitely. If nobody acts, the pause simply runs out.",
      "If we find you played fair, the pause is lifted. If we find you cheated, you lose that game: your unwithdrawn winnings from it go to your opponent and both records are corrected. We cannot send your money anywhere else, including to ourselves.",
    ],
  },
  {
    title: "Appeals",
    body: ["Think we got it wrong? Use the feedback link with your username and the game number, and someone who did not make the first decision will look again."],
  },
  {
    title: "Your own limits",
    body: [
      "In your wallet you can set the most you want to stake per game. Lowering it works straight away; raising it takes 24 hours. You can also pause staking for a day, a week, a month or six months. A pause can be extended but not ended early. You can always withdraw what is yours.",
    ],
  },
];

export default function FairPlayPage() {
  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-24 sm:px-10">
      <Seo title="Fair play" />
      <header className="page-head flex items-center justify-between gap-4">
        <Link href="/" aria-label="Away Chess home">
          <Wordmark compact />
        </Link>
        <AccountBar />
      </header>
      <main className="mt-8 max-w-2xl">
        <h1 className="heading">Fair play</h1>
        <p className="lead mb-8 mt-2">Money on the board only works if everyone is playing their own game. Here is how we keep it that way.</p>
        {SECTIONS.map((s) => (
          <section key={s.title} className="mb-6">
            <h2 className="panel-title">{s.title}</h2>
            {s.body.map((p, i) => (
              <p key={i} className="mt-2">
                {p}
              </p>
            ))}
          </section>
        ))}
      </main>
      <ToastContainer position="bottom-right" theme="dark" />
    </div>
  );
}
