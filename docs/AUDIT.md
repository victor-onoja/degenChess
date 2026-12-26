# Away Chess: security review brief

Thanks for looking at this. This page tells you what to review, what the contract is meant to guarantee, and what we already know is weak, so you can spend your time on what we don't know.

**Changes since the commit you were sent** (`2c94b15`) are listed in `docs/AUDIT-LOG.md`.

## Start here: the pre-mainnet audit (December 2026)

We are launching on Monad mainnet with USDC, capped: $10 a game for new accounts and 5,000 USDC in the contract at
most. These are the contracts that go live, at v12. Solidity 0.8.24, optimizer 200 runs, OpenZeppelin 5.6, no proxies.

| Contract | Lines of code | Holds money |
| --- | --- | --- |
| `contracts/DegenChess.sol` | 754 | Yes: stakes, payouts, fees |
| `contracts/Tournaments.sol` | 377 | Yes: entry fees and prizes |
| `contracts/PlayerNames.sol` | 29 | No |

**Not in this audit:** `ChessReferee.sol` and `ChessRatings.sol`. Neither is deployed at launch. On mainnet the
`arbiter` is our own referee server's address, which calls `arbitrate` directly; the owner is a 2-of-3 Safe.

**What matters most to us**, in order: money leaving that shouldn't; money stuck; a payout blocked or changed by
someone outside the game; what the `arbiter`, `riskOperator` or `owner` key could do if stolen. Versions 9 to 12
(trust tiers, freezes, penalties, player limits, the total cap, held prizes, fees, the draw on time) have **never been reviewed**
and deserve the most time: their questions are at the end of this page. Earlier sections describe v8 where they
mention a fixed 2.5% fee; the fee is now set by the owner, at most 20%, and fixed into each game.

`npm install && npm test` runs 66 contract tests.

## Full scope and background

| In scope | Where | Notes |
| --- | --- | --- |
| Game contract | `contracts/DegenChess.sol` (Solidity 0.8.24, OpenZeppelin 5) | The only contract that holds funds |
| Referee | `contracts/ChessReferee.sol`, `cre/referee/` | Receives verdicts from a Chainlink CRE workflow and calls `arbitrate` |
| Usernames | `contracts/PlayerNames.sol` | Holds no funds |
| Tournaments | `contracts/Tournaments.sol` | **Holds funds when a tournament has an entry fee.** Entry fees form a pot; `record` reads finished games from `DegenChess` (stake, both players joined, created after the start, first game per pair); `settle` pays the pot by points (winner takes all, or 50/30/20, ties sharing places) once every pairing is recorded or the deadline passes. Since v11 it has an owner, who can set a house cut (at most 20%, fixed per tournament) and withdraw it, and nothing else. `leave` and `cancel` refund before the start |
| Key handling in the browser | `src/lib/mera.ts`, `src/lib/account.tsx` | Passkey-derived keys, signing sessions |
| Faucet | `src/pages/api/drip.ts` | Testnet only |
| Audience count | `src/pages/api/watch.ts` | In-memory head-count of spectators; anyone can inflate it, nothing depends on it |
| Notifications | `src/pages/api/push.ts`, `src/lib/push.ts`, `src/lib/pushShared.ts`, `public/sw.js`, `tools/notify/` | Push sign-ups in Upstash Redis, each signed by the account's money key; only the four browser push services are accepted as push addresses (checked on sign-up and again before sending, against SSRF from the server). Holds no money and signs no transactions |

Out of scope: `contracts/test/MockUSD.sol` (a test token anyone can mint), the 3D rendering code.

Deployed on Monad testnet (chain 10143): Away Chess v13 `0xa3790971d95e56dab96ef2d853e93b27f5f369b7`, ChessReferee `0xe165e05a282bc98c223b7e40a377171e979b2870`, Tournaments `0x9747bffe7d7a8d46efdeb57926a563a514de8c05` (v12, the audited commit, was `0x440df7e63f815ce59fc8691070a247f334a5df50`; v13 adds the first-move rule in docs/AUDIT-LOG.md; the reviewed v8 was `0x2e44f61ea3616a1b1ff5393ddccdb2fac58b2f00`; v9 and v10 add the trust layer and responsible-play limits, v11 fees, and v12 the draw on time, all below), stake token (MockUSD, 6 decimals) `0xfbf011ba1f7d08651181b5eebabb7048596de9de`.

