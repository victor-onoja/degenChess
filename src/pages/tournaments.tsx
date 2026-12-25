import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import { useReadContract } from "wagmi";
import { parseEventLogs, parseUnits, type TransactionReceipt } from "viem";
import { ToastContainer, toast } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { AccountBar } from "../components/AccountBar";
import { Icon } from "../components/Icon";
import { Info } from "../components/Info";
import { NextUp } from "../components/NextUp";
import { NotifyMe } from "../components/Notifications";
import { Seo } from "../components/Seo";
import { UsernameGate } from "../components/SignUp";
import { Welcome } from "../components/Welcome";
import { Wordmark } from "../components/Wordmark";
import { TOKEN_DECIMALS, TOKEN_SYMBOL, TOURNAMENTS_ADDRESS } from "../config";
import { degenChessAbi, tournamentsAbi } from "../contracts/abi";
import { useDegenAccount } from "../lib/account";
import { describeClock, TIME_CONTROLS, useNow } from "../lib/clock";
import { chessContract, formatWait, Result, Status } from "../lib/contract";
import { formatBps, formatToken, sameAddress } from "../lib/format";
import { useNames } from "../lib/names";
import { shareLink } from "../lib/share";
import { withApproval } from "../lib/stake";
import { fromInput, startLabel, toInput, useSetStart, useStartTimes } from "../lib/starts";
import { countdown, MAX_AHEAD_SECONDS } from "../lib/startTime";
import { REGION_MESSAGE, useStakingAllowed } from "../lib/region";
import { NO_STAKE, noStake, tournamentsContract, useFixtures, usePrize, useTournament, useTournamentFee, useTournamentList, type Fixture, type ListedTournament, type Tournament } from "../lib/tournaments";

// Tournaments: a league where everyone plays everyone once, each game an ordinary staked game.
// Create one, share the link, start it when the players are in, and the table fills itself in.

const STAKES = ["0", "1", "5", "10"]; // stake per game; 0 = none (the smallest stake a game can have, see NO_STAKE)
const FEES = ["0", "1", "5", "10"]; // entry fee into the prize pot; 0 = no pot
const SPLITS = ["Winner takes all", "Top three: 50 / 30 / 20"];
const LENGTHS = [
  { label: "1 day", seconds: 86_400 },
  { label: "3 days", seconds: 259_200 },
  { label: "7 days", seconds: 604_800 },
];
const points = (p: number) => (p % 2 === 0 ? String(p / 2) : `${Math.floor(p / 2) || ""}½`);

const idOf = (receipt: TransactionReceipt) => parseEventLogs({ abi: tournamentsAbi, logs: receipt.logs, eventName: "Created" })[0]?.args.id ?? null;
/** Why a typed start time can't be used, if it can't. Empty is fine: the host starts it when they like. */
function startProblem(value: string) {
  const at = fromInput(value);
  if (at === null) return value ? "Pick a date and a time." : null;
  const ahead = at - Date.now() / 1000;
  return ahead <= 0 ? "That time has passed." : ahead > MAX_AHEAD_SECONDS ? "Pick a time in the next 90 days." : null;
}

