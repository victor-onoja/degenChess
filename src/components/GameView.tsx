import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useBalance, useReadContract, useReadContracts } from "wagmi";
import { parseEther } from "viem";
import { Chessboard } from "react-chessboard";
import { Chess, type Move, type PieceSymbol, type Square } from "chess.js";
import { IS_MAINNET, TOKEN_SYMBOL } from "../config";
import { useDegenAccount } from "../lib/account";
import { chessContract, formatWait, isCapped, POLL_MS, Result, Status, toGameInfo, useFeeBps, useLimits } from "../lib/contract";
import { useLiveGame } from "../lib/live";
import { canMate, encodeMove, replay } from "../lib/moves";
import { castleTarget, kingSquare, premoveTargets, resolvePremove, type Premove } from "../lib/premove";
import { describeClock, formatClock, useNow } from "../lib/clock";
import { formatBps, formatDuration, formatToken, sameAddress, ZERO_ADDRESS } from "../lib/format";
import { useNames } from "../lib/names";
import { isMuted, setMuted, sfx } from "../lib/sound";
import { useElementSize } from "../lib/useElementSize";
import { AccountBar } from "./AccountBar";
import { UsernameGate } from "./SignUp";
import { parseEventLogs } from "viem";
import { degenChessAbi } from "../contracts/abi";
import { withApproval } from "../lib/stake";
import { REGION_MESSAGE, useStakingAllowed } from "../lib/region";
import { Icon } from "./Icon";
import { Info } from "./Info";
import { PieceIcon } from "./PieceIcon";
import { usePieceSet } from "../lib/pieceSet";
import { say, useVoices } from "../lib/voices";
import { nextTrack, useMusic } from "../lib/music";
import { noStake, tournamentSeat, useTournamentList } from "../lib/tournaments";
import { useRatings } from "../lib/ratings";
import { Rated } from "./Rated";
import { useWatchers } from "../lib/watchers";
import { FeedbackLink } from "./Feedback";
import { GameReview } from "./GameReview";
import { NotifyMe } from "./Notifications";
import { ShareButton } from "./ShareButton";
import { MoveList } from "./MoveList";
import { ReportGame } from "./ReportGame";
import { useTurnFocus } from "../lib/turnFocus";
import { BOARD_PIECES } from "./boardPieces";

const PIECE_NAMES: Record<PieceSymbol, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const WEIGHT: Record<string, bigint> = { p: 1n, n: 3n, b: 3n, r: 5n, q: 9n };
const Arena3D = dynamic(() => import("./arena/Arena3D"), { ssr: false });
const VIEW_PREF = "degenchess.view"; // the view you play in
const WATCH_PREF = "degenchess.watchView"; // the view you watch other people's games in
type ViewMode = "3d" | "2d" | "split";
/** Somewhere a piece can go. `hidden` ones work but aren't marked on the board. */
type Target = { to: Square; promotion: boolean; hidden?: boolean };

const LOW_MOVE_GAS = parseEther("0.03"); // about three moves left
const CLAIM_AFTER = 2; // seconds past a fallen flag before claiming: our clock and the chain's can differ a little
const CLAIM_RETRY = 4;
const CLAIM_TRIES = 5;

