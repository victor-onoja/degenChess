# Road to launch

Proposed 14 December 2026. The dates live in `src/lib/events.ts`.

| When (Lagos time) | What | Must be ready first |
| --- | --- | --- |
| Sun 20 Dec, 19:00 | **Test Cup 1**: 8 players, 3 + 2, everyone plays everyone (7 games each, about 90 minutes) | Latest version live, faucet at 45+ MON, 8 players confirmed, 2 spares |
| By Wed 23 Dec | **Audit booked**, with a written start and report date | Decides whether 30 January stands |
| Sun 10 Jan, 19:00 | **Test Cup 2**: 16 players in two groups of 8, same clock | Faucet at 65+ MON, problems from Cup 1 fixed |
| Sun 24 Jan | **Go or no-go** | The list below |
| Sat 30 Jan, 19:00 | **Real-money launch**, capped | Everything below |

Announce the cups now. Announce 30 January only once the auditor's report date is in writing and leaves
at least a week for fixes. A date that moves costs more trust than one announced a week later.

## Running a cup

- The site's tournaments hold up to 16 players and everyone plays everyone, so use groups of 8: 16 in one
  group would be 15 games each.
- Create the tournament from a team account with **no prize pot** (the creator is also a player). Put its
  number in `src/lib/events.ts` so the button opens it, and share the link on Discord an hour before.
- Stake 1 tUSD, clock 3 + 2. Press Start when all eight are in: nobody can join after that.
- **Test MON:** a player uses about 0.3 a game plus 1 at sign-up, and the faucet pays it. Allow about 20 for
  each group of 8, and keep 25 in reserve.
- One person hosts in Discord, one watches the alerts. Write down every point where a player asks for help.

## What the cups have to prove

- [ ] Every checkmate and draw settled by itself, within about 10 seconds
- [ ] No player stuck for gas or on a passkey
- [ ] All games reached the anti-cheat service. Count how many honest players it flagged
- [ ] A phone and a laptop each got through a whole cup
- [ ] At least half the players say they'd play for $1

Cup 1 is 28 games and Cup 2 is 56. That's a first look at false alarms, not enough to trust automatic action:
the anti-cheat stays advice-only at launch, with a person deciding.

## Go or no-go on 24 January

- [ ] Audit report in, findings fixed and re-checked
- [ ] Safe practised with both phones (done once, both ways)
- [ ] USDC address taken from Circle's own list
- [ ] Funded mainnet wallets: deployer, referee, risk service
- [ ] Who pays gas: decided, and tested with one real game
- [ ] Terms, privacy notice and 18+ confirmation live
- [ ] Someone is on call for the first 48 hours

If any of the first five is missing, the launch moves. Launch small: $10 a game for new accounts, and 5,000 USDC
in the contract at most.