function Create({ onCreated }: { onCreated: (id: bigint) => void }) {
  const { address, returning, busy, sendMoney } = useDegenAccount();
  const [name, setName] = useState("");
  const [stake, setStake] = useState("1");
  const [control, setControl] = useState<(typeof TIME_CONTROLS)[number]>(TIME_CONTROLS[2]); // 10 + 5
  const [fee, setFee] = useState("0");
  const [split, setSplit] = useState(0);
  const [length, setLength] = useState(LENGTHS[1]);
  const [starts, setStarts] = useState("");
  const setStart = useSetStart();
  const houseCut = useTournamentFee();
  const pot = fee !== "0";
  const nothing = stake === "0" && !pot; // a tournament has to be played for something: a stake, a pot, or both
  const ready = (address !== null || returning) && name.trim().length >= 3 && !startProblem(starts) && !nothing;

  async function create() {
    const entry = parseUnits(fee, TOKEN_DECIMALS);
    const call = {
      ...tournamentsContract,
      functionName: "create" as const,
      args: [name.trim(), stake === "0" ? NO_STAKE : parseUnits(stake, TOKEN_DECIMALS), control.base, control.increment, entry, pot ? split : 0, pot ? length.seconds : 0] as const,
    };
    const receipt = await sendMoney(pot ? `Create "${name.trim()}" and pay ${fee} ${TOKEN_SYMBOL}` : `Create "${name.trim()}"`, async (id) =>
      withApproval(id.address, entry, call, TOURNAMENTS_ADDRESS),
      // The start time, signed under the same passkey prompt. If it can't be saved the tournament still exists.
      async (done, sign) => {
        const startsAt = fromInput(starts);
        if (startsAt !== null) await setStart(idOf(done)!, startsAt, sign);
      }
    );
    const id = receipt && idOf(receipt);
    if (id !== null) onCreated(id);
  }

  return (
    <div className="max-w-sm">
      <h2 className="panel-title">
        Start a tournament{" "}
        <Info about="tournaments">
          Everyone plays everyone once, each game staked as usual. A win is 1 point, a draw ½.{" "}
          {houseCut ? `The pot goes to the players after Away Chess's ${formatBps(houseCut)}; the host can't take any of it.` : "The whole pot goes to the players."} It is
          refunded in full if you cancel before starting. Without a pot, creating and joining are free.
        </Info>
      </h2>
      <p className="field-label">Name</p>
      <input
        value={name}
        onChange={(e) => setName(e.target.value.slice(0, 40))}
        placeholder="Friday night blitz"
        aria-label="Tournament name"
        className="mb-4 min-h-[44px] w-full px-3"
      />
      <p id="t-stake" className="field-label">
        Stake per game
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="t-stake">
        {STAKES.map((s) => (
          <button key={s} className="rank__square" aria-pressed={stake === s} onClick={() => setStake(s)}>
            {s === "0" ? "None" : `$${s}`}
          </button>
        ))}
      </div>
      <p id="t-clock" className="field-label">
        Clock
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="t-clock">
        {TIME_CONTROLS.map((c) => (
          <button key={c.label} className="rank__square" aria-pressed={control.label === c.label} onClick={() => setControl(c)}>
            {c.label}
          </button>
        ))}
      </div>

      <label htmlFor="t-starts" className="field-label block">
        Starts{" "}
        <Info about="the start time">
          Optional, in your time. Once two players are in, everyone who joined is reminded 30, 5 and 1 minute before. You still
          press Start yourself.
        </Info>
      </label>
      <StartInput id="t-starts" value={starts} onChange={setStarts} />
      {startProblem(starts) ? (
        <p className="mb-4 mt-1 text-xs" style={{ color: "var(--alert)" }}>
          {startProblem(starts)}
        </p>
      ) : (
        <div className="mb-4" />
      )}

      <p id="t-fee" className="field-label">
        Prize pot{" "}
        <Info about="the prize pot">
          What each player pays to enter. The pot is shared out at the end{houseCut ? `, after Away Chess's ${formatBps(houseCut)}` : ""}.
        </Info>
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="t-fee">
        {FEES.map((f) => (
          <button key={f} className="rank__square" aria-pressed={fee === f} onClick={() => setFee(f)}>
            {f === "0" ? "None" : `$${f}`}
          </button>
        ))}
      </div>
      {pot && (
        <>
          <p id="t-split" className="field-label">
            Prizes
          </p>
          <div className="mb-4 grid gap-1.5" role="group" aria-labelledby="t-split">
            {SPLITS.map((label, i) => (
              <button key={label} className="rank__square !min-h-[44px]" aria-pressed={split === i} onClick={() => setSplit(i)}>
                {label}
              </button>
            ))}
          </div>
          <p id="t-length" className="field-label">
            Runs for <Info about="how long it runs">After this, the pot pays out on the results so far.</Info>
          </p>
          <div className="rank mb-4" role="group" aria-labelledby="t-length">
            {LENGTHS.map((l) => (
              <button key={l.label} className="rank__square" aria-pressed={length.label === l.label} onClick={() => setLength(l)}>
                {l.label}
              </button>
            ))}
          </div>
        </>
      )}

      {nothing && (
        <p className="mb-3 text-sm" style={{ color: "var(--alert)" }}>
          Pick a stake per game or a prize pot.
        </p>
      )}
      <button className="act w-full" disabled={!ready || busy !== null} onClick={create}>
        {busy ?? (address === null && !returning ? "Sign in to create" : pot ? `Create and pay ${fee} ${TOKEN_SYMBOL}` : "Create tournament")}
      </button>
    </div>
  );
}

