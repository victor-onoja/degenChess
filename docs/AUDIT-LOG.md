# Audit log

What each audit covered, and everything that has changed since, so the next one starts from a clear list.

**How it is kept.** Any change to a contract gets a line here in the same commit. So does any app or server
change that handles keys, moves money, or acts with a privileged key (the referee, the risk service, the
faucet). When an audit starts, its "since" list is what we send. When it ends, the list moves under that
audit's findings, and a new "since" list starts.

## Audit 1: pre-mainnet (December 2026)

- **Scope:** `DegenChess.sol`, `Tournaments.sol`, `PlayerNames.sol` at v12. Brief: `docs/AUDIT.md`.
- **Commit sent:** `2c94b15` (sent 14 December 2026; the first message pointed at `7bdbacb`).
- **Status:** in progress. The auditor estimated about two weeks from 17 December.

### Contract changes since 2c94b15: send these before the audit closes

| # | Contract | Change | Why | Commit |
| --- | --- | --- | --- | --- |
| 1 | `PlayerNames` | A name is claimed once and can't be changed (`NameAlreadySet`). The rename path, which freed the old name, is gone. | Opponents, leaderboards and Discord posts can rely on a name meaning the same player. | `52c0a99` |
| 2 | `DegenChess` | The clocks start after each side's first move: `makeMove` charges no time for plies 0 and 1, and `claimTimeout` refuses before them. New `abortGame` + `FIRST_MOVE_TIME` (2 minutes): if a first move doesn't come in time, either player (or their game key) cancels the game and both stakes are refunded, with no fee and nothing on either record. New event `GameAborted`. | A player who isn't at the board when someone joins (a shared link, a tournament game) lost clock time before they could move. | `57357b3` |

Deployment note: #2 is live on testnet as v13 (26 December 2026): `DegenChess` `0xa3790971d95e56dab96ef2d853e93b27f5f369b7`, `ChessReferee` `0xe165e05a282bc98c223b7e40a377171e979b2870`, `Tournaments` `0x9747bffe7d7a8d46efdeb57926a563a514de8c05`. Testnet keeps its current `PlayerNames` (the app already offers no rename), so nobody loses
their name. Mainnet deploys the new one.

### Decided not to change for this audit

- **A true zero stake.** "No stake" tournaments use the smallest stake the game contract already accepts
  (39 units, `NO_STAKE` in `src/lib/tournaments.ts`), and the app leaves those amounts off the page. Allowing 0
  would touch the stake, payout and fee code in `DegenChess` and `Tournaments` for no visible gain.
- **Chainlink.** The referee stays our own server calling `arbitrate`. `ChessReferee` and `ChessRatings` are not
  deployed on mainnet.

### App and server changes since 2c94b15, for information

None of these changes a contract. They matter to a reviewer because they touch keys, money or privileged
services.

| Area | Change | Commit |
| --- | --- | --- |
| Notifications | Push sign-ups (`/api/push`), signed by the money key; at sign-up the consent is signed inside the same passkey prompt. | `f40d251`, `585f652` |
| Tournament start times | `/api/starts`: the host signs a start time with the money key; the server checks the host on-chain and stores it off-chain (Upstash). Holds no money. | `4aaa3f2` |
| Faucet (testnet only) | `/api/drip` can top up a game key mid-game: only a key registered to an active game, only below 0.1 MON, at most 4 times a game, once a minute. | `585f652` |
| Game key gas | The game key is funded to 0.7 MON when a game is created or joined (was 0.35). | `585f652` |
| Claiming on time | When the game key can't pay the gas, the claim is sent from the money key (passkey prompt). Same contract call. | `680fde9` |
| No-stake tournaments | "None" stake per game creates tournaments with the 39-unit stake; refused in the app without a prize pot. | `680fde9` |
| Usernames | The app no longer offers a rename (the contract change is #1 above). | `680fde9` |
| Quick pairing | Removed: no "Find an opponent", and `/api/seek` and `src/lib/seek.ts` are gone. Games are created and joined as before. | `5950bf2` |
| Risk service | Logs every move and each player's rating (chess.com when linked, else from games here); still trial mode, so it never freezes from the anti-cheat. | `bf7ea7a`, `a3ce8ad` |
| Risk service: launch policy | The anti-cheat service's Hold or worse freezes the account (`freeze`, at most 72 hours) until a person runs `clear` or `penalize`; if a freeze is refused by its cooldown, the player goes to level 0 instead. While the service is down, players with unchecked games go to level 0 (`setTrustTier`), the longest payout hold. Our own Stockfish check no longer freezes; collusion flags still do. Only the risk key's existing powers are used. | `f5cad34` |
| Fair play: page focus and reports | `/api/focus` stores whether a player left the game page during their own move, signed by that game's game key (checked on-chain against `getGameKeys`), once per move. `/api/report` takes a report from either player of a finished game, signed by them, once per player per game. Both are kept in Upstash. The risk service reads them (new env `KV_REST_API_URL`/`TOKEN`). A focus flag goes on the record (no promotion) and never freezes. No new contract powers are used. | `bc93641` |
| Notifications: waiting games and rematches | The notifier announces a game still waiting 15 seconds after creation to every other signed-up player the stake is allowed for (`stakeAllowed`: not frozen, not on a break, within limits), at most once every 5 minutes each; a rematch goes to the last opponent only. A new topic, switched on once for existing sign-ups (it writes to the push store). Read-only on the contracts. | `7023ca7` |

## Next audit (after launch): candidates

Collected from `docs/AUDIT.md` and our own decisions. Add new items as they come up; each needs a decision
before it is built.

1. **Tournament seats on-chain:** an invited opponent on `createGame`, so only the right player can join a
   tournament game (today the app enforces it; a direct contract call can still take the seat).
2. **Random sides:** a commit-reveal or VRF for coin-flip games (`prevrandao` is predictable to some).
3. **Referee liveness:** a short challenge window on timeout claims, or on-chain checks for mate and
   stalemate, so a stalemate while the referee is down can't become a win on time.
4. **Penalties and tournament prizes:** whether `penalize` should reach prizes credited in `Tournaments`.
5. **A true zero stake**, if no-stake tournaments turn out to need it.
