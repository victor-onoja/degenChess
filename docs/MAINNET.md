# Mainnet readiness checklist

Nothing real goes into the contracts until every box here is ticked. Owner: the founder. Status as of 28 November 2026.

## Contracts

- [x] Trust layer: tier caps, payout holds, bounded freeze, penalize (DegenChess v9, 50 contract tests)
- [x] Responsible play in the contract: own stake limit (raise waits 24 h), self-exclusion (v10)
- [x] Mainnet deploy path: `npx hardhat run scripts/deploy.js --network monad` refuses to run without `PAYMENT_TOKEN`, `RISK_OPERATOR`, `OWNER_MULTISIG`, and either `REFEREE_ARBITER` (our referee server) or `FORWARDER_ADDRESS` (Chainlink); sets the mainnet tier policy and the contract-wide cap, and offers ownership to the multisig
- [ ] v12 (on Monad testnet since 14 December 2026: v11 plus the draw on time) run there for at least four weeks with the risk service live
- [ ] Independent audit of DegenChess, ChessReferee, Tournaments, PlayerNames and ChessRatings, with findings fixed
- [x] Tournament prize pots go through the payout hold (claimed with `claimPrizes`), and entry fees obey stake limits (v10)
- [x] A contract-wide cap on total value held (`setMaxTotalHeld`; mainnet deploy default 5,000 USDC), raised by the owner as confidence grows (v10)
- [ ] Owner moved to a multisig (`transferOwnership` then `acceptOwnership`), keys held by different people/devices. See [The owner multisig](#the-owner-multisig) below
- [ ] Risk operator is a separate key that can only set tiers, freeze and penalize (it already cannot touch fees or ownership)

## Money

- [ ] Stake token: USDC on Monad. Take the address from Circle's official list, never from a search result.
- [x] No faucet on mainnet (`/api/drip` refuses when `NEXT_PUBLIC_CHAIN=monad`); sign-up skips the first approval when a new account has no gas yet
- [x] App config for mainnet: `NEXT_PUBLIC_CHAIN=monad`, addresses in `MONAD_MAINNET` (src/deployments.ts), USDC symbol, explorer links
- [ ] A way in for people without crypto: a card-to-USDC on-ramp that allows skill-gaming merchants (check their terms first: many refuse gambling)
- [ ] Fee withdrawals to the multisig only: automatic once it owns the contracts, because `withdrawFees` can only be called by the owner and pays the owner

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
- [x] Referee and risk service monitored: the uptime watcher ([deploy/uptime](../deploy/uptime/README.md), cron every two minutes since 28 November 2026) posts to Discord when either container stops or stops making progress. The referee is the one thing that ends checkmates automatically; games still end on time without it.
- [ ] The mainnet arbiter key exists only on the referee server (a fresh key, not the testnet one)
- [x] `/api/health` checked by the same watcher, with low-balance alerts for the faucet, referee and risk-service wallets going to Discord
- [x] Passkeys: mainnet lives at `awaychess.com`, a different hostname from testnet, so every account starts fresh. `/mainnet` explains it (new account, USDC on Monad, a little MON for gas, starting limits and fees read from the mainnet contracts, 18+), and the sign-up form on mainnet says so. At launch, set `NEXT_PUBLIC_MAINNET_LIVE=true` on the test site so it points players to the real one.
- [ ] chess.com rating links: hidden on mainnet until a `ChessRatings` register is deployed there (it needs a forwarder: Chainlink, or our own like the local `OpenForwarder` set-up)

## The owner multisig

The owner can change the fee (up to 20%), the tier policy, the contract-wide cap and the arbiter, appoint the risk operator, and withdraw fees. That key must not be one laptop.

What you need:

1. **Three signer wallets on three different devices**, for a 2-of-3 Safe. Any two can act, so one lost or stolen key is neither a lockout nor a theft. For example: a hardware wallet (Ledger or Trezor) connected through Rabby or MetaMask; a wallet app on your phone; and a third held by someone you trust, or a second hardware wallet kept somewhere else. Each one is an ordinary wallet with its own recovery phrase, written on paper and stored apart from the others. Not the deployer key, not the referee or risk keys, never on the server, never in `.env`, and not an Away Chess passkey account.
2. **A little MON on one signer** to pay for creating the Safe and for executing its transactions (only the signer who executes pays).
3. **The Safe itself**: at [app.safe.global](https://app.safe.global), choose Monad, add the three signer addresses, threshold 2, create. Monad lists Safe as supported on mainnet ([docs.monad.xyz](https://docs.monad.xyz/tooling-and-infra/wallets/multisig-wallets)). Its address is `OWNER_MULTISIG` for the deploy.
4. **After the deploy**: in the Safe, open the Transaction Builder app and call `acceptOwnership()` on DegenChess and on Tournaments (and on ChessReferee if a Chainlink forwarder is used), as one batch. Two signers approve, one executes. From then on fee withdrawals, fee changes and cap raises are Safe transactions.

Practise once first: make a Safe, send it a little MON, and approve and execute a transfer back with two of the signers, so launch day is not the first time.

## Launch-day settings

- **Mainnet site on Vercel** (`awaychess.com`): `NEXT_PUBLIC_CHAIN=monad`, `NEXT_PUBLIC_SITE_URL=https://awaychess.com`, `REFEREE_WALLET` and `RISK_WALLET` (the mainnet referee and risk-service addresses, for the low-balance alerts), `DISCORD_ALERTS_WEBHOOK`. No `FAUCET_PRIVATE_KEY`: there is no faucet. Addresses go in `MONAD_MAINNET` in `src/deployments.ts`.
- **Test site** (`test.awaychess.com`): `NEXT_PUBLIC_MAINNET_LIVE=true`, so the sign-up form and footer point players to the real site.
- **Server**: the referee and the risk service each get a mainnet copy (`CHAIN=monad`, the mainnet addresses and fresh keys), and the uptime watcher gets their container names in `SERVICES` plus `SITE_URL=https://awaychess.com` (a second copy of `deploy/uptime`, or one copy listing every service).
