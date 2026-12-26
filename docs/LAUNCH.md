# Road to launch

Agreed 14 December 2026, reordered 20 December. These dates are a plan: the site shows only tournaments that have been created. Everything starts at 19:00 Lagos time (18:00 UTC).

| When | What | Must be ready first |
| --- | --- | --- |
| Sun 20 to Wed 23 Dec | **Victor and Samuel test**: Test script A and a few ordinary games | Latest version live, faucet funded |
| Wed 23 Dec | **Audit date in writing**: the auditor said on 17 December about two weeks, so about 31 December | Decides what 10 January is |
| From Thu 24 Dec | **Invite players to Discord** | Test script A passed |
| Sun 27 Dec | **Mini Cup**: up to 8 players, 3 + 2, everyone plays everyone (7 games each, about 90 minutes) | 8 players confirmed and 2 spares, faucet at 45+ MON |
| Fri 1 Jan | **New Year Cup**: 16 players in two groups of 8, 10,000 naira to the winner | Faucet at 65+ MON |
| Fri 8 Jan | **Go or no-go** | The list below |
| Sun 10 Jan | **Real-money launch**, capped, with the first 20,000 naira cup. Or the Grand Final, if the audit isn't in | The list below |
| Sun 17 Jan | **Second 20,000 naira cup**, on the live site | First week went cleanly |

**10 January happens either way.** If the audit report is in and its findings are fixed, it is the real-money
launch. If not, it is the Grand Final on test dollars for the cup winners, and the real-money date is
announced there. So the public message until then is "something big on 10 January". Say "real money" only once
the auditor's report date is in writing: audits commonly take three weeks or more, and this window has two
holidays in it.

## Running a cup

- The site's tournaments hold up to 16 players and everyone plays everyone, so use groups of 8: 16 in one
  group would be 15 games each.
- Create the tournament from a team account with **no prize pot** (the creator is also a player) and **set its start
  time**, a day ahead if you can. The home page then counts down to it, and everyone who joined and said yes
  to notifications is reminded 30, 5 and 1 minute before (once at least two players are in). Share the link on Discord as soon as it exists.
- Late? The host can move the start time on the tournament's page; players are reminded again.
- Stake 1 tUSD, clock 3 + 2 (the form starts on 10 + 5). Press Start when all eight are in: nobody can join after that.
- **Test MON:** a player uses about 0.3 a game plus 1 at sign-up, and the faucet pays it. Allow about 20 for
  each group of 8, and keep 25 in reserve. The two cups need about 60 in all.
- One person hosts in Discord, one watches the alerts. Write down every point where a player asks for help.

## What the cups have to prove

- [ ] Every checkmate and draw settled by itself, within about 10 seconds
- [ ] No player stuck for gas or on a passkey
- [ ] All games reached the anti-cheat service. Count how many honest players it flagged
- [ ] A phone and a laptop each got through a whole cup
- [ ] At least half the players say they'd play for $1

The two cups make about 85 games. That is a small first look at false alarms, not enough to trust automatic action:
so at launch the anti-cheat only pauses: a Hold or worse freezes the account (no stakes, no withdrawals), and a person reviews it within 24 hours and either clears it or takes that game's winnings. Nothing is ever taken automatically.

Two more signals sit beside it from launch, and both only advise: the page-focus record (a player who leaves the game page on critical moves far more than on other moves is flagged and not promoted, never frozen) and players' reports, which a person reads. Their thresholds are a first guess. Check them against the cups' games before they're trusted any further.

## Go or no-go on 8 January

- [ ] Audit report in, findings fixed and re-checked
- [ ] Safe practised with both phones (done once, both ways)
- [ ] USDC address taken from Circle's own list
- [ ] Funded mainnet wallets: deployer, referee, risk service
- [ ] Who pays gas: decided, and tested with one real game
- [ ] Terms, privacy notice and 18+ confirmation live
- [ ] Someone is on call for the first 48 hours

If any of the first five is missing, 10 January is the Grand Final and the launch moves. Launch small: $10 a game for new accounts, and 5,000 USDC
in the contract at most.