export function GameView({
  gameId,
  onExit,
  onOpenGame,
  tournament = null,
}: {
  gameId: bigint;
  onExit: () => void;
  onOpenGame: (id: bigint) => void;
  /** The tournament this game was opened from: back returns there, and it offers no rematch. */
  tournament?: bigint | null;
}) {
  const account = useDegenAccount();
  const { unlocked, gameKey, busy: pending, sendGame, sendMoney, signGame, gameKeyTopUp } = account;
  const address = account.address ?? undefined;
  // The seats, the moves, the clocks and the game keys, read together. When someone joins, the seats (and
  // the keys with them) can swap, and the creator must see their key under their new colour at once.
  const { game: info, moves, clock, gameKeys, isLoading, refetch: refreshGame } = useLiveGame(gameId);
  const now = useNow();
  const mySide = !info ? null : sameAddress(address, info.white) ? "w" : sameAddress(address, info.black) ? "b" : null;
  const { data: withdrawn } = useReadContract({ ...chessContract, functionName: "getWithdrawn", args: [gameId] });
  // Fair-play limits: a new account's winnings wait out a hold, and its stakes are capped.
  const limits = useLimits(address);
  const gameFee = useFeeBps(gameId);
  const stakingAllowed = useStakingAllowed();
  const { data: payoutAt } = useReadContract({
    ...chessContract,
    functionName: "withdrawableAt",
    args: [gameId, address ?? ZERO_ADDRESS],
    query: { enabled: !!address && info?.status === Status.Finished, refetchInterval: 30_000 },
  });
  const { data: moveTimeout } = useReadContract({ ...chessContract, functionName: "moveTimeout" });
  // Contracts from v13 start the clocks after both first moves; older ones (no such constant) from the join.
  const { data: firstMoveTime } = useReadContract({ ...chessContract, functionName: "FIRST_MOVE_TIME", query: { retry: false, staleTime: Infinity } });
  // The side the creator chose (0 white, 1 black, 2 random); it only matters until someone joins.
  const { data: creatorSide } = useReadContract({ ...chessContract, functionName: "getCreatorSide", args: [gameId] });
  // When a game this player is in ends while they are here, the result is reported to the team's
  // channel (the server reads the game itself; this only says which one). Failure is silent.
  const statusBefore = useRef<Status | null>(null);
  useEffect(() => {
    const before = statusBefore.current;
    statusBefore.current = info?.status ?? null;
    const mine = !!address && !!info && (sameAddress(address, info.white) || sameAddress(address, info.black));
    if (before === Status.Active && info?.status === Status.Finished && mine) {
      void fetch("/api/announce", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game: gameId.toString() }) }).catch(() => undefined);
    }
  }, [info?.status, info, address, gameId]);
  // When a referee (the Chainlink CRE workflow's contract) is registered, finished games settle themselves.
  const { data: arbiter } = useReadContract({ ...chessContract, functionName: "arbiter" });
  // An open tournament game seats only that player's tournament opponents.
  const { list: tournaments } = useTournamentList(12, info?.status === Status.Open);
  const seat =
    info?.status === Status.Open
      ? tournamentSeat({ id: gameId, white: info.white, stake: info.stake, creatorSide: Number(creatorSide ?? 0), clock: describeClock(clock?.[0] ?? 0, clock?.[1] ?? 0) }, tournaments)
      : null;
  const { label } = useNames([info?.white, info?.black, ...(seat?.awaited ?? [])]);
  const seatNames = (seat?.awaited ?? []).map(label).join(" or ");
  // chess.com ratings the players have verified, shown after their names.
  const { ratingOf } = useRatings([info?.white, info?.black]);

  // Rematch: look at the games created after this one for an open game from the opponent at the same stake.
  const { data: gameCount } = useReadContract({ ...chessContract, functionName: "gameCount", query: { refetchInterval: POLL_MS } });
  const laterIds: bigint[] = [];
  if (info?.status === Status.Finished) {
    for (let id = gameId + 1n; id < (gameCount ?? 0n) && laterIds.length < 20; id++) laterIds.push(id);
  }
  const { data: laterGames } = useReadContracts({
    contracts: laterIds.map((id) => ({ ...chessContract, functionName: "getGame" as const, args: [id] as const })),
    query: { enabled: laterIds.length > 0, refetchInterval: POLL_MS },
  });
  const hasReferee = !!arbiter && arbiter !== ZERO_ADDRESS;

  const { data: keyGas, refetch: refetchKeyGas } = useBalance({
    address: gameKey ?? undefined,
    chainId: chessContract.chainId,
    query: { enabled: !!gameKey, refetchInterval: POLL_MS * 3 },
  });
  const lowMoveGas = keyGas !== undefined && keyGas.value < LOW_MOVE_GAS;
  const keyCanClaim = keyGas === undefined || keyGas.value >= LOW_MOVE_GAS; // a claim costs about what a move does

  const { game, history, illegalAt } = useMemo(() => replay(moves ?? []), [moves]);
  // Fair play: whether the player leaves the page during their own moves (src/lib/turnFocus.ts).
  useTurnFocus(gameId, info?.status === Status.Active ? mySide : null, history.length, signGame);
  // A move shown on the board while its transaction confirms; `ply` pins it to the position it was made in.
  const [optimistic, setOptimistic] = useState<{ ply: number; fen: string; move: Move } | null>(null);
  const pendingMove = optimistic && optimistic.ply === history.length ? optimistic : null;
  const liveHistory = useMemo(() => (pendingMove ? [...history, pendingMove.move] : history), [history, pendingMove]);

  const [pieceSet, setPieceSet] = usePieceSet();
  // Going back through the moves: `viewPly` is how many moves are shown, or null for the live position.
  const [viewPly, setViewPly] = useState<number | null>(null);
  const viewing = viewPly !== null && viewPly < history.length;
  const arenaHistory = useMemo(() => (viewing ? history.slice(0, viewPly) : liveHistory), [viewing, viewPly, history, liveHistory]);
  const viewedFen = useMemo(() => {
    if (!viewing) return null;
    const g = new Chess();
    for (const m of arenaHistory) g.move({ from: m.from, to: m.to, promotion: m.promotion });
    return g.fen();
  }, [viewing, arenaHistory]);
  const step = useCallback(
    (to: number) => {
      const ply = Math.max(0, Math.min(to, history.length));
      setViewPly(ply >= history.length ? null : ply);
    },
    [history.length]
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const at = viewPly ?? history.length;
      if (e.key === "ArrowLeft") step(at - 1);
      else if (e.key === "ArrowRight") step(at + 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [step, viewPly, history.length]);

  // The flat board's sounds (the 3D board makes its own, timed to the pieces).
  const soundless = useRef(false);
  const heard = useRef(liveHistory.length);
  useEffect(() => {
    const landed = liveHistory.length === heard.current + 1 ? liveHistory[liveHistory.length - 1] : null;
    heard.current = liveHistory.length;
    if (!landed || soundless.current) return;
    if (landed.captured) {
      sfx.hit();
      sfx.coins(0.15);
    } else sfx.land();
  }, [liveHistory]);

  // Someone sat down while you were waiting, perhaps in another tab: the clock is running, so make it known.
  const waited = useRef(false);
  useEffect(() => {
    if (!info) return;
    const arrived = waited.current && info.status === Status.Active;
    waited.current = info.status === Status.Open && mySide === "w";
    if (!arrived) return;
    sfx.arrive();
    if (!document.hidden) return;
    const title = document.title;
    document.title = "Your opponent is here";
    const restore = () => {
      if (document.hidden) return;
      document.title = title;
      document.removeEventListener("visibilitychange", restore);
    };
    document.addEventListener("visibilitychange", restore);
  }, [info, mySide]);

  // The armies talk as moves land, and warn you once when your clock is nearly out.
  useVoices(liveHistory, pieceSet === "armies" && !viewing, info?.status === Status.Active);
  // Music keeps you company while you wait for an opponent; once the game is on it is quiet unless
  // you ask for it. Your choice, either way, is remembered on this device.
  const [musicChoice, setMusicChoice] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("degenchess.music");
      if (saved === "on" || saved === "off") setMusicChoice(saved === "on");
    } catch {}
  }, []);
  const musicOn = musicChoice ?? info?.status !== Status.Active;
  useMusic(musicOn);

  // The audience: spectators are counted, the two players only see the number.
  const isPlayer = !!info && !!address && (sameAddress(address, info.white) || sameAddress(address, info.black));
  const watchers = useWatchers(gameId, !isPlayer, !!info && info.status === Status.Active);
  const lowTime = useRef<{ color: "w" | "b" | null; left: number; warned: boolean }>({ color: null, left: Infinity, warned: false });
  useEffect(() => {
    const t = lowTime.current;
    if (pieceSet === "armies" && t.color && t.left > 0 && t.left <= 10 && !t.warned) {
      t.warned = true;
      say(t.color, "lowTime", { force: true });
    }
  }, [now, pieceSet]);

  // 3D arena, flat 2D board, or both side by side. Defaults: playing on a phone is 2D (easier to
  // play precisely), playing on anything bigger is 3D, and watching is 3D. A saved choice wins, kept
  // separately for playing and for watching.
  const [views, setViews] = useState<{ play: ViewMode | null; watch: ViewMode | null; phone: boolean }>({ play: null, watch: null, phone: false });
  useEffect(() => {
    const read = (key: string) => {
      try {
        const v = localStorage.getItem(key);
        return v === "2d" || v === "3d" || v === "split" ? v : null;
      } catch {
        return null;
      }
    };
    setViews({ play: read(VIEW_PREF), watch: read(WATCH_PREF), phone: window.innerWidth < 768 });
  }, []);
  const chooseView = (next: ViewMode, watching: boolean) => {
    setViews((v) => (watching ? { ...v, watch: next } : { ...v, play: next }));
    try {
      localStorage.setItem(watching ? WATCH_PREF : VIEW_PREF, next);
    } catch {}
  };
  // The square picked on the flat board for tap-to-move, and a pending promotion choice.
  const [picked, setPicked] = useState<Square | null>(null);
  const [promotionTo, setPromotionTo] = useState<Square | null>(null);
  // Circles drawn with the right mouse button, and the side of the board you sit on when flipped.
  const [marks, setMarks] = useState<Square[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [premove, setPremove] = useState<Premove | null>(null);
  useEffect(() => {
    // A piece picked up for a premove stays picked when the opponent's move lands, unless it was taken.
    setPicked((s) => (s && game.get(s)?.color === mySide ? s : null));
    setPromotionTo(null);
    setMarks([]);
  }, [game, mySide]);
  // What has to happen by itself once a render has settled (below): a premove falling due, a win on time.
  const afterRender = useRef<(() => void) | null>(null);
  afterRender.current = null;
  useEffect(() => {
    afterRender.current?.();
  });
  const claim = useRef({ ply: -1, tries: 0, next: 0 });
  const legalTargets = useCallback(
    (from: Square): Target[] =>
      game.moves({ square: from, verbose: true }).flatMap((m) => {
        const target = { to: m.to, promotion: !!m.promotion };
        // Castling also works by putting the king on its own rook.
        const rook = m.flags.includes("k") ? "h" : m.flags.includes("q") ? "a" : null;
        return rook ? [target, { to: (rook + m.to[1]) as Square, promotion: false, hidden: true }] : [target];
      }),
    [game]
  );

  const [muted, setMutedState] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  useEffect(() => {
    setMutedState(isMuted());
    setCanFullscreen(typeof document.documentElement.requestFullscreen === "function");
  }, []);
  // The HUD takes real space above and below the board; the arena frames itself in what's left.
  const [topEl, setTopEl] = useState<HTMLElement | null>(null);
  const [midEl, setMidEl] = useState<HTMLElement | null>(null);
  const [bottomEl, setBottomEl] = useState<HTMLElement | null>(null);
  const topSize = useElementSize(topEl);
  const midSize = useElementSize(midEl);
  const bottomSize = useElementSize(bottomEl);
  // Minimized HUD: a slim score strip and a one-line dock, for more board. Default on phones.
  const [compact, setCompact] = useState(false);
  useEffect(() => setCompact(window.innerWidth < 640), []);
  // The bottom panel is one line during play, on every screen, until the player opens it.
  const [dockOpen, setDockOpen] = useState(false);
  const [resignAsk, setResignAsk] = useState(false);

  // Focus: nothing but the board. Uses the browser's fullscreen too where the device allows it.
  const [focus, setFocusState] = useState(false);
  const setFocus = (on: boolean) => {
    if (on) neededAtEntry.current = needsYou.current;
    setFocusState(on);
    if (on && canFullscreen && !document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };
  // Leave focus by itself when something needs the player (a draw offer, time up, the end of the game).
  // Only something that happens after entering focus counts, not the state it was entered in.
  const needsYou = useRef(false);
  const neededAtEntry = useRef(false);
  useEffect(() => {
    if (!focus) return;
    if (needsYou.current && !neededAtEntry.current) setFocus(false);
    if (!needsYou.current) neededAtEntry.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, focus]);

  // Fanfare when the game settles while you're watching (not when opening an already-finished game).
  const lastStatus = useRef<Status | null>(null);
  useEffect(() => {
    if (!info) return;
    if (lastStatus.current === Status.Active && info.status === Status.Finished) {
      const mine = sameAddress(address, info.white) ? Result.WhiteWins : sameAddress(address, info.black) ? Result.BlackWins : null;
      if (info.result === Result.Draw || mine === null || info.result === mine) sfx.win();
      else sfx.lose();
    }
    lastStatus.current = info.status;
  }, [info, address]);

  const shell = (content: ReactNode) => (
    <div className="fixed inset-0 z-10 flex items-center justify-center bg-[var(--field-deep)] p-4">
      <div className="slab flex flex-col items-center gap-4 p-6">
        {content}
        <button className="ghost" onClick={onExit}>
          <Icon name="back" /> Yard
        </button>
      </div>
    </div>
  );
  if (isLoading) return shell(<p>Loading game #{gameId.toString()}...</p>);
  if (!info || info.status === Status.None) return shell(<p>Game #{gameId.toString()} does not exist.</p>);

  const myColor = sameAddress(address, info.white) ? "w" : sameAddress(address, info.black) ? "b" : null;
  const opponent = myColor === "w" ? info.black : info.white;
  // While a game waits, the creator is stored as White; show them where they will actually sit.
  const waitingAsBlack = info.status === Status.Open && Number(creatorSide ?? 0) === 1;
  const seatColor = waitingAsBlack && myColor === "w" ? "b" : myColor;
  const orientation = flipped === (seatColor === "b") ? "w" : "b";
  const active = info.status === Status.Active;
  // Out of time on the clock: the game is over in all but name until the win is claimed.
  const turn = game.turn();
  const myTurn = active && myColor === turn;
  // Moves are signed by the in-memory game key, which must be the one registered for this game.
  const registeredKey = myColor === "w" ? gameKeys?.[0] : myColor === "b" ? gameKeys?.[1] : undefined;
  const keyReady = unlocked && sameAddress(registeredKey, gameKey ?? undefined);
  // Clock: each stored time is as of that player's turn start, so the side on move is charged the time since then.
  const [clockBase, clockIncrement, whiteTime, blackTime] = clock ?? [0, 0, 0, 0];
  const clockOn = clockBase > 0;
  // Someone who is not one of the players this tournament game is waiting for: they may watch, not join.
  const notMySeat = seat !== null && !seat.awaited.some((p) => sameAddress(p, address));
  const sinceLastMove = active ? Math.max(now - Number(info.lastMoveAt), 0) : 0;
  // Before both first moves no clock runs; instead the side to move has FIRST_MOVE_TIME, after which either
  // player can call the game off for a full refund.
  const opening = active && clockOn && firstMoveTime !== undefined && history.length < 2;
  const firstMoveLeft = opening ? Number(info.lastMoveAt) + Number(firstMoveTime) - now : 0;
  const firstMoveLate = opening && myColor !== null && firstMoveLeft <= 0; // the game can be called off
  const running = opening ? 0 : sinceLastMove;
  const clockLeft = { w: whiteTime - (turn === "w" ? running : 0), b: blackTime - (turn === "b" ? running : 0) };
  // Seconds until the side to move loses on time.
  const timeLeft = opening ? Infinity : clockOn ? clockLeft[turn] : Number(info.lastMoveAt) + Number(moveTimeout ?? 0n) - now;
  const flagFell = active && timeLeft <= 0;
  // Out of time against someone who could not have checkmated: the contract makes it a draw.
  const timeDraw = !canMate(game, turn === "w" ? "b" : "w");
  lowTime.current.color = clockOn && myTurn && myColor ? myColor : null;
  lowTime.current.left = clockOn && myColor ? clockLeft[myColor] : Infinity;
  if (lowTime.current.left > 20) lowTime.current.warned = false;
  const pieceValue = (t: string) => (info.stake * (WEIGHT[t] ?? 0n)) / 39n;
  const canMove = myTurn && keyReady && pending === null && !pendingMove && illegalAt === null && !game.isGameOver() && !flagFell && !viewing;
  // While the opponent thinks (or your own last action confirms) you can line up the next move.
  const ahead = pendingMove ? new Chess(pendingMove.fen) : game;
  const canPremove = active && keyReady && myColor !== null && (ahead.turn() !== myColor || pending !== null) && illegalAt === null && !ahead.isGameOver() && !flagFell && !viewing;
  const boardTargets = (from: Square): Target[] =>
    canMove ? legalTargets(from) : canPremove ? premoveTargets(ahead, from).map((to) => ({ to, promotion: false })) : [];

  async function submitMove(from: Square, to: Square, promotion?: string) {
    const next = new Chess(game.fen());
    let move;
    try {
      move = next.move({ from, to: castleTarget(game, from, to), promotion });
    } catch {
      return false; // illegal: snap the piece back
    }
    setOptimistic({ ply: history.length, fen: next.fen(), move });
    const ok = await sendGame(`Move ${move.san}`, { ...chessContract, functionName: "makeMove", args: [gameId, encodeMove(move)] }, "moves");
    if (!ok) setOptimistic(null);
    void refreshGame();
    return true;
  }

  /** A move made on either board: played now on your turn, kept for later on your opponent's. */
  function handleMove(from: Square, to: Square, promotion?: string) {
    setPicked(null);
    if (canMove) void submitMove(from, to, promotion);
    else if (canPremove) setPremove({ from, to, ply: liveHistory.length + (ahead.turn() === myColor ? 0 : 1) });
  }

  afterRender.current = () => {
    if (premove) {
      if (!active || history.length > premove.ply) setPremove(null);
      else if (history.length === premove.ply && canMove) {
        setPremove(null);
        const due = resolvePremove(game, premove);
        if (due) void submitMove(due.from, due.to, due.promotion);
        return;
      }
    }
    // Time is up: claim the win (or, against too little to checkmate with, the draw) without making the player press anything. A game that is
    // already over on the board is left to the referee, who may be about to call it a draw.
    if (!clockOn || !active || !myColor || (myTurn && !timeDraw) || !keyReady || pending !== null || pendingMove || illegalAt !== null || game.isGameOver()) return;
    if (timeLeft > -CLAIM_AFTER) return;
    // A game key too low on gas to pay for the claim waits for its top-up (test network) or for the button,
    // which then claims from the main account, rather than failing the same way five times.
    if (!keyCanClaim) return;
    const c = claim.current.ply === history.length ? claim.current : (claim.current = { ply: history.length, tries: 0, next: 0 });
    if (c.tries >= CLAIM_TRIES || now < c.next) return;
    c.tries++;
    c.next = now + CLAIM_RETRY;
    void claimTimeout("all").then(() => refreshGame());
  };

  // Tap to move on the flat board: tap one of your pieces, then a highlighted square.
  const pickedTargets = picked ? boardTargets(picked) : [];

  function onSquareClick(square: Square) {
    setMarks([]);
    if (!canMove && !canPremove) return;
    const target = picked ? pickedTargets.find((t) => t.to === square) : undefined;
    if (picked && target) {
      if (target.promotion) return setPromotionTo(square);
      return handleMove(picked, square);
    }
    setPremove(null);
    const piece = ahead.get(square);
    setPicked(piece && piece.color === myColor && square !== picked ? square : null);
  }

  const premoveText = premove && `Premove: ${PIECE_NAMES[ahead.get(premove.from)?.type ?? "p"]} to ${premove.to}`;
  const lastMove = arenaHistory[arenaHistory.length - 1];
  const squareStyles: Record<string, CSSProperties> = {};
  if (lastMove) {
    squareStyles[lastMove.from] = { boxShadow: "inset 0 0 0 3px rgba(241, 233, 214, 0.45)" };
    squareStyles[lastMove.to] = { boxShadow: "inset 0 0 0 3px rgba(241, 233, 214, 0.9)" };
  }
  const shownGame = viewing && viewedFen ? new Chess(viewedFen) : ahead;
  const checked = shownGame.inCheck() ? kingSquare(shownGame, shownGame.turn()) : null;
  if (checked) squareStyles[checked] = { background: "radial-gradient(circle, rgba(255, 90, 69, 0.95) 25%, rgba(255, 90, 69, 0) 75%)" };
  for (const s of marks) squareStyles[s] = { ...squareStyles[s], boxShadow: "inset 0 0 0 4px var(--alert)" };
  if (premove) for (const s of [premove.from, premove.to]) squareStyles[s] = { backgroundColor: "rgba(209, 73, 59, 0.85)" };
  if (picked) squareStyles[picked] = { boxShadow: "inset 0 0 0 4px #ffc233" };
  for (const t of pickedTargets) {
    if (t.hidden) continue;
    squareStyles[t.to] = ahead.get(t.to)
      ? { background: "radial-gradient(circle, transparent 58%, rgba(255, 194, 51, 0.85) 60%)" }
      : { background: "radial-gradient(circle, rgba(255, 194, 51, 0.9) 18%, transparent 20%)" };
  }

  // Everything the flat board needs, shared by the 2D and split views.
  const boardProps = {
    id: `game-${gameId}`,
    position: viewedFen ?? pendingMove?.fen ?? game.fen(),
    boardOrientation: (orientation === "b" ? "black" : "white") as "white" | "black",
    animationDuration: 150,
    customArrowColor: "#ffc233",
    arePiecesDraggable: canMove || canPremove,
    isDraggablePiece: ({ piece }: { piece: string }) => piece[0] === myColor,
    onPieceDragBegin: (_: string, from: Square) => setPicked(from), // shows where it can go
    onPieceDrop: (from: Square, to: Square) => {
      if (!boardTargets(from).some((t) => t.to === to)) return false;
      handleMove(from, to);
      return canMove; // a premove leaves the piece where it is until it is played
    },
    // The library asks which piece to promote to. A premove always takes a queen.
    onPromotionCheck: (from: Square, to: Square, piece: string) =>
      !canPremove && piece[1] === "P" && (piece[0] === "w" ? from[1] === "7" && to[1] === "8" : from[1] === "2" && to[1] === "1") && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) <= 1,
    onSquareClick,
    onSquareRightClick: (square: Square) => {
      if (premove) return setPremove(null);
      setMarks((m) => (m.includes(square) ? m.filter((s) => s !== square) : [...m, square]));
    },
    showPromotionDialog: promotionTo !== null,
    promotionToSquare: promotionTo,
    onPromotionPieceSelect: (piece?: string, from?: Square, to?: Square) => {
      const source = from ?? picked;
      const target = to ?? promotionTo;
      setPicked(null);
      setPromotionTo(null);
      if (!piece || !source || !target) return false;
      void submitMove(source, target, piece[1].toLowerCase());
      return true;
    },
    customSquareStyles: squareStyles,
    customPieces: BOARD_PIECES,
    customDarkSquareStyle: { backgroundColor: "#44359a" },
    customLightSquareStyle: { backgroundColor: "#7a68ee" },
  };

  const captures = { w: [] as string[], b: [] as string[] };
  for (const m of history) if (m.captured) captures[m.color].push(m.captured);

  const drawOfferedByOpponent =
    active && info.drawOfferedBy !== ZERO_ADDRESS && !sameAddress(info.drawOfferedBy, address) && myColor !== null;
  const iOfferedDraw = active && sameAddress(info.drawOfferedBy, address);
  const myBalance = myColor === "w" ? info.whiteBalance : myColor === "b" ? info.blackBalance : 0n;
  const alreadyWithdrawn = myColor === "w" ? withdrawn?.[0] : myColor === "b" ? withdrawn?.[1] : true;
  const holdLeft = payoutAt !== undefined ? Number(payoutAt) - now : 0;
  const frozen = !!limits && limits.frozenUntil > now;
  const joinOverLimit = isCapped(limits) && info.stake > limits!.maxStake;
  // Not yet known (null) only waits; it never shows the "not offered here" message.
  const cannotStake = joinOverLimit || frozen || stakingAllowed === false;

  // The board already shows the result and the referee will settle it: nothing left to offer or resign.
  const settling = hasReferee && active && (illegalAt !== null || game.isCheckmate() || game.isDraw());
  let boardNotice: string | null = null;
  if (illegalAt !== null) {
    boardNotice = hasReferee
      ? `Move ${illegalAt + 1} is not a legal chess move. The referee is forfeiting the game for whoever played it.`
      : `Move ${illegalAt + 1} on-chain is not a legal chess move (modified client?). Ask the contract owner to arbitrate.`;
  } else if (active && game.isCheckmate()) {
    boardNotice = hasReferee
      ? `Checkmate${myColor ? (myColor === turn ? " - you lost" : " - you won") : ""}. The referee is settling the game...`
      : myColor === turn
        ? "Checkmate - you lost. Resign to settle the game."
        : myColor
          ? "Checkmate! Your opponent should resign; otherwise claim the win when their move timer runs out."
          : "Checkmate.";
  } else if (flagFell && !(myColor && keyReady)) {
    // Players with a ready board see who ran out of time, and the claim, in the dock below.
    boardNotice = myColor ? "Out of time. Unlock to see what happens next." : timeDraw ? "Out of time, but the other side has too little left to checkmate with: a draw." : "Out of time. The other side can now claim the win.";
  } else if (active && game.isDraw()) {
    boardNotice = hasReferee
      ? "Drawn by the rules of chess. The referee is settling the game..."
      : "The position is drawn by the rules of chess. Offer / accept a draw to settle.";
  }

  // What a shared link says, depending on where the game is.
  // A no-stake tournament game carries the contract's smallest stake; its tiny amounts are left off the page.
  const free = noStake(info.stake);
  const stakeText = free ? "no stake" : `${formatToken(info.stake)} ${TOKEN_SYMBOL}`;
  const sharePitch =
    info.status === Status.Open
      ? myColor === "w"
        ? `Play me at chess for ${stakeText} on Away Chess.${free ? "" : " Every piece you take pays."}`
        : `${label(info.white)} wants a ${stakeText} game of chess on Away Chess.${free ? "" : " Every piece you take pays."}`
      : info.status === Status.Active
        ? `${label(info.white)} v ${label(info.black)}, live for ${stakeText} on Away Chess.${free ? "" : " Every capture pays."}`
        : info.result === Result.Draw
          ? `${label(info.white)} and ${label(info.black)} drew a ${stakeText} game on Away Chess.`
          : `${label(info.result === Result.WhiteWins ? info.white : info.black)} beat ${label(info.result === Result.WhiteWins ? info.black : info.white)} for ${stakeText} on Away Chess. See how.`;

  const resultText =
    info.result === Result.Draw ? "Draw" : info.result === Result.WhiteWins ? "White wins" : "Black wins";

  const total = info.whiteBalance + info.blackBalance;
  const bullShare = total > 0n ? Number((info.whiteBalance * 1000n) / total) / 10 : 50;
  const statusLine =
    info.status === Status.Finished
      ? `Finished - ${resultText}`
      : active
        ? `${turn === "w" ? "White" : "Black"} to move`
        : Status[info.status];

  const plate = (color: "w" | "b") => {
    const bull = color === "w";
    const addr = waitingAsBlack ? (bull ? ZERO_ADDRESS : info.white) : bull ? info.white : info.black;
    const balance = bull ? info.whiteBalance : info.blackBalance;
    const onMove = active && turn === color;
    return (
      <div className={`flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 ${bull ? "" : "flex-row-reverse text-right"} ${onMove ? "on-move" : ""}`}>
        <PieceIcon kind="k" color={color} className="h-9 w-9 shrink-0" />
        <div className="min-w-0">
          <div className="soft truncate text-xs">
            {bull ? "White" : "Black"} &middot; {addr === ZERO_ADDRESS ? "waiting..." : label(addr)}
            {myColor === color ? " (you)" : ""}
            {addr !== ZERO_ADDRESS && <Rated rating={ratingOf(addr)} />}
          </div>
          {!free && (
            <div className="amount text-lg leading-tight">
              {formatToken(balance)} <span className="text-xs font-medium">{TOKEN_SYMBOL}</span>
            </div>
          )}
          {clockOn && info.status !== Status.Open && (
            <div className="text-sm font-bold" style={onMove && clockLeft[color] < 20 ? { color: "var(--alert)" } : undefined}>
              {formatClock(clockLeft[color])}
            </div>
          )}
        </div>
      </div>
    );
  };

  /** Claim on time: from the game key, with no prompt, when it can pay the gas; otherwise from the main account, with the passkey. */
  function claimTimeout(quiet?: "all") {
    const call = { ...chessContract, functionName: "claimTimeout", args: [gameId] } as const;
    if (keyCanClaim) return sendGame("Claim timeout win", call, quiet);
    return sendMoney(timeDraw ? "Settle the draw" : "Claim win on timeout", () => [call]);
  }

  /** Call off a game whose first move didn't come in time: from the game key when it can pay, else the passkey. */
  function abortGame() {
    const call = { ...chessContract, functionName: "abortGame", args: [gameId] } as const;
    if (keyReady && keyCanClaim) return sendGame("Call off the game", call);
    return sendMoney("Call off the game", () => [call]);
  }

  const moneyCall = (label: string, functionName: string) =>
    sendMoney(label, () => [{ ...chessContract, functionName, args: [gameId] }]);
  const topUpCall = (label: string) =>
    sendMoney(label, async (id) => [
      { ...chessContract, functionName: "setGameKey", args: [gameId, id.gameKey], value: await gameKeyTopUp(id.gameKey) },
    ]);
  const hasAccount = !!address || account.returning;

  // An open game the opponent created after this one, for the same stake: their rematch offer.
  const rematch =
    laterIds
      .map((id, i) => {
        const r = laterGames?.[i];
        return r?.status === "success" ? { id, ...toGameInfo(r.result) } : null;
      })
      .find((g) => g !== null && g.status === Status.Open && sameAddress(g.white, opponent) && g.stake === info.stake) ?? null;

  // Round so small layout shifts (a status line wrapping) don't re-frame the camera.
  const insets = focus ? { top: 0, bottom: 0 } : { top: Math.ceil(topSize.height / 24) * 24, bottom: Math.ceil(bottomSize.height / 24) * 24 };
  const boardWidth = Math.max(Math.floor(Math.min(midSize.width, midSize.height)) - 16, 0);
  // Side by side needs a wide space: two squares and a gap. Otherwise fall back to 3D (phones in portrait).
  const splitWidth = Math.max(Math.floor(Math.min((midSize.width - 36) / 2, midSize.height - 8)), 0);
  const splitFits = midSize.width === 0 || splitWidth >= 260;
  const wanted: ViewMode = myColor === null ? (views.watch ?? "3d") : (views.play ?? (views.phone ? "2d" : "3d"));
  const mode: ViewMode = wanted === "split" && !splitFits ? "3d" : wanted;
  soundless.current = mode !== "2d" || viewing;
  // The one-line dock is only used mid-game when nothing needs the player's attention.
  const needsAttention =
    !(active && myColor && keyReady) || boardNotice !== null || lowMoveGas || drawOfferedByOpponent || flagFell || firstMoveLate;
  const slimDock = !dockOpen && !needsAttention;
  needsYou.current = boardNotice !== null || drawOfferedByOpponent || flagFell || firstMoveLate || !active;

  return (
    <div className="fixed inset-0 z-10 flex flex-col overflow-hidden bg-[var(--field-deep)]">
      <UsernameGate hold={active && myColor !== null} />
      {mode === "3d" && (
        <Arena3D
          immersive
          insets={insets}
          set={pieceSet}
          pawnLook={Number(gameId % 1000n)}
          onSetChange={focus ? undefined : setPieceSet}
          history={arenaHistory}
          orientation={orientation}
          movable={canMove || canPremove ? myColor : null}
          legalTargets={boardTargets}
          onMove={handleMove}
          premove={premove}
          onPremoveCancel={() => setPremove(null)}
          captureLabel={free ? undefined : (kind: PieceSymbol) => `+${formatToken(pieceValue(kind))} ${TOKEN_SYMBOL}`}
        />
      )}

      {focus && (
        <>
          {clockOn && active && (
            <div className="slab pointer-events-none hud-corner absolute left-3 z-20 px-3 py-1.5 text-sm font-bold">
              <span className={turn === "w" ? "" : "soft"}>{formatClock(clockLeft.w)}</span>
              <span className="soft"> · </span>
              <span className={turn === "b" ? "" : "soft"}>{formatClock(clockLeft.b)}</span>
            </div>
          )}
          <button className="ghost hud-corner absolute right-3 z-20" aria-label="Exit focus" onClick={() => setFocus(false)}>
            <Icon name="fullscreen" />
          </button>
        </>
      )}

      {/* Top HUD: navigation, view controls and the scoreboard. Only the controls catch clicks. */}
      {!focus && (
      <div ref={setTopEl} className="hud-top pointer-events-none relative z-10 flex flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <button className="ghost pointer-events-auto" onClick={onExit} aria-label={tournament !== null ? "Back to the tournament" : "Back to the yard"}>
            <Icon name="back" /> <span className="hidden sm:inline">{tournament !== null ? "Tournament" : "Yard"}</span>
          </button>
          <div className="topbar pointer-events-auto flex gap-2">
            <button
              className="ghost"
              aria-label={compact ? "Expand HUD" : "Minimize HUD"}
              title={compact ? "Show details" : "Minimize for more board"}
              onClick={() => setCompact(!compact)}
            >
              <Icon name={compact ? "down" : "up"} />
            </button>
            {(["3d", "2d", "split"] as const).map((v) => (
                <button
                  key={v}
                  className={`ghost ${v === "split" ? "hidden sm:inline-flex" : ""}`}
                  aria-pressed={mode === v}
                  title={v === "split" ? "2D and 3D side by side" : `${v.toUpperCase()} board`}
                  onClick={() => chooseView(v, myColor === null)}
                >
                  {v === "split" ? "Split" : v.toUpperCase()}
                </button>
            ))}
            <button
              className="ghost"
              aria-label={musicOn ? "Music off" : "Music on"}
              aria-pressed={musicOn}
              title={musicOn ? "Music is on. Tap to turn it off; hold for the next song." : "Music is off. Tap to turn it on."}
              onClick={() => {
                setMusicChoice(!musicOn);
                try {
                  localStorage.setItem("degenchess.music", musicOn ? "off" : "on");
                } catch {}
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                nextTrack();
              }}
            >
              <Icon name={musicOn ? "musicOn" : "musicOff"} />
            </button>
            <button
              className="ghost"
              aria-label={muted ? "Unmute" : "Mute"}
              title="All sound: music, voices and effects"
              onClick={() => {
                setMuted(!muted);
                setMutedState(!muted);
              }}
            >
              <Icon name={muted ? "soundOff" : "soundOn"} />
            </button>
            <button className="ghost" aria-label="Focus" title="Just the board" onClick={() => setFocus(true)}>
              <Icon name="fullscreen" />
            </button>
            {unlocked && (
              <button className="ghost" aria-label="Lock" title="Wipe the game key from this tab" onClick={account.lock}>
                <Icon name="lock" />
              </button>
            )}
          </div>
        </div>

        <section className="slab pointer-events-auto mx-auto w-full max-w-2xl px-3 py-2">
          {compact ? (
            <div className="flex items-center gap-2 text-sm font-bold">
              <span className={`flex items-center gap-1.5 ${active && turn === "w" ? "on-move" : ""}`}>
                <PieceIcon kind="k" color="w" className="h-6 w-6" />
                {!free && <span className="amount">{formatToken(info.whiteBalance)}</span>}
                {myColor === "w" ? " (you)" : ""}
                {clockOn && active ? ` ${formatClock(clockLeft.w)}` : ""}
              </span>
              <div className="split flex-1">
                <div style={{ transform: `scaleX(${bullShare / 100})` }} />
              </div>
              <span className={`flex items-center gap-1.5 ${active && turn === "b" ? "on-move" : ""}`}>
                {clockOn && active ? `${formatClock(clockLeft.b)} ` : ""}
                {myColor === "b" ? "(you) " : ""}
                {!free && <span className="amount">{formatToken(info.blackBalance)}</span>}
                <PieceIcon kind="k" color="b" className="h-6 w-6" />
              </span>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                {plate("w")}
                <div className="shrink-0 px-1 text-center text-[11px] leading-tight opacity-75">
                  <div>Game #{gameId.toString()}</div>
                  <div>{free ? "No stake" : `${formatToken(info.stake)} each`}</div>
                </div>
                {plate("b")}
              </div>
              <div className="split mt-2">
                <div style={{ transform: `scaleX(${bullShare / 100})` }} />
              </div>
            </>
          )}
          <p className="mt-1 text-center text-xs">
            <span className="font-bold">{statusLine}</span>
            {active && (
              <span className="soft">
                {" "}
                &middot; ply {history.length + 1}
                {opening
                  ? " · the clocks start after both first moves"
                  : clockOn
                  ? timeLeft <= 0
                    ? " · out of time"
                    : ` · +${clockIncrement}s per move`
                  : ` · ${timeLeft > 0 ? `${formatDuration(timeLeft)} left` : "move timer expired"}`}
              </span>
            )}
            {active && watchers > 0 && (
              <span className="soft ml-2 inline-flex items-center gap-1 align-middle" title="People watching this game">
                <Icon name="eye" size={14} /> {watchers} watching
              </span>
            )}
          </p>
        </section>
      </div>
      )}

      {/* The board's space. In 3D it is empty (the arena shows through); in 2D it holds the flat board. */}

      <div ref={setMidEl} className={`relative z-10 min-h-0 flex-1 ${mode === "3d" ? "pointer-events-none" : ""}`}>
        {mode === "2d" && boardWidth > 0 && (
          <div className="flex h-full items-center justify-center">
            {/* The board measures its container; passing boardWidth directly breaks its drag-and-drop setup. */}
            <div style={{ width: boardWidth }}>
              <Chessboard {...boardProps} />
            </div>
          </div>
        )}
        {mode === "split" && splitWidth > 0 && (
          <div className="flex h-full items-center justify-center gap-3 px-3">
            <div className="shrink-0" style={{ width: splitWidth }}>
              <Chessboard {...boardProps} />
            </div>
            <div className="shrink-0" style={{ width: splitWidth, height: splitWidth }}>
              <Arena3D
                fill
                set={pieceSet}
                pawnLook={Number(gameId % 1000n)}
                history={arenaHistory}
                orientation={orientation}
                movable={canMove || canPremove ? myColor : null}
                legalTargets={boardTargets}
                onMove={handleMove}
                premove={premove}
                onPremoveCancel={() => setPremove(null)}
                captureLabel={free ? undefined : (kind: PieceSymbol) => `+${formatToken(pieceValue(kind))} ${TOKEN_SYMBOL}`}
              />
            </div>
          </div>
        )}
      </div>

      {/* Bottom dock: what you can do right now. */}
      {!focus && (
      <div ref={setBottomEl} className="hud-bottom pointer-events-none relative z-10 p-3">
        {slimDock ? (
          <div className="slab pointer-events-auto mx-auto flex w-full max-w-2xl items-center gap-2 px-3 py-2">
            <button className="ghost !min-w-[40px] !px-0" aria-label="Previous move" disabled={(viewPly ?? history.length) === 0} onClick={() => step((viewPly ?? history.length) - 1)}>
              <Icon name="prev" size={18} />
            </button>
            <p className="min-w-0 flex-1 truncate text-center text-sm">
              {viewing
                ? `Move ${viewPly} of ${history.length}${viewPly! > 0 ? ` · ${history[viewPly! - 1].san}` : ""}`
                : premoveText
                  ? premoveText
                : pending
                  ? `${pending}...`
                  : opening
                    ? myTurn
                      ? `Your first move: ${formatDuration(firstMoveLeft)} left`
                      : `${label(opponent)} has ${formatDuration(firstMoveLeft)} for their first move`
                    : `${myTurn ? "Your move" : `Waiting for ${label(opponent)}`}${lastMove ? ` · last ${lastMove.san}` : ""}`}
            </p>
            {premove ? (
              <button className="ghost" onClick={() => setPremove(null)}>
                Cancel
              </button>
            ) : (
              <button className="ghost !min-w-[40px] !px-0" aria-label="Next move" disabled={!viewing} onClick={() => step((viewPly ?? history.length) + 1)}>
                <Icon name="next" size={18} />
              </button>
            )}
            <button className="ghost" aria-label="Open panel" title="Offer a draw, resign, the moves" onClick={() => setDockOpen(true)}>
              <Icon name="more" />
            </button>
          </div>
        ) : (
        <div className="slab pointer-events-auto mx-auto flex w-full max-w-2xl flex-col gap-2 p-3">
          {/* Back down to one line, for more board (only when nothing here needs the player). */}
          {!needsAttention && (
            <button className="-mt-1 mx-auto flex h-6 w-16 items-center justify-center rounded-[3px] soft" aria-label="Shrink panel" title="Shrink" onClick={() => setDockOpen(false)}>
              <Icon name="down" size={18} />
            </button>
          )}
          {boardNotice && <p className="text-sm font-bold">{boardNotice}</p>}

          {/* Going through the moves: a finished game from start to end, a live one back in time. */}
          {history.length > 0 && info.status !== Status.Open && (
            <div className="flex items-center gap-1.5">
              <button className="ghost !min-w-[40px] !px-0" aria-label="First move" disabled={(viewPly ?? history.length) === 0} onClick={() => step(0)}>
                <Icon name="first" size={18} />
              </button>
              <button className="ghost !min-w-[40px] !px-0" aria-label="Previous move" disabled={(viewPly ?? history.length) === 0} onClick={() => step((viewPly ?? history.length) - 1)}>
                <Icon name="prev" size={18} />
              </button>
              <p className="min-w-0 flex-1 truncate text-center text-sm">
                {viewing ? (
                  <>
                    Move {viewPly} of {history.length}
                    {viewPly! > 0 && <span className="soft"> · {history[viewPly! - 1].san}</span>}
                  </>
                ) : (
                  <span className="soft">
                    {history.length} moves{lastMove ? ` · last ${lastMove.san}` : ""}
                  </span>
                )}
              </p>
              <button className="ghost !min-w-[40px] !px-0" aria-label="Next move" disabled={!viewing} onClick={() => step((viewPly ?? history.length) + 1)}>
                <Icon name="next" size={18} />
              </button>
              <button className="ghost !min-w-[40px] !px-0" aria-label="Last move" disabled={!viewing} onClick={() => step(history.length)}>
                <Icon name="last" size={18} />
              </button>
              <button className="ghost !min-w-[40px] !px-0" aria-label="Flip the board" title="Flip the board" onClick={() => setFlipped(!flipped)}>
                <Icon name="flip" size={18} />
              </button>
              {viewing && active && (
                <button className="act act--sm act--bone" onClick={() => step(history.length)}>
                  Live
                </button>
              )}
            </div>
          )}

          {history.length > 0 && info.status !== Status.Open && <MoveList history={history} shown={viewPly ?? history.length} onSelect={step} />}

          {/* What each side has taken: the pieces themselves, and what they were worth. */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            {(["w", "b"] as const).map((c) => (
              <div key={c} className={`flex min-w-0 flex-col gap-0.5 ${c === "b" ? "items-end text-right" : ""}`}>
                <span>
                  <span className="soft">{c === "w" ? "White" : "Black"} took</span>{" "}
                  {!free && (
                    <span className="amount">
                      +{formatToken(captures[c].reduce((sum, p) => sum + pieceValue(p), 0n))} {TOKEN_SYMBOL}
                    </span>
                  )}
                </span>
                {captures[c].length > 0 && (
                  <span className={`flex min-w-0 flex-wrap ${c === "b" ? "justify-end" : ""}`}>
                    {captures[c].map((p, i) => (
                      <span key={i} className="taken">
                        <PieceIcon kind={p as PieceSymbol} color={c === "w" ? "b" : "w"} className="h-full w-full" />
                      </span>
                    ))}
                  </span>
                )}
              </div>
            ))}
          </div>

          {info.status === Status.Open && myColor === "w" && (
            <>
              <p className="text-sm">
                Waiting for an opponent.{" "}
                <Info about="waiting">
                  Send them the link: they can sit down in one tap. Cancel & Refund gives your stake back while nobody has joined.
                </Info>
              </p>
              <NotifyMe topic="games" ask="Notify me when someone sits down" on="We'll tell you when someone sits down." />
              <ShareButton gameId={gameId} text={sharePitch} label="Share invite link" className="act act--bone w-full" />
              <button className="ghost" disabled={pending !== null} onClick={() => moneyCall("Cancel game", "cancelGame")}>
                {pending ?? "Cancel & Refund"}
              </button>
            </>
          )}

          {info.status === Status.Open && myColor === null && notMySeat && (
            <p className="text-sm">
              This is a tournament game in <span className="font-bold">{seat!.name}</span>, waiting for {seatNames}. Nobody else can sit down here; you can
              watch once it starts.
            </p>
          )}
          {info.status === Status.Open && myColor === null && !notMySeat && !hasAccount && (
            <p className="text-sm">
              This board is waiting for an opponent. Press Play now to sit down{" "}
              {["as Black", "as White", "(a coin flip picks the sides)"][Number(creatorSide ?? 0)] ?? "as Black"}.
            </p>
          )}
          {info.status === Status.Open && myColor === null && !notMySeat && hasAccount && cannotStake && (
            <p className="text-sm" style={{ color: "var(--alert)" }}>
              {stakingAllowed === false
                ? REGION_MESSAGE
                : frozen
                ? `Your account is paused for a fair-play review. It reopens in ${formatWait(limits!.frozenUntil - now)}.`
                : `This board's stake is above your limit of ${formatToken(limits!.maxStake)} ${TOKEN_SYMBOL}. Limits rise as you play.`}
            </p>
          )}
          {info.status === Status.Open && myColor === null && !notMySeat && hasAccount && !cannotStake && (
            <button
              className="act"
              disabled={!hasAccount || pending !== null || stakingAllowed !== true}
              onClick={() =>
                sendMoney(free ? "Join" : `Stake ${formatToken(info.stake)} ${TOKEN_SYMBOL} & join`, async (id) =>
                  withApproval(id.address, info.stake, {
                    ...chessContract,
                    functionName: "joinGame",
                    args: [gameId, id.gameKey],
                    value: await gameKeyTopUp(id.gameKey),
                  })
                )
              }
            >
              {pending ??
                `${["Join as Black", "Join as White", "Join, coin flip for sides"][Number(creatorSide ?? 0)] ?? "Join as Black"}${free ? "" : ` (${formatToken(info.stake)} ${TOKEN_SYMBOL})`}`}
            </button>
          )}
          {info.status === Status.Open && myColor === null && !notMySeat && gameFee !== undefined && (
            <p className="soft text-xs">A won game pays a {formatBps(gameFee)} fee on the pot. Draws are free.</p>
          )}

          {active && myColor && !unlocked && (
            <button className="act" disabled={pending !== null} onClick={() => void account.unlock()}>
              Unlock with passkey to keep playing
            </button>
          )}
          {active && myColor && unlocked && !keyReady && gameKey && (
            <button className="act" disabled={pending !== null} onClick={() => topUpCall("Enable prompt-free moves")}>
              Enable prompt-free moves on this device
            </button>
          )}

          {active && myColor && keyReady && (
            <>
              {!IS_MAINNET && gameKey && <AutoTopUp gameId={gameId} gameKey={gameKey} gas={keyGas?.value} onFunded={() => void refetchKeyGas()} />}
              {lowMoveGas && (
                <button className="act" disabled={pending !== null} onClick={() => topUpCall("Top up move gas")}>
                  Move gas is running low - top up
                </button>
              )}
              {drawOfferedByOpponent && !settling && (
                <button
                  className="act"
                  disabled={pending !== null}
                  onClick={() => sendGame("Accept draw", { ...chessContract, functionName: "acceptDraw", args: [gameId] })}
                >
                  Accept draw offer
                </button>
              )}
              {opening && myColor && firstMoveLeft > 0 && (
                <p className="text-center text-sm">
                  {myTurn ? `Your first move: ${formatDuration(firstMoveLeft)} left.` : `${label(opponent)} has ${formatDuration(firstMoveLeft)} for their first move.`}{" "}
                  <Info about="first moves">
                    The clocks start once both players have moved. If a first move doesn&apos;t come within{" "}
                    {formatDuration(Number(firstMoveTime))}, either player can call the game off and both stakes go back.
                  </Info>
                </p>
              )}
              {firstMoveLate && (
                <div className="text-center">
                  <p className="text-sm">{myTurn ? "You didn't make your first move in time. You can still move, or call it off." : `${label(opponent)} hasn't made their first move.`}</p>
                  <button className="act mt-2" disabled={pending !== null} onClick={() => void abortGame().then(() => refreshGame())}>
                    {pending ?? "Call it off & refund both"}
                  </button>
                </div>
              )}
              {flagFell && (
                <div className="text-center">
                  <p className="text-lg font-bold">{timeDraw ? "Out of time: a draw" : myTurn ? "You ran out of time" : `${label(opponent)} ran out of time`}</p>
                  <p className="soft text-sm">
                    {timeDraw
                      ? `${myTurn ? label(opponent) : "You"} ${myTurn ? "has" : "have"} too little left to checkmate with, so nobody wins on time.`
                      : myTurn ? `${label(opponent)} wins on time.` : "Claiming the win for you. If nothing happens, press the button."}
                  </p>
                </div>
              )}
              {flagFell && (!myTurn || timeDraw) && (
                <button
                  className="act"
                  disabled={pending !== null}
                  onClick={() => void claimTimeout().then(() => refreshGame())}
                >
                  {timeDraw ? "Settle the draw" : "Claim win on timeout"}
                </button>
              )}
              {!flagFell && !settling && resignAsk && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Resign this game?">
                <p className="min-w-0 flex-1 text-sm font-bold">Resign? You lose this game.</p>
                <button className="ghost" autoFocus onClick={() => setResignAsk(false)}>
                  Keep playing
                </button>
                <button
                  className="act act--sm danger"
                  disabled={pending !== null}
                  onClick={() => {
                    setResignAsk(false);
                    void moneyCall("Resign", "resign");
                  }}
                >
                  Yes, resign
                </button>
              </div>
              )}
              {!flagFell && !resignAsk && (
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 soft truncate text-sm">
                  {settling
                    ? "The referee is settling the game..."
                    : premoveText
                    ? premoveText
                    : pending
                    ? `${pending}...`
                    : myTurn
                      ? "Your move - tap a piece."
                      : `Waiting for ${label(opponent)} to move...`}
                </p>
                <ShareButton gameId={gameId} text={sharePitch} />
                {!settling && (
                  <>
                    <button
                      className="ghost"
                      disabled={pending !== null || iOfferedDraw}
                      onClick={() => sendGame("Offer draw", { ...chessContract, functionName: "offerDraw", args: [gameId] })}
                    >
                      {iOfferedDraw ? "Draw offered" : "Offer draw"}
                    </button>
                    {/* Asked first, then confirmed with the passkey: resigning settles money. */}
                    <button className="act act--sm danger" disabled={pending !== null} onClick={() => setResignAsk(true)}>
                      Resign
                    </button>
                  </>
                )}
              </div>
              )}
            </>
          )}

          {info.status === Status.Finished && (
            <>
              <p className="text-center text-lg font-bold">
                {resultText}{" "}
                <Info about="the payouts">
                  {info.result === Result.Draw ? "The amounts above are the final payouts. Draws are free." : `The amounts above are the final payouts, after the ${formatBps(gameFee)} fee.`}
                </Info>
              </p>
              <GameReview history={history} />
              <ShareButton gameId={gameId} text={sharePitch} label="Share this game" className="ghost w-full" />
              {/* A no-stake game leaves dust worth less than the gas to withdraw it: no button. */}
              {myColor && !free && (
                <button
                  className="act"
                  disabled={pending !== null || alreadyWithdrawn || myBalance === 0n || holdLeft > 0}
                  onClick={() => moneyCall("Withdraw", "withdraw")}
                >
                  {alreadyWithdrawn
                    ? "Withdrawn"
                    : myBalance === 0n
                      ? "Nothing to withdraw"
                      : holdLeft > 0
                        ? `${formatToken(myBalance)} ${TOKEN_SYMBOL} unlocks in ${formatWait(holdLeft)}`
                        : `Withdraw ${formatToken(myBalance)} ${TOKEN_SYMBOL}`}
                </button>
              )}
              {myColor && !free && !alreadyWithdrawn && myBalance > 0n && holdLeft > 0 && (
                <p className="soft text-center text-xs">
                  {frozen ? (
                    "Your account is paused while a game is reviewed. It reopens automatically."
                  ) : (
                    <>
                      Fair-play check{" "}
                      <Info about="the wait">Winnings from newer accounts wait a short fair-play check before they can leave. The wait shrinks as you play.</Info>
                    </>
                  )}
                </p>
              )}
              {myColor &&
                tournament === null &&
                (rematch ? (
                  <button className="act" onClick={() => onOpenGame(rematch.id)}>
                    {label(opponent)} wants a rematch &rarr; game #{rematch.id.toString()}
                  </button>
                ) : (
                  <button
                    className="ghost"
                    disabled={pending !== null}
                    onClick={async () => {
                      const receipt = await sendMoney(`Rematch for ${formatToken(info.stake)} ${TOKEN_SYMBOL}`, async (id) =>
                        withApproval(id.address, info.stake, {
                          ...chessContract,
                          // A rematch swaps colours, as over the board.
                          functionName: "createGameAs",
                          args: [info.stake, id.gameKey, clockBase, clockIncrement, myColor === "w" ? 1 : 0],
                          value: await gameKeyTopUp(id.gameKey),
                        })
                      );
                      const created =
                        receipt && parseEventLogs({ abi: degenChessAbi, logs: receipt.logs, eventName: "GameCreated" })[0];
                      if (created) onOpenGame(created.args.gameId);
                    }}
                  >
                    Rematch ({formatToken(info.stake)} {TOKEN_SYMBOL}, you play {myColor === "w" ? "Black" : "White"})
                  </button>
                ))}
              <FeedbackLink className="link mx-auto text-sm">How was that? Send feedback</FeedbackLink>
              {myColor && history.length >= 2 && <ReportGame gameId={gameId} />}
            </>
          )}

          {/* Opened from a shared link or on a fresh device: sign in right here. */}
          {!address && (
            <div className="flex justify-center">
              <AccountBar />
            </div>
          )}

          {info.status === Status.Cancelled && (
            <p className="text-sm">
              {info.black === ZERO_ADDRESS ? "This game was cancelled and refunded." : "Called off: a first move didn't come in time. Both stakes went back."}
            </p>
          )}
          {myColor === null && info.status === Status.Active && (
            <div className="flex items-center gap-2">
              <p className="soft min-w-0 flex-1 text-sm">You are spectating.</p>
              <ShareButton gameId={gameId} text={sharePitch} label="Share" className="ghost" />
            </div>
          )}
          {myColor === null && info.status === Status.Open && <ShareButton gameId={gameId} text={sharePitch} label="Share this board" className="ghost w-full" />}
        </div>
        )}
      </div>
      )}
    </div>
  );
}

const AUTO_TOP_UP = parseEther("0.1"); // about 13 moves left: plenty of time before moves stop

/**
 * Test network: when this player's game key runs low mid-game, the faucet tops it up. No passkey and no
 * button, so a long game never stops for gas. (On mainnet the player tops up with the button.)
 */
function AutoTopUp({ gameId, gameKey, gas, onFunded }: { gameId: bigint; gameKey: `0x${string}`; gas: bigint | undefined; onFunded: () => void }) {
  const asked = useRef(0);
  useEffect(() => {
    if (gas === undefined || gas >= AUTO_TOP_UP || Date.now() - asked.current < 60_000) return;
    asked.current = Date.now();
    fetch("/api/drip", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ gameKey, gameId: gameId.toString() }) })
      .then(async (res) => {
        if (!res.ok) return;
        if ((await res.json()).funded) setTimeout(onFunded, 1500); // the new MON is spendable a few blocks later
      })
      .catch(() => {});
  }, [gas, gameId, gameKey, onFunded]);
  return null;
}
