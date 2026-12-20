import Link from "next/link";
import { useEffect, useState } from "react";
import { parseEventLogs, parseUnits } from "viem";
import { degenChessAbi } from "../contracts/abi";
import { TOKEN_DECIMALS, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { describeClock, TIME_CONTROLS } from "../lib/clock";
import { chessContract, formatWait, isCapped, Result, Status, useFeeBps, useLimits, useTokenState } from "../lib/contract";
import { formatBps, formatToken, sameAddress } from "../lib/format";
import { type ListedGame, usePositions, useRecentGames } from "../lib/games";
import { useNames } from "../lib/names";
import { useRatings } from "../lib/ratings";
import { Rated } from "./Rated";
import { withApproval } from "../lib/stake";
import { REGION_MESSAGE, useStakingAllowed } from "../lib/region";
import { markSeeking, openSeeks, useSeeks } from "../lib/seek";
import { type ListedTournament, tournamentSeat, useTournamentList } from "../lib/tournaments";
import { useWatcherCounts } from "../lib/watchers";
import { Icon } from "./Icon";
import { ShareButton } from "./ShareButton";
import { TournamentTeaser } from "./TournamentTeaser";
import { type Cell, MiniBoard, waitingBoard } from "./MiniBoard";

const STAKE_PRESETS = ["1", "5", "10"];
const WAITING = { 0: waitingBoard("w"), 1: waitingBoard("b"), 2: waitingBoard("both") } as Record<number, Cell[][]>;
const MAX_ID = 2n ** 255n; // newer than any game: the one about to be created
const flipCoin = () => crypto.getRandomValues(new Uint8Array(1))[0] & 1;
const START: Cell[][] = waitingBoard().map((row) => row.map(() => null));

function parseStake(value: string): bigint | null {
  try {
    const v = parseUnits(value.trim(), TOKEN_DECIMALS);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/** Start a board: the stake and the clock, each a rank of squares. */
function StartBoard({ onOpenGame, seeks, tournaments }: { onOpenGame: (id: bigint) => void; seeks: ListedGame[]; tournaments: ListedTournament[] }) {
  const { address, returning, busy, sendMoney, gameKeyTopUp } = useDegenAccount();
  const { balance } = useTokenState();
  const [stakeInput, setStakeInput] = useState("1");
  const [control, setControl] = useState<(typeof TIME_CONTROLS)[number]>(TIME_CONTROLS[2]); // 10 + 5
  const [side, setSide] = useState(2);

  const hasAccount = address !== null || returning;
  const stake = parseStake(stakeInput);
  const short = stake !== null && balance !== undefined && balance < stake;
  const limits = useLimits(address);
  const fee = useFeeBps();
  const stakingAllowed = useStakingAllowed();
  const capped = isCapped(limits);
  const overLimit = stake !== null && capped && stake > limits!.maxStake;
  const frozenFor = limits ? limits.frozenUntil - Math.floor(Date.now() / 1000) : 0;
  const sameSeeks = seeks.filter((g) => g.stake === stake && g.clock === describeClock(control.base, control.increment)).length;
  const custom = !STAKE_PRESETS.includes(stakeInput);

  async function createGame() {
    if (stake === null) return;
    const receipt = await sendMoney(`Stake ${stakeInput} ${TOKEN_SYMBOL} & create game`, async (id) => {
      // A coin-flip game at a cup's stake and clock, from someone playing in that cup, is read as a cup
      // game and closed to everyone else. For them the coin is flipped here instead, so a friend can join.
      const game = { id: MAX_ID, white: id.address, stake, creatorSide: side, clock: describeClock(control.base, control.increment) };
      const seat = tournamentSeat(game, tournaments) ? flipCoin() : side;
      return withApproval(id.address, stake, {
        ...chessContract,
        functionName: "createGameAs",
        args: [stake, id.gameKey, control.base, control.increment, seat],
        value: await gameKeyTopUp(id.gameKey),
      });
    });
    const created = receipt && parseEventLogs({ abi: degenChessAbi, logs: receipt.logs, eventName: "GameCreated" })[0];
    if (created) onOpenGame(created.args.gameId);
  }

  /** Sit down with whoever is waiting for this stake and clock, or open a board for the next person who is. */
  async function findOpponent() {
    if (stake === null) return;
    const receipt = await sendMoney(`Stake ${stakeInput} ${TOKEN_SYMBOL} & find an opponent`, async (id) => {
      const value = await gameKeyTopUp(id.gameKey);
      const waiting = (await openSeeks(id.address)).find((g) => g.stake === stake && g.clock === describeClock(control.base, control.increment));
      // White or Black, never the contract's coin flip: that is how a tournament game is recognised.
      const colour = flipCoin();
      const open = { ...chessContract, functionName: "createGameAs", args: [stake, id.gameKey, control.base, control.increment, colour], value };
      return withApproval(
        id.address,
        stake,
        waiting ? { ...chessContract, functionName: "joinGame", args: [waiting.id, id.gameKey], value, orElse: open } : open
      );
    });
    if (!receipt) return;
    const [opened] = parseEventLogs({ abi: degenChessAbi, logs: receipt.logs, eventName: "GameCreated" });
    const [joined] = parseEventLogs({ abi: degenChessAbi, logs: receipt.logs, eventName: "PlayerJoined" });
    if (opened) markSeeking(opened.args.gameId);
    if (opened ?? joined) onOpenGame((opened ?? joined).args.gameId);
  }

  const blocked = !hasAccount || !stakingAllowed || stake === null || short || overLimit || frozenFor > 0 || busy !== null;

  return (
    <div className="yard__start">
      <h3 className="panel-title">Play</h3>

      <p id="stake-label" className="field-label">
        Stake <span className="soft font-normal">in {TOKEN_SYMBOL}, matched by your opponent</span>
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="stake-label">
        {STAKE_PRESETS.map((preset) => (
          <button key={preset} className="rank__square" aria-pressed={stakeInput === preset} onClick={() => setStakeInput(preset)}>
            ${preset}
          </button>
        ))}
        <input
          className="rank__square"
          value={custom ? stakeInput : ""}
          onChange={(e) => setStakeInput(e.target.value)}
          placeholder="other"
          inputMode="decimal"
          aria-label="Another stake amount"
        />
      </div>

      <p id="clock-label" className="field-label">
        Clock <span className="soft font-normal">minutes each + seconds per move</span>
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="clock-label">
        {TIME_CONTROLS.map((c) => (
          <button key={c.label} className="rank__square" aria-pressed={control.label === c.label} onClick={() => setControl(c)}>
            {c.label}
            <small>{c.hint}</small>
          </button>
        ))}
      </div>

      <button onClick={findOpponent} disabled={blocked} className="act w-full">
        {busy ?? (hasAccount ? "Find an opponent" : "Press Play now to get started")}
      </button>
      <p className="soft mb-6 mt-2 text-sm">
        {sameSeeks > 0 ? <span style={{ color: "var(--gold)" }}>Someone is waiting for this game right now.</span> : "Seats you with the next player who wants the same stake and clock."}
      </p>

      <p id="side-label" className="field-label">
        Or invite a friend <span className="soft font-normal">and play as</span>
      </p>
      <div className="rank mb-4" role="group" aria-labelledby="side-label">
        {["White", "Black", "Random"].map((name, i) => (
          <button key={name} className="rank__square" aria-pressed={side === i} onClick={() => setSide(i)}>
            {name}
          </button>
        ))}
      </div>

      <p className="soft mb-2 text-sm">You get a link to send your opponent. Whoever opens it can sit down in one tap.</p>
      <button onClick={createGame} disabled={blocked} className="act act--bone w-full">
        Create Game
      </button>
      <p className="soft mt-2 text-sm">
        {stakingAllowed === false ? (
          <span style={{ color: "var(--alert)" }}>{REGION_MESSAGE}</span>
        ) : frozenFor > 0 ? (
          <span style={{ color: "var(--alert)" }}>Your account is paused for a fair-play review. It reopens in {formatWait(frozenFor)}.</span>
        ) : overLimit ? (
          <span style={{ color: "var(--alert)" }}>
            New accounts can stake up to {formatToken(limits!.maxStake)} {TOKEN_SYMBOL}. Your limit rises as you play.
          </span>
        ) : short ? (
          <span style={{ color: "var(--alert)" }}>You have {formatToken(balance)} {TOKEN_SYMBOL}. Lower the stake.</span>
        ) : hasAccount ? (
          `Staking asks for your passkey. Moves never do. A won game pays a ${formatBps(fee)} fee; draws are free.`
        ) : (
          ["You play White and move first.", "You play Black: your opponent moves first.", "A coin flip picks your side when someone joins."][side]
        )}
      </p>
    </div>
  );
}

type Tab = "open" | "live" | "done" | "mine";
const TABS: { id: Tab; name: string; empty: string }[] = [
  { id: "open", name: "Waiting", empty: "Nobody is waiting for an opponent. Start a board and send the link to someone." },
  { id: "live", name: "Live", empty: "No games are being played right now." },
  { id: "done", name: "Finished", empty: "No finished games yet." },
  { id: "mine", name: "Yours", empty: "You have not finished a game yet." },
];

/** True on phone-width screens, where the yard shows two boards at a time instead of three. */
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 560px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

/**
 * The yard: start a board on the left; on the right, the games out there, a few at a time.
 * Each game is a small board at its real position, and the board is the button.
 */
export function Yard({ onOpenGame }: { onOpenGame: (id: bigint) => void }) {
  const { address } = useDegenAccount();
  const { games } = useRecentGames();
  const { list: tournaments } = useTournamentList(12);
  const seeks = useSeeks(address);
  const { label } = useNames([...games.flatMap((g) => [g.white, g.black]), ...seeks.map((g) => g.white)]);
  // Whoever is waiting shows their verified chess.com rating, so you know who you are sitting down with.
  const { ratingOf } = useRatings(games.filter((g) => g.status === Status.Open).map((g) => g.white));
  const narrow = useNarrow();
  const [picked, setPicked] = useState<Tab | null>(null);
  const [page, setPage] = useState(0);

  const me = address ?? undefined;
  const mine = (g: ListedGame) => sameAddress(g.white, me) || sameAddress(g.black, me);
  const live = games.filter((g) => g.status === Status.Active);
  const lists: Record<Tab, ListedGame[]> = {
    // A tournament game waits for particular opponents: only they (and its creator) are shown it here.
    open: games.filter((g) => {
      if (g.status !== Status.Open) return false;
      const seat = tournamentSeat(g, tournaments);
      return !seat || sameAddress(g.white, me) || seat.awaited.some((p) => sameAddress(p, me));
    }),
    live: [...live.filter(mine), ...live.filter((g) => !mine(g))],
    done: games.filter((g) => g.status === Status.Finished),
    mine: games.filter((g) => g.status === Status.Finished && mine(g)),
  };
  // Until a tab is chosen, show the first that has anything in it.
  // Your own results only make sense once you have an account.
  const tabs = TABS.filter((t) => t.id !== "mine" || address);
  const tab = picked ?? tabs.find((t) => lists[t.id].length > 0)?.id ?? "open";
  const perPage = narrow ? 2 : 3;
  const pages = Math.max(Math.ceil(lists[tab].length / perPage), 1);
  const current = Math.min(page, pages - 1);
  const visible = lists[tab].slice(current * perPage, (current + 1) * perPage);
  const positions = usePositions(visible);
  const audience = useWatcherCounts(tab === "live" ? visible.map((g) => g.id) : []);

  const table = (g: ListedGame) => {
    const isOpen = g.status === Status.Open;
    const isLive = g.status === Status.Active;
    const total = g.whiteBalance + g.blackBalance;
    const share = total > 0n ? Number((g.whiteBalance * 1000n) / total) / 10 : 50;
    const action = isOpen ? (sameAddress(g.white, me) ? "View" : "Join") : isLive ? (mine(g) ? "Resume" : "Watch") : "Review";
    const result = g.result === Result.Draw ? "drawn" : g.result === Result.WhiteWins ? "White won" : "Black won";
    const seat = ["plays White", "plays Black", "side by coin flip"][g.creatorSide] ?? "plays White";
    const who = isOpen ? `${label(g.white)} is waiting, ${seat}` : `${label(g.white)} v ${label(g.black)}`;
    const stake = `${formatToken(g.stake)} ${TOKEN_SYMBOL}`;
    const winner = g.result === Result.WhiteWins ? g.white : g.black;
    const loser = g.result === Result.WhiteWins ? g.black : g.white;
    const pitch = isOpen
      ? sameAddress(g.white, me)
        ? `Play me at chess for ${stake} on Away Chess. Every piece you take pays.`
        : `${label(g.white)} wants a ${stake} game of chess on Away Chess. Every piece you take pays.`
      : isLive
        ? `${label(g.white)} v ${label(g.black)}, live for ${stake} on Away Chess. Every capture pays.`
        : g.result === Result.Draw
          ? `${label(g.white)} and ${label(g.black)} drew a ${stake} game on Away Chess.`
          : `${label(winner)} beat ${label(loser)} for ${stake} on Away Chess. See how.`;
    return (
      <div key={g.id.toString()} className="relative">
      <button className="table" onClick={() => onOpenGame(g.id)} aria-label={`${action} board ${g.id}: ${who}`}>
        <MiniBoard rows={isOpen ? (WAITING[g.creatorSide] ?? WAITING[0]) : (positions.get(g.id.toString()) ?? START)} waiting={isOpen} />
        <span className="mt-3 flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate font-bold">
            <span className="amount">
              {formatToken(g.stake)} {TOKEN_SYMBOL}
            </span>{" "}
            <span className="soft font-medium">{g.clock === "No clock" ? "no clock" : g.clock}</span>
          </span>
          <span className="link shrink-0 text-sm">{action}</span>
        </span>
        <span className="soft flex items-center gap-2 text-sm">
          <span className="min-w-0 truncate">
            {isOpen ? (
              <>
                {label(g.white)}
                <Rated rating={ratingOf(g.white)} /> is waiting, {seat}
              </>
            ) : g.status === Status.Finished ? (
              `${who}, ${result}`
            ) : (
              who
            )}
          </span>
          {isLive && (audience[g.id.toString()] ?? 0) > 0 && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1" title="People watching">
              <Icon name="eye" size={14} /> {audience[g.id.toString()]}
            </span>
          )}
        </span>
        {isLive && (
          <span className="split mt-2 block" title="How the pot is split right now">
            <span className="block" style={{ transform: `scaleX(${share / 100})` }} />
          </span>
        )}
      </button>
      {/* Every board can be shared from the corner: the link opens straight onto it. */}
      <ShareButton gameId={g.id} text={pitch} className="ghost table__share" />
      </div>
    );
  };

  return (
    <div className="yard">
      <StartBoard onOpenGame={onOpenGame} seeks={seeks} tournaments={tournaments} />
      <div>
        <section className="mb-10">
          <div className="mb-3 flex items-baseline justify-between gap-4">
            <h3 className="panel-title !mb-0">Tournaments</h3>
            <Link className="link text-sm" href="/tournaments">
              Start or join one
            </Link>
          </div>
          <TournamentTeaser />
        </section>
        {/* Players at their boards this minute, whatever they asked for: one tap to sit down with them. */}
        {seeks.length > 0 && (
          <section className="mb-6" aria-label="Looking for an opponent now">
            <p className="field-label">Looking for an opponent now</p>
            <div className="flex flex-wrap gap-2">
              {seeks.slice(0, 6).map((g) => (
                <button key={g.id.toString()} className="ghost" onClick={() => onOpenGame(g.id)}>
                  <span className="amount">
                    {formatToken(g.stake)} {TOKEN_SYMBOL}
                  </span>
                  <span>{g.clock === "No clock" ? "no clock" : g.clock}</span>
                  <span className="soft font-medium">{label(g.white)}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="mb-5 grid grid-flow-col auto-cols-fr gap-1.5 sm:flex sm:flex-wrap sm:gap-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              className="ghost justify-center !px-2 text-sm sm:!px-4 sm:text-base"
              aria-pressed={tab === t.id}
              onClick={() => {
                setPicked(t.id);
                setPage(0);
              }}
            >
              {t.name} <span className={tab === t.id ? "" : "soft"}>{lists[t.id].length}</span>
            </button>
          ))}
        </div>

        {visible.length > 0 ? <div className="yard__boards">{visible.map(table)}</div> : <p className="soft max-w-md">{TABS.find((t) => t.id === tab)?.empty}</p>}

        {pages > 1 && (
          <div className="mt-6 flex items-center gap-3">
            <button className="ghost" aria-label="Previous boards" disabled={current === 0} onClick={() => setPage(current - 1)}>
              <Icon name="back" />
            </button>
            <span className="soft text-sm">
              {current + 1} of {pages}
            </span>
            <button className="ghost" aria-label="More boards" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>
              <span style={{ display: "inline-flex", transform: "scaleX(-1)" }}>
                <Icon name="back" />
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