Browser tests: `tools/e2e/passkey-game.mjs` (sign-up, staking, prompt-free moves, the stateless restore, resign, withdraw, rematch) `tools/e2e/core-flows.mjs` (cancel, tap-to-move, promotion, spectating, draw, win on time), `premoves.mjs`, `time-draw.mjs` (the draw on time), `account-flows.mjs` (usernames, sending money), `community.mjs` (a prize-pot tournament from creation to payout), `sandbox.mjs` and `test-plan.mjs` (every step of the manual script, including creator-plays-Black and coin-flip seating with game keys). A manual script with expected payouts for each settlement path is in `docs/TEST-PLAN.md`.

Run the tests with `npm install && npm test` (66 contract tests, including random legal games cross-checked against chess.js) and `cd cre/referee && bun install && node --test judge.test.ts` (the referee's judging logic).

## What the contract does

Two players each escrow the same ERC-20 stake. Every move is a transaction. The contract keeps the board in one `uint256` (4 bits per square) so it can see captures, and each capture moves that piece's value from the victim's balance to the capturer's. Piece weights are pawn 1, knight 3, bishop 3, rook 5, queen 9; a side's 15 non-king pieces sum to 39, so they are worth exactly one stake.

When the game ends, the winner takes the loser's balance except what the loser gained through captures. A draw leaves the capture-adjusted balances as they are and charges no fee. When a game is won, a fee on the pot (set by the owner, at most 20%, fixed into the game when it is created; 5% at launch) accrues to the owner, less referral shares: each player can record a referrer once (`setReferrer`), who is credited 20% of that player's half of the fee (`referralEarnings`, pulled with `withdrawReferralEarnings`). Players withdraw their own payout.

A game ends by `resign`, `acceptDraw`, `claimTimeout` (the player not on move, once the other's clock or `moveTimeout` has run out; a draw if they have too little left to checkmate with, and then either player can call it), or `arbitrate` (the owner, or the registered `arbiter`).

**The referee.** The `arbiter` is `ChessReferee`, the consumer contract of a Chainlink CRE workflow (`cre/README.md`). The workflow fires on every `MoveMade`, replays the game with chess.js and, if the game is over or a move was illegal, sends a signed verdict through the Chainlink forwarder. Checkmate and rule draws settle normally; an illegal move is settled with `forfeit = true`, so the cheater keeps nothing.

**Game keys.** Each player can register a second address per game. It may call `makeMove`, `offerDraw`, `acceptDraw` and `claimTimeout` for them. It may never call `resign`, `cancelGame`, `withdraw` or `setGameKey`. MON sent with `createGame`, `joinGame` or `setGameKey` is forwarded to the key for gas.

## Properties we want to hold

1. **Solvency.** The contract's token balance always covers every unfinished game's two balances plus every finished game's unwithdrawn payouts. Nothing can be withdrawn twice.
2. **Conservation.** Within a game, `whiteBalance + blackBalance` equals twice the stake until settlement, and equals the pot minus the fee after it.
3. **No stuck funds.** Every game that starts can reach `Finished` or `Cancelled`, and every payout can be withdrawn. (The previous contract failed this: its `endGame` underflowed.)
4. **Authority.** Only the player on move, or their game key, can move. A game key can never cause a token transfer or change who is paid. Nobody outside the game can affect it, except the owner through `arbitrate`.
5. **Board tracking** matches real chess for every *legal* move, including en passant, castling and promotion.

## Known weaknesses

These are deliberate trade-offs or open problems. We'd value your view on how bad each is and what the cheapest sound fix would be.

1. **Moves are not checked for legality on-chain; the referee is what punishes them.** The contract checks turn order, that you move your own piece, that you don't capture your own piece or a king, and promotion rules. A modified client can still submit an illegal capture and be credited its value. The referee then forfeits that player. So the guarantee is only as strong as the referee:
   - **Liveness.** If the referee is not running, nothing settles automatically. The honest client stops accepting moves after an illegal one, which puts the honest player on the clock; after `moveTimeout` the cheater could call `claimTimeout`. The owner can still `arbitrate` by hand. Today the referee is `tools/referee-watch.mjs` in a Docker container on a server: it runs the workflow with `cre workflow simulate --broadcast` and, when the CRE CLI cannot run, delivers the workflow's own verdict (`judge.ts`) through the same forwarder. It is not yet on a Chainlink DON.
   - **Authenticity (found and fixed on 3 October 2026).** `ChessReferee` points at Chainlink's `MockKeystoneForwarder` (simulation), which verifies no signatures and lets anyone call it. Until then `onReport` only checked `msg.sender == forwarder`, so anyone could relay a report and settle any active game for either side. We confirmed it with a simulated call from an unrelated address that reached `arbitrate`. The fix: while `expectedWorkflowOwner` is unset, `onReport` also requires `tx.origin` to be an allowed reporter (`setReporter`, owner only). The fixed referee is deployed and set as arbiter; the old one can no longer arbitrate. `tx.origin` is deliberate, because the mock forwarder is `msg.sender` and passes nothing else about the caller. The residual risk: a leaked reporter key can settle any active game, the same power as the owner. Moving to the production `KeystoneForwarder` with `setExpectedWorkflowOwner` removes the reporter path.
   - **Correctness.** The verdict logic is `cre/referee/judge.ts`. A bug there (a legal move judged illegal) forfeits an honest player.
2. **The owner is trusted.** `arbitrate` can settle any active game for either side, with or without forfeit, and `setArbiter` can install any arbiter. There is no timelock, multisig or appeal. The owner can be changed in two steps (`transferOwnership`, `acceptOwnership`), which allows rotating the key or moving to a multisig.
3. **Draw claims.** Rule draws are settled by the referee. Without it, a draw needs the opponent's agreement.
4. **Fees** accrue in `accruedFees` and are pulled with `withdrawFees`, so a failing transfer to the owner cannot block settlement. Check that `accruedFees` can never exceed what the contract holds beyond players' balances.
5. **Referral farming.** A player can refer themselves through a second account and so get back 10% of the fee on their own games. It is a discount, not a drain: referral shares come out of the fee, never out of a player's payout. Check that `accruedFees + referralEarnings` can never exceed what the contract holds beyond players' balances.
6. **Random sides.** With side 2 the seats are decided at join by `keccak256(prevrandao, gameId, joiner)`. A joiner who can predict `prevrandao` could join only when the coin falls their way. It decides colour, not money; fine for testnet, worth a commit-reveal or VRF before real stakes.
7. **Token assumptions.** The stake token is assumed to be a plain ERC-20. Fee-on-transfer and rebasing tokens would break the accounting.
8. **Promotion and the value cap.** A promoted piece can be worth more than the pawn it was, so one side's pieces can exceed one stake. `_transferCaptureValue` caps each transfer at the victim's balance.
9. **Faucet abuse.** `/api/drip` rate-limits per address in memory only, so anyone can drain it with fresh addresses. It holds testnet funds only.
10. **Keys live in page memory.** Both keys are derived from the passkey in the browser. Any script running on the page could sign with the live game key, which is why that key is scoped by the contract and the money key is wiped after each money action. An XSS or a malicious dependency could still play moves for a user, or capture the money key during a money action.

## Places we'd like a second pair of eyes

- `Tournaments`: can a pot be drained, double-paid or stuck? `_payOut` (sorting, tie groups, rounding dust to first place), `leave` (swap-and-pop of the players array against `pot`), `cancel` (refund loop), and `_record` (two colluding players can only affect their own pairing's result, by playing it; can a game be counted for two tournaments' pairings in a harmful way, or a pairing recorded with a game from before the start?). After the deadline the pot pays on the results recorded so far, so players who never play can still be ranked level on zero points.
- `DegenChess._record` / `getPlayers`: the leaderboard counters are informational; check they cannot revert `_finish` (overflow of the `uint32` counters is out of reach).

- `makeMove`: the board update, especially the en passant square, the castling detection (a king moving two files from the e-file) and the promotion checks. Can a crafted `uint16` corrupt the board, capture a piece that isn't there, or make `_transferCaptureValue` move value twice?
- `_setKey`: the raw `call` that forwards MON to an arbitrary address. Answered in the review of 9 October 2026 (below): every function that changes a game is now `nonReentrant`, and `joinGame` makes the call last.
- `_playerFor`: can a player register a key that lets them act as their opponent? Answered on 9 October 2026 (below): yes, it could, and it is fixed. Still worth a look: a key set before the opponent joins.
- `_finish`: rounding, and the new `_forfeit` path. The fee is recomputed as `total - whitePayout - blackPayout` so dust goes to the fee. Can either payout exceed what the contract holds for that game?
- The chess clock in `makeMove` and `claimTimeout`: time is charged from `block.timestamp - lastMoveAt` into `uint32` fields, with an increment added after each move. Can a player gain time, move after their flag fell, or be flagged early? `createGame` caps the clock at 3 hours and the increment at 5 minutes so the `uint32` arithmetic can't overflow (an uncapped increment could make every move revert and lock both stakes); is that bound sufficient over a long game?
- `claimTimeout`: `lastMoveAt` is set when the second player joins. Any way to claim early, or to reset the clock without moving?
- From v13, each side's first move is free (`makeMove` charges no time for plies 0 and 1, and `claimTimeout` refuses before them). `abortGame` cancels a clocked game whose next first move hasn't come within `FIRST_MOVE_TIME` (2 minutes) and returns both stakes. Can it be used once a piece has been taken, or to undo a game that has started?
- `withdraw`, `cancelGame` and `withdrawFees`: double-withdraw or withdraw-after-cancel paths.
- `ChessReferee.onReport`: the metadata slice used for `expectedWorkflowOwner` (`metadata[42:62]`), whether a report for one game can be replayed against another, and whether the `tx.origin` reporter check can be satisfied by anyone other than a reporter (for example a reporter's transaction calling into a contract that then calls the forwarder).

## Added after the review (11 October 2026, app only, no contract change)

- **Tournament games are seated by the app, not the contract.** A tournament game is an ordinary open game, and `joinGame` lets anyone join an open game. From 11 October the app recognises a tournament game (a coin-flip game from a player of a running tournament, at its stake and clock, while that player still has someone to play) and offers the seat only to that player's remaining opponents; everyone else is told whose game it is and can watch. Someone calling the contract directly can still join it. The damage is bounded: they play an ordinary staked game against the creator, it does not count for the tournament (`Tournaments._record` only accepts a game between two of its players, once per pairing), and the pairing can be played again. Enforcing it on-chain would need an "invited opponent" on `createGame`; that is on the mainnet list.
- **Game reports (`/api/announce`).** Anyone can call it with a game number. It reads that game from the chain and posts the result to a Discord channel, only for a finished game among the newest 40, and once per game while the server remembers it (memory only, so a restart can allow a repeat). A caller cannot change what the message says or make it ping anyone. The referee workflow calls it after delivering a verdict; a failure there is logged and cannot affect the verdict.
- **Wallet status (`/api/health`).** Public: the faucet's and referee's addresses and MON balances, which anyone can read on-chain anyway. Low balances are posted to Discord, at most once every six hours per wallet per server instance.
- **Owner fees.** `scripts/withdraw-fees.js` reads `accruedFees` and, with `WITHDRAW=1`, calls `withdrawFees` as the owner.

## ChessRatings (added 11 October 2026)

`contracts/ChessRatings.sol` stores chess.com ratings written by a second CRE workflow (`cre/rating`). It holds no money and no other contract reads it, so the worst outcome of a flaw is a wrong number next to a name.

- **Who can write.** Same model as `ChessReferee`: only the forwarder, and behind Chainlink's mock forwarder only a transaction originated by an allowed reporter. The reporters are the owner and the key `/api/rating` sends with (the faucet key). That key is a reporter on this contract only: it cannot settle games.
- **Proof of ownership.** The player's code is `away-` plus the last six hex characters of their address, and must appear in the chess.com profile's Location or Name. The code is public and cheap to guess, but it only helps the address it was derived from. Two addresses share a code with probability 1 in 16.7 million; a player could grind an address to match a strong player's profile only if that player had put the matching code there.
- **One account, one player** (`holderOf`). A second player reporting the same username is recorded as `HANDLE_TAKEN`.
- **Stale reports.** A report is applied only if it is for the request the player currently has open (`pending`), so an old report cannot overwrite a newer request. `onReport` never reverts on the content of a report.
- **What a rating does not prove.** It proves the address controlled that chess.com account when it was linked, and what chess.com said then. It can be out of date, and someone can link a weak second account. It is information, not a rule; nothing is gated on it.
- **The route.** `/api/rating` only checks a request that is already on-chain for that player, with a 15-second cooldown per player, so a caller cannot make it report anything the player did not ask for.

## External review, 9 October 2026

An independent reviewer read the contracts. What they raised, what we found while checking it, and what changed. The changes are in the source and covered by tests (40 contract tests); they were deployed to Monad testnet the same day, and the addresses in `src/deployments.ts` are the fixed contracts.

1. **Capturing the opponent's game key (found by us while checking item 2; fixed).** `_setKey` refused a key equal to a player's address but not one equal to the opponent's game key, and `_playerFor` looks White's key up first. So White could call `setGameKey` (or, when seated as White on joining, `joinGame`) with Black's key. From then on Black's key answered for White: every move Black's browser sent was refused with `NotYourTurn`, and Black would lose on time unless they moved with their main key or registered a new one. Game keys are public (`getGameKeys`), so this needed no special access. The fix: `_setKey` reverts with `KeyTaken` when the key is already the opponent's. Test: "refuses a key the opponent already uses".
2. **Re-entry from `joinGame` (reported; not exploitable as described; hardened).** `joinGame` sent MON to the joiner's key before it settled the seats, and `makeMove` and `offerDraw` were not `nonReentrant`. The reported attack was: offer a draw while still in the Black seat, play an illegal capture, and accept the draw in the same transaction. It does not work: `acceptDraw` was already `nonReentrant`, a draw offer is recorded by address, not by seat, so nobody can accept their own, and before the seats are swapped it is not the joiner's turn. We closed the door anyway: `joinGame` now settles the seats first and pays the key last, and `makeMove` and `offerDraw` are `nonReentrant`. Test: "a key that calls back while it is being paid can do nothing".
3. **A leaked owner key was permanent (reported; fixed).** `owner` was immutable in `DegenChess` and had no transfer in `ChessReferee`. Both now hand over in two steps (`transferOwnership`, then `acceptOwnership` by the new owner), so the key can be rotated or moved to a multisig. This does not make a leaked key safe: whoever holds it can settle active games until it is rotated. Mainnet starts with a multisig as owner. The referee is already a revocable role (`setArbiter`, `setReporter`).
4. **Fee and referral share are constants (asked; kept).** They are fixed on purpose: a player can read the contract and know the owner cannot raise the fee on a game in progress. Mainnet is a fresh deployment, so the numbers can be set then. If they ever need to change after that, the safe form is a capped setter whose value is copied into each game when it is created.
5. **Stalemate, latency and liveness of the referee (asked).** The referee judges every game after every move: checkmate, stalemate, insufficient material, threefold repetition, the fifty-move rule and illegal moves (`cre/referee/judge.ts`). On Monad testnet its verdict lands about 2 seconds after the move. It runs as one always-on service that restarts itself, with the owner able to arbitrate by hand. That is a liveness assumption, and the worst case is real: if the referee is down when a stalemate happens, the stalemated player has no legal move and their opponent can claim a win on time once the clock runs out, which cannot be undone. A checkmate is unaffected (the mated player loses on time anyway). An illegal move while the referee is down is covered in Known weaknesses 1. For mainnet the plan is the workflow on Chainlink's network (several nodes instead of one server) and either a short challenge window on timeout claims or on-chain mate and stalemate checks; see Known weaknesses 1 and 3.

## Monad specifics that shaped the code

- A transaction that sends MON from an account holding under 10 MON reverts if that account sent anything else in the previous 3 blocks. The client and the faucet space such transactions out.
- Gas affordability is checked against the balance from 3 blocks earlier, so freshly funded keys wait before their first transaction.
- Gas is billed on the gas limit, not gas used.

## Trust layer (v9, added 20 November 2026, NOT yet reviewed)

`DegenChess` gained trust tiers (`setTierPolicy`, `setTrustTier`), a per-tier payout hold checked in `withdraw` via `withdrawableAt`, bounded freezes (`freeze`, `unfreeze`: at most `MAX_FREEZE` = 14 days, then `FREEZE_COOLDOWN` = 7 days before another), a `riskOperator` role, and `penalize(gameId, cheater)` with `credits`/`withdrawCredit`. Questions for a reviewer:

- Can `penalize` ever move more than the cheater's own unwithdrawn balance from that one game, or leave the contract short (the "contract holds exactly what it owes" property)?
- The stats correction in `penalize` decrements counters: is there any order of calls that underflows them?
- Can the owner or risk operator chain `freeze`/`unfreeze` to hold an account longer than 14 days in any 21?
- `withdrawableAt` reads the player's *current* tier: promotion releases a hold early, demotion extends it. Intended, but worth a look.
- Tournament prize pots were paid out directly in v9; since v10 they go through the hold (next section).

## Responsible play, launch cap and tournament prizes (v10, added 22 November 2026, NOT yet reviewed)

- `setSelfStakeLimit`: lowering a player's own cap applies at once, raising or removing it (0) only after `SELF_LIMIT_DELAY` (24 h). Matured raises are folded in lazily (`_selfCap`, `selfLimitsOf`). Can a sequence of calls make a raise effective early?
- `selfExclude(until)`: can only move later. It blocks `createGame`/`joinGame` and tournament entry, never withdrawals.
- `maxTotalHeld`: checked as `balanceOf(this) + stake` on create and join. Anyone can donate tokens to fill it (griefing costs the griefer those tokens, and the owner can raise the cap). Intended as a launch brake, not an accounting invariant.
- `stakeAllowed(player, amount)`: one view used by `Tournaments` for entry fees (freeze, self-exclusion, tier cap, own cap).
- `Tournaments` no longer transfers prizes at settlement: `_credit` adds to `claimable` and pushes `claimableAt` to now + the winner's tier hold; `claimPrizes` pays after that, and not while the winner is frozen. `penalize` does not reach tournament prizes. Should it?

## Fees (v11, added 22 November 2026, NOT yet reviewed)

- `DegenChess.feeBps` (default 250, `setFee` by the owner, at most `MAX_FEE_BPS` = 2000) is copied into each game at creation (`Game.feeBps`, `getFee`); `_finish` charges `total * g.feeBps / 10_000`. A fee change can't reach a game already created.
- `Tournaments` now has an owner (two-step handover), `feeBps` (default 0, cap 2000) fixed per tournament at creation, and `_takeCut` moves `pot * feeBps / 10_000` to `accruedFees` before places are paid; `withdrawFees` sends it to the owner. Is any rounding dust stranded, and does the cut combine correctly with the tie-splitting in `_payOut`?

## The draw on time (v12, added 14 December 2026, NOT yet reviewed)

- `claimTimeout` used to make the waiting player the winner whatever they had left. It is now a draw when `_canMate` says they could not checkmate: a king alone, or with one knight or one bishop. Two minor pieces of any kind count as enough. Only the waiting side's pieces are looked at, so a few positions where mate is possible only because of the other side's own pieces are called draws, as on chess.com.
- In that case the player who ran out of time may claim too (`NotPlayer` otherwise). A player with a bare king may have a balance of zero and no reason to claim, which would leave the opponent's money in an unfinished game.
- A draw pays each side its current balance with no fee. Can a player who is losing on the board reach this result on purpose to escape the fee or the loser's share, in a way a resignation or checkmate would not allow?
- `_canMate` reads the contract's own board, which is only as legal as the moves on it. The referee forfeits an illegal move, but could one be used to strip the opponent's last pieces and claim before it acts?

## How to report

Open a GitHub issue on the repo, or message Victor directly for anything exploitable. Severity, a short reproduction (a Hardhat test is ideal) and a suggested fix are all we need.