function StartInput({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  return (
    <input
      id={id}
      type="datetime-local"
      value={value}
      min={toInput(new Date())}
      onChange={(e) => onChange(e.target.value)}
      className="min-h-[44px] w-full appearance-none px-3"
      suppressHydrationWarning
    />
  );
}

/** When it starts, the reminder for those in it, and the host's way to set or move the time. */
function StartTime({ t, iAmIn, isHost }: { t: Tournament; iAmIn: boolean; isHost: boolean }) {
  const { busy, signNote } = useDegenAccount();
  const now = useNow();
  const startsAt = useStartTimes()(t.id);
  const setStart = useSetStart();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const problem = draft === null ? null : startProblem(draft);

  async function save() {
    const at = fromInput(draft ?? "");
    if (at === null || problem) return;
    setSaving(true);
    try {
      await setStart(t.id, at, async (message) => (await signNote(() => message)).signature);
      setDraft(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-4 flex max-w-sm flex-col items-start gap-2">
      {startsAt !== undefined && (
        <p>
          <span className="font-bold">Starts {startLabel(startsAt)}</span>{" "}
          <span className="soft">{startsAt > now ? `· in ${countdown(startsAt - now)}` : "· waiting for the host"}</span>
        </p>
      )}
      {isHost && draft === null && (
        <button className="link min-h-[44px] text-sm" onClick={() => setDraft(startsAt ? toInput(new Date(startsAt * 1000)) : "")}>
          {startsAt === undefined ? "Set a start time" : "Change the start time"}
        </button>
      )}
      {draft !== null && (
        <form
          className="w-full"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor="t-move" className="field-label block">
            Starts
          </label>
          <StartInput id="t-move" value={draft} onChange={setDraft} />
          {problem && (
            <p className="mt-1 text-xs" style={{ color: "var(--alert)" }}>
              {problem}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <button type="submit" className="act act--sm act--bone min-h-[44px]" disabled={saving || busy !== null || !draft || !!problem}>
              {saving ? "Saving..." : "Save with passkey"}
            </button>
            <button type="button" className="ghost" onClick={() => setDraft(null)}>
              Never mind
            </button>
          </div>
        </form>
      )}
      {iAmIn && draft === null && (!isHost || startsAt !== undefined) && (
        <NotifyMe
          topic="cups"
          ask={startsAt === undefined ? "Notify me when it starts" : "Remind me before it starts"}
          on={isHost ? "We'll remind you 30, 5 and 1 minute before it starts." : startsAt === undefined ? "We'll tell you when it starts." : "We'll remind you 30, 5 and 1 minute before it starts, and tell you when it does."}
        />
      )}
    </div>
  );
}

const TABS = [
  { id: "open", name: "Open", empty: "None open right now." },
  { id: "running", name: "Running", empty: "No tournament is being played right now." },
  { id: "finished", name: "Finished", empty: "No tournament has finished yet." },
] as const;
const day = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function List({ onOpen }: { onOpen: (id: bigint) => void }) {
  const startOf = useStartTimes();
  const { list, loading } = useTournamentList();
  const { label } = useNames(list.flatMap((x) => [x.t.host, ...x.winners]));
  const [picked, setPicked] = useState<(typeof TABS)[number]["id"] | null>(null);
  if (loading) return <p className="soft">Looking for tournaments...</p>;
  if (list.length === 0) return <p className="soft">No tournaments yet. Start the first one.</p>;
  // Until a tab is chosen, show the first that has anything in it.
  const tab = picked ?? TABS.find((t) => list.some((x) => x.state === t.id))?.id ?? "open";
  const shown = list.filter((x) => x.state === tab);
  const money = (v: bigint) => `${formatToken(v)} ${TOKEN_SYMBOL}`;

  // The second line of a row: what a visitor needs to know about a tournament in that state.
  const facts = (x: ListedTournament) => {
    const players = `${x.t.players.length} ${x.t.players.length === 1 ? "player" : "players"}`;
    if (x.state === "open")
      return (
        <>
          {players} · {noStake(x.t.stake) ? "no stake" : <><span className="amount">{money(x.t.stake)}</span> a game</>} · {describeClock(x.t.clockBase, x.t.clockIncrement).toLowerCase()} ·{" "}
          {x.entryFee > 0n ? (
            <>
              <span className="amount">{money(x.entryFee)}</span> to enter, pot <span className="amount">{money(x.pot)}</span> so far
            </>
          ) : (
            "free to enter"
          )}{" "}
          · hosted by {label(x.t.host)}
          {startOf(x.t.id) !== undefined && ` · starts ${startLabel(startOf(x.t.id)!)}`}
        </>
      );
    if (x.state === "running")
      return (
        <>
          {x.done} of {x.total} games played · {players}
          {x.entryFee > 0n && (
            <>
              {" "}
              · pot <span className="amount">{money(x.pot)}</span> · {x.payable ? "ready to pay out" : `pays out by ${day(x.deadline)}`}
            </>
          )}
        </>
      );
    if (x.cancelled) return <>Cancelled before it started{x.entryFee > 0n ? ", entry fees refunded" : ""}</>;
    const who = x.winners.map(label);
    const names = who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}` : who[0];
    return (
      <>
        {who.length === 0 ? "No games were played" : who.length > 1 ? `${names} shared first place` : `${names} won`}
        {x.firstPrize > 0n && (
          <>
            {" "}
            <span className="amount">+{money(x.firstPrize)}</span>
            {who.length > 1 ? " each" : ""}
          </>
        )}{" "}
        · {players} · {x.done} of {x.total} games played
      </>
    );
  };

  return (
    <div>
      <div className="mb-3 grid grid-flow-col auto-cols-fr gap-1.5 sm:flex sm:flex-wrap sm:gap-2">
        {TABS.map((t) => (
          <button key={t.id} className="ghost justify-center !px-2 text-sm sm:!px-4 sm:text-base" aria-pressed={tab === t.id} onClick={() => setPicked(t.id)}>
            {t.name} <span className={tab === t.id ? "" : "soft"}>{list.filter((x) => x.state === t.id).length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="soft py-3">{TABS.find((t) => t.id === tab)!.empty}</p>
      ) : (
        <ul className="facts">
          {shown.map((x) => (
            <li key={x.t.id.toString()}>
              <button className="flex w-full items-baseline justify-between gap-3 py-3 text-left" onClick={() => onOpen(x.t.id)}>
                <span className="min-w-0">
                  <span className="block truncate font-bold">{x.t.name}</span>
                  <span className="soft block text-sm">{facts(x)}</span>
                </span>
                <span className="link shrink-0 text-sm">{x.state === "open" ? "Join" : x.state === "running" ? "Standings" : "Results"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Prizes are credited when a tournament is paid out and claimed after the winner's payout hold
 * (the same fair-play check as game winnings). Claiming takes every prize waiting, from any tournament.
 */
function ClaimPrizes() {
  const { address, busy, sendMoney } = useDegenAccount();
  const enabled = { enabled: !!address, refetchInterval: 15_000 };
  const { data: amount } = useReadContract({ ...tournamentsContract, functionName: "claimable", args: address ? [address] : undefined, query: enabled });
  const { data: at } = useReadContract({ ...tournamentsContract, functionName: "claimableAt", args: address ? [address] : undefined, query: enabled });
  const now = useNow();
  if (!address || !amount) return null;
  const wait = Number(at ?? 0n) - now;
  return (
    <span className="inline-flex items-center gap-2">
      <button className="act" disabled={busy !== null || wait > 0} onClick={() => sendMoney("Claim prizes", () => [{ ...tournamentsContract, functionName: "claimPrizes" }])}>
        {wait > 0 ? `${formatToken(amount)} ${TOKEN_SYMBOL} in prizes unlocks in ${formatWait(wait)}` : `Claim ${formatToken(amount)} ${TOKEN_SYMBOL} in prizes`}
      </button>
      {wait > 0 && <Info about="the wait">Prizes wait the same short fair-play check as game winnings.</Info>}
    </span>
  );
}

function Detail({ t, onOpenGame }: { t: Tournament; onOpenGame: (id: bigint) => void }) {
  const { address, busy, sendMoney, gameKeyTopUp } = useDegenAccount();
  const { fixtures, standings } = useFixtures(t);
  const prize = usePrize(t);
  const fee = prize?.entryFee ?? 0n;
  const cut = useTournamentFee(t.id);
  const stakingAllowed = useStakingAllowed();
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const { label, nameOf } = useNames([...t.players, address]);
  const me = address ?? undefined;
  const iAmIn = t.players.some((p) => sameAddress(p, me));
  const isHost = sameAddress(t.host, me);
  const total = (t.players.length * (t.players.length - 1)) / 2;
  const done = fixtures.filter((f) => f.game?.status === Status.Finished).length;
  const ref = (address && nameOf(address)) || address || undefined;
  const finishedIds = fixtures.flatMap((f) => (f.game?.status === Status.Finished ? [f.game.id] : []));
  const canPayOut = !!prize && fee > 0n && t.started && !prize.settled && (done === total || BigInt(now) >= prize.deadline);
  // Over: the pot is paid, or (with no pot) every game is played. First place is whoever was paid most, or tops the table.
  const over = !!prize && t.started && !prize.cancelled && (fee > 0n ? prize.settled : total > 0 && done === total);
  const topPrize = prize ? [...prize.prizes.values()].reduce((max, x) => (x > max ? x : max), 0n) : 0n;
  const champions = (
    fee > 0n ? t.players.filter((p) => topPrize > 0n && prize?.prizes.get(p.toLowerCase()) === topPrize) : standings.filter((s) => s.points === standings[0]?.points).map((s) => s.address)
  ).map(label);
  const ends = prize && prize.deadline > 0n ? new Date(Number(prize.deadline) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";

  async function play() {
    if (stakingAllowed === false) return void toast.info(REGION_MESSAGE);
    if (stakingAllowed === null) return;
    // A coin flip picks the colours, so nobody can claim White in every game.
    const receipt = await sendMoney(noStake(t.stake) ? "Open a tournament game" : `Stake ${formatToken(t.stake)} ${TOKEN_SYMBOL} & open a tournament game`, async (id) =>
      withApproval(id.address, t.stake, {
        ...chessContract,
        functionName: "createGameAs",
        args: [t.stake, id.gameKey, t.clockBase, t.clockIncrement, 2],
        value: await gameKeyTopUp(id.gameKey),
      })
    );
    const created = receipt && parseEventLogs({ abi: degenChessAbi, logs: receipt.logs, eventName: "GameCreated" })[0];
    if (created) onOpenGame(created.args.gameId);
  }

  const fixtureAction = (f: Fixture) => {
    const mine = sameAddress(f.a, me) || sameAddress(f.b, me);
    if (f.game?.status === Status.Finished) {
      const text = f.game.result === Result.Draw ? "Draw" : `${label(f.game.result === Result.WhiteWins ? f.game.white : f.game.black)} won`;
      return (
        <button className="link text-sm" onClick={() => onOpenGame(f.game!.id)}>
          {text}
        </button>
      );
    }
    if (f.game)
      return (
        <button className="act act--sm act--bone" onClick={() => onOpenGame(f.game!.id)}>
          {mine ? "Resume" : "Watch"}
        </button>
      );
    if (f.open)
      return (
        <button className={`act act--sm ${mine && !sameAddress(f.open.white, me) ? "" : "act--bone"}`} onClick={() => onOpenGame(f.open!.id)}>
          {sameAddress(f.open.white, me) ? "Waiting" : mine ? "Join" : "Open"}
        </button>
      );
    if (mine && t.started)
      return (
        <button className="act act--sm" disabled={busy !== null} onClick={play}>
          Play
        </button>
      );
    return <span className="soft text-sm">To play</span>;
  };

  return (
    <div>
      <h1 className="heading">{t.name}</h1>
      <p className="lead mt-2">
        {t.players.length} {t.players.length === 1 ? "player" : "players"} ·{" "}
        {noStake(t.stake) ? (
          "no stake"
        ) : (
          <>
            <span className="amount">
              {formatToken(t.stake)} {TOKEN_SYMBOL}
            </span>{" "}
            a game
          </>
        )}{" "}
        · {describeClock(t.clockBase, t.clockIncrement).toLowerCase()} · hosted by {label(t.host)}
      </p>
      {prize && fee > 0n && (
        <p className="mt-2">
          Prize pot{" "}
          <span className="amount">
            {formatToken(prize.settled ? fee * BigInt(t.players.length) : prize.pot)} {TOKEN_SYMBOL}
          </span>{" "}
          <span className="soft">
            · {formatToken(fee)} {TOKEN_SYMBOL} to enter{prize.settled ? " · paid out" : ""}
          </span>{" "}
          <Info about="the prizes">
            {SPLITS[prize.mode]}.{cut ? ` Away Chess keeps ${formatBps(cut)} of the pot.` : ""}{" "}
            {prize.settled
              ? "Winners claim their prizes here."
              : `It pays out when every game is played, or on the results so far ${t.started && ends ? `after ${ends}` : "when its time runs out"}.`}
          </Info>
        </p>
      )}
      {prize?.cancelled && <p className="mt-2 font-bold">This tournament was cancelled and every entry fee was refunded.</p>}
      {over && champions.length > 0 && (
        <p className="mt-2 font-bold">
          Finished. {champions.length > 1 ? `${champions.slice(0, -1).join(", ")} and ${champions[champions.length - 1]} shared first place.` : `${champions[0]} won.`}
        </p>
      )}

      {!t.started && prize?.cancelled === false && <StartTime t={t} iAmIn={iAmIn} isHost={isHost} />}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {!t.started && !iAmIn && !prize?.cancelled && (
          <button
            className="act"
            disabled={!address || busy !== null || t.players.length >= 16 || (fee > 0n && !stakingAllowed)}
            onClick={() =>
              sendMoney(fee > 0n ? `Join "${t.name}" for ${formatToken(fee)} ${TOKEN_SYMBOL}` : `Join "${t.name}"`, async (id) => {
                const call = { ...tournamentsContract, functionName: "join" as const, args: [t.id] as const };
                return withApproval(id.address, fee, call, TOURNAMENTS_ADDRESS);
              })
            }
          >
            {!address ? "Sign in to join" : fee > 0n ? `Join for ${formatToken(fee)} ${TOKEN_SYMBOL}` : "Join the tournament"}
          </button>
        )}
        {!t.started && !iAmIn && fee > 0n && stakingAllowed === false && <p className="soft text-sm">{REGION_MESSAGE}</p>}
        {canPayOut && (
          <button
            className="act"
            disabled={!address || busy !== null}
            onClick={() => sendMoney("Pay out the prizes", () => [{ ...tournamentsContract, functionName: "settle", args: [t.id, finishedIds] }])}
          >
            Pay out the prizes
          </button>
        )}
        <ClaimPrizes />
        {!t.started && isHost && !prize?.cancelled && (
          <button
            className="act"
            disabled={busy !== null || t.players.length < 2}
            onClick={() => sendMoney(`Start "${t.name}"`, () => [{ ...tournamentsContract, functionName: "start", args: [t.id] }])}
          >
            {t.players.length < 2 ? "Waiting for players" : "Start: close entries"}
          </button>
        )}
        <button
          className="ghost"
          onClick={() => void shareLink(`/tournaments?t=${t.id}`, t.started ? `Follow "${t.name}" on Away Chess.` : `Join "${t.name}" on Away Chess: ${noStake(t.stake) ? "no stake" : `${formatToken(t.stake)} ${TOKEN_SYMBOL} a game`}, everyone plays everyone.`, ref)}
        >
          <Icon name="share" size={18} /> {t.started ? "Share" : "Invite players"}
        </button>
        {!t.started && !prize?.cancelled && iAmIn && !isHost && (
          <button className="ghost" disabled={busy !== null} onClick={() => sendMoney(`Leave "${t.name}"`, () => [{ ...tournamentsContract, functionName: "leave", args: [t.id] }])}>
            {fee > 0n ? "Leave and refund" : "Leave"}
          </button>
        )}
        {!t.started && !prize?.cancelled && isHost && (
          <button className="ghost" disabled={busy !== null} onClick={() => sendMoney(`Cancel "${t.name}"`, () => [{ ...tournamentsContract, functionName: "cancel", args: [t.id] }])}>
            {fee > 0n ? "Cancel and refund all" : "Cancel"}
          </button>
        )}
        <span className="soft text-sm">
          {prize?.cancelled ? "" : t.started ? `${done} of ${total} games played` : iAmIn ? "You're in." : ""}
        </span>
      </div>

      <h2 className="field-label mt-10">{t.started ? "Standings" : "Players"}</h2>
      <table className="ladder">
        <thead>
          <tr>
            <th scope="col" className="w-8">
              #
            </th>
            <th scope="col">Player</th>
            {t.started && (
              <>
                <th scope="col" className="text-right" title="Won, drawn, lost">
                  W D L
                </th>
                <th scope="col" className="text-right">
                  Points
                </th>
                {prize?.settled && (
                  <th scope="col" className="text-right">
                    Prize
                  </th>
                )}
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {(t.started ? standings.map((s) => s.address) : t.players).map((p, i) => {
            const s = standings.find((x) => sameAddress(x.address, p));
            return (
              <tr key={p} aria-current={sameAddress(p, me) ? "true" : undefined}>
                <td className="soft">{i + 1}</td>
                <td className="max-w-0 truncate font-bold">
                  {label(p)}
                  {sameAddress(p, me) && <span className="soft font-normal"> (you)</span>}
                </td>
                {t.started && s && (
                  <>
                    <td className="whitespace-nowrap text-right">
                      {s.wins} {s.draws} {s.losses}
                    </td>
                    <td className="text-right font-bold">{points(s.points)}</td>
                    {prize?.settled && (
                      <td className="amount text-right">{(prize.prizes.get(p.toLowerCase()) ?? 0n) > 0n ? `+${formatToken(prize.prizes.get(p.toLowerCase()))}` : ""}</td>
                    )}
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>

      {t.started && (
        <>
          <h2 className="field-label mt-10">
            Games{" "}
            <Info about="the games">
              Press Play to open your next game; your opponent joins it from here. A win is 1 point, a draw ½. The first game each
              pair plays is the one that counts.
            </Info>
          </h2>
          <ul className="facts">
            {fixtures.map((f) => (
              <li key={`${f.a}-${f.b}`} className="flex items-center justify-between gap-3 py-3">
                <span className="min-w-0 truncate">
                  <span className="font-bold">{label(f.a)}</span> <span className="soft">v</span> <span className="font-bold">{label(f.b)}</span>
                </span>
                {fixtureAction(f)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default function Tournaments() {
  const router = useRouter();
  const param = Array.isArray(router.query.t) ? router.query.t[0] : router.query.t;
  const id = param !== undefined && /^\d+$/.test(param) ? BigInt(param) : null;
  const { tournament, loading } = useTournament(id);
  const open = (t: bigint | null) => router.push(t === null ? "/tournaments" : { pathname: "/tournaments", query: { t: t.toString() } }, undefined, { shallow: true });
  const openGame = (game: bigint) => router.push({ pathname: "/", query: { game: game.toString(), ...(id !== null ? { t: id.toString() } : {}) } });

  return (
    <div className="mx-auto max-w-[1240px] px-5 pb-24 sm:px-10">
      <Seo title={tournament ? tournament.name : "Tournaments"} />
      <header className="page-head flex items-center justify-between gap-4">
        <Link href="/" aria-label="Away Chess home">
          <Wordmark compact />
        </Link>
        <AccountBar />
      </header>

      {!TOURNAMENTS_ADDRESS ? (
        <p className="mt-10">Tournaments are not set up on this network yet.</p>
      ) : id === null ? (
        <main className="mt-8 grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div>
            <h1 className="heading">Tournaments</h1>
            <NextUp className="mb-8 mt-5" />
            <List onOpen={open} />
          </div>
          <Create onCreated={open} />
        </main>
      ) : (
        <main className="mt-8 max-w-3xl">
          <button className="link mb-6 inline-flex items-center gap-1 text-sm" onClick={() => open(null)}>
            <Icon name="back" size={16} /> All tournaments
          </button>
          {tournament ? <Detail t={tournament} onOpenGame={openGame} /> : <p className="soft">{loading ? "Loading the tournament..." : "That tournament does not exist."}</p>}
        </main>
      )}
      <UsernameGate />
      <Welcome />
      <ToastContainer position="bottom-right" theme="dark" />
    </div>
  );
}
