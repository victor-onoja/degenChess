# Mainnet readiness checklist

Nothing real goes into the contracts until every box here is ticked. Owner: the founder. Status as of 27 November 2026.

## Contracts

- [x] Trust layer: tier caps, payout holds, bounded freeze, penalize (DegenChess v9, 50 contract tests)
- [x] Responsible play in the contract: own stake limit (raise waits 24 h), self-exclusion (v10)
- [x] Mainnet deploy path: `npx hardhat run scripts/deploy.js --network monad` refuses to run without `PAYMENT_TOKEN`, `RISK_OPERATOR`, `OWNER_MULTISIG` and `FORWARDER_ADDRESS`; sets the mainnet tier policy and the contract-wide cap, and offers ownership to the multisig
- [ ] v11 (live on Monad testnet since 27 November 2026) run there for at least four weeks with the risk service live
- [ ] Independent audit of DegenChess, ChessReferee, Tournaments, PlayerNames and ChessRatings, with findings fixed
- [x] Tournament prize pots go through the payout hold (claimed with `claimPrizes`), and entry fees obey stake limits (v10)
- [x] A contract-wide cap on total value held (`setMaxTotalHeld`; mainnet deploy default 5,000 USDC), raised by the owner as confidence grows (v10)
- [ ] Owner moved to a multisig (`transferOwnership` then `acceptOwnership`), keys held by different people/devices
- [ ] Risk operator is a separate key that can only set tiers, freeze and penalize (it already cannot touch fees or ownership)

## Money

- [ ] Stake token: USDC on Monad. Take the address from Circle's official list, never from a search result.
- [x] No faucet on mainnet (`/api/drip` refuses when `NEXT_PUBLIC_CHAIN=monad`); sign-up skips the first approval when a new account has no gas yet
- [x] App config for mainnet: `NEXT_PUBLIC_CHAIN=monad`, addresses in `MONAD_MAINNET` (src/deployments.ts), USDC symbol, explorer links
- [ ] A way in for people without crypto: a card-to-USDC on-ramp that allows skill-gaming merchants (check their terms first: many refuse gambling)
- [ ] Fee withdrawals to the multisig only

## Gas: decide before launch

On testnet a full game was about 80 transactions, ~0.3 MON of move gas per player at ~102 gwei. Measure the real mainnet figure with `tools/play-test-game.mjs` and fill in:

| | value |
| --- | --- |
| Gas per game, both players, in MON | _measure_ |
| MON price on the day | _look up_ |
| Gas per game in USD (G) | _calculate_ |

At a 5% fee on the pot, a decisive game earns 10% of one player's stake. If we sponsor gas, **the break-even stake is about 10 × G**, more once referral shares and draws are counted. Options:

1. **Players pay their own gas.** Simplest, but every player needs MON as well as USDC.
2. **Sponsor gas, with a minimum stake** above the break-even.
3. **Moves signed off-chain**, with on-chain settlement of captures, results and disputes. Cuts gas about 40 times but changes the "every capture settles on-chain" story. A big change: do it only if 1 and 2 fail.

## Fair play

- [x] Risk service running on the server with Stockfish (deploy/risk), alerts going to Discord (since 27 November 2026). Someone has to read them daily.
- [x] Mainnet tier policy, set by the mainnet deploy (change later with `risk-watch.mjs policy`):

  | Tier | Who | Max stake | Payout hold |
  | --- | --- | --- | --- |
  | 0 | new account | $10 | 24 hours |
  | 1 | 10 clean games, 5 opponents | $50 | 6 hours |
  | 2 | 40 clean games, 15 opponents (or verified chess.com) | $250 | 1 hour |
  | 3 | set by hand | by agreement | none |

- [ ] Thresholds in `tools/risk/signals.mjs` calibrated on at least 200 real testnet games
- [x] A written fair-play policy players can read: `/fair-play` (what is checked, holds, pauses, penalties, appeals, own limits)

## Trust

- [ ] A company to hold the domain, payment-provider accounts and a bank account, when they're needed
- [ ] KYC at sign-up if a payment provider or partner requires it. The trust tier is the hook: verified accounts move to a tier with a higher stake cap
- [x] Country filter, off by default: `ALLOWED_COUNTRIES` / `BLOCKED_COUNTRIES` (Vercel's country header) can turn staking off in chosen countries; practice and watching stay open.
- [ ] Terms of use and privacy notice, age check (18+)
- [x] Responsible play: own stake limit and self-exclusion in the wallet ("Your limits")

## Running it

- [x] A referee that needs no Chainlink: deploy with `REFEREE_ARBITER=<referee server address>` and run the watcher with `CHAIN=monad REFEREE_MODE=arbiter CHESS_ADDRESS=<game contract>` (see deploy/referee). It settles checkmates, rule draws and illegal moves by calling `arbitrate` itself, for gas only. Tested on a local chain.
- [ ] Later, when fees cover it: a Chainlink DON (quoted ~$7,200 a year) behind `ChessReferee`, switched in with one `setArbiter` call
- [ ] Referee server monitored (it's the one thing that ends checkmates automatically; games still end on time without it), and its arbiter key kept only on that server
- [ ] `/api/health` checked by an uptime monitor, low-balance alerts going to Discord
- [ ] Passkeys: mainnet lives at `awaychess.com`, a different hostname from testnet, so every account starts fresh. Say so clearly at launch.
