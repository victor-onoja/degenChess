import { Contact, DocPage, type DocSection } from "../components/DocPage";

const UPDATED = "17 December 2026";

const sections: DocSection[] = [
  {
    title: "The short version",
    body: [
      "No ads, no tracking cookies, no analytics, and we never sell anything about you. Most of what you do here is recorded on a public blockchain, where anyone can read it and nobody can delete it. Read the next section before you play.",
    ],
  },
  {
    title: "Public on the blockchain, for good",
    body: [
      "Your account address and username, every game you play (each move, stake, clock and result), what you were paid, your limits and breaks, and any fair-play pause or penalty are written on Monad. So is your chess.com rating, if you link your account. Anyone can read these, and they cannot be removed by you, by us or by anyone else. Choosing a new username doesn't erase the old one from the record.",
    ],
  },
  {
    title: "What we keep",
    body: [
      "Notifications: if you turn them on, we store your account address, the push address your browser gives us, and which notifications you chose. They are deleted when you turn notifications off, or when your browser's push service tells us the address is no longer in use.",
      "Feedback: what you write in the feedback form is posted to our team's Discord channel with your username, the page you were on and your device type.",
      "Fair play: our fair-play services, which run on our own server, analyse finished games (moves, move times and ratings). Flags and review decisions are posted to the team's private Discord channel.",
      "During your own moves in a game, the app notes whether you left the game page (switched tab or app, or clicked into another window) and for how long. Nothing else about what you do is seen. It's kept with the game for 90 days and only our fair-play service reads it. If you report a game, we keep the report (the game, your reason and note) for the review. The player you report isn't told.",
      "Finished games are also announced in our Discord: who played, the stake, the result and what each side was paid. The same facts are already public on the blockchain.",
      "Our hosting provider sees your IP address with every request and keeps short-lived logs. We use the country your IP address is from to decide whether staking is available, and we don't store it.",
    ],
  },
  {
    title: "What stays on your device",
    body: [
      "Your passkey lives in your device's password manager. Your keys are worked out from it when you need them and never leave your device.",
      "The site keeps a few settings in your browser's storage: your account address (so the site knows you have an account), the board view, sound and music choices, and the invite code you arrived with. Clearing this site's data in your browser removes them.",
    ],
  },
  {
    title: "Other services involved",
    body: [
      "Vercel hosts the website. Your browser reads from and writes to Monad through its public network endpoints, which see your IP address. Upstash stores notification sign-ups, the page-focus records and reports. Apple, Google, Mozilla or Microsoft deliver notifications, depending on your browser. Discord carries feedback and game announcements.",
      "Chess.com is contacted only if you link your account: we read your public profile and ratings. Lichess receives your game's moves only if you tap Analyse after a game.",
    ],
  },
  {
    title: "Your choices",
    body: [
      "Turn notifications off in your wallet at any time: that deletes your sign-up. To have your feedback or fair-play notes deleted, or to ask what we hold about your account, contact us below. We cannot change or delete anything recorded on the blockchain.",
    ],
  },
  {
    title: "Under 18s",
    body: ["Away Chess is for adults only. If you are under 18, please don't use it."],
  },
  {
    title: "Changes",
    body: ["If we change what we keep or who we share it with, we will update this page and its date, and announce it in our Discord."],
  },
  { title: "Contact", body: [<Contact key="c" />] },
];

export default function PrivacyPage() {
  return <DocPage title="Privacy" updated={UPDATED} lead="What we know about you, where it goes, and what you can do about it." sections={sections} />;
}
