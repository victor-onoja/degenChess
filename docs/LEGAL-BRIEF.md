# Brief for a legal opinion: Away Chess

For a gaming or fintech lawyer. It describes how the product works and lists the questions we need answered before real money goes in. It is not legal advice. It exists so the consultation is short and specific.

## What the product is

- An online chess platform. Two players each put up the same stake in a US-dollar stablecoin (USDC) to play one game.
- Every piece carries a fixed share of the stake. When a piece is captured, its share moves to the capturing player's balance in that game. At the end the winner receives the opponent's remaining balance, except what the opponent won through captures. Draws return the balances as they stand.
- **The outcome is decided by the players' chess skill alone.** There are no dice, cards, random events or house opponents. The only random element is which side moves first, and only when a player chooses a coin flip.
- We charge a fee on the pot of a won game (5% at launch, at most 20%, fixed when each game is created). Draws are free. Up to 20% of the fee goes to whoever invited the players. Tournaments with a prize pot pay us a cut of the pot (10% at launch).
- Stakes are held by a smart contract on the Monad blockchain, not by us. We cannot spend players' stakes. Our admin powers are limited and published: we can pause an account for at most 14 days at a time for a fair-play review, and we can rule a game lost for cheating, which gives the cheater's winnings from that game to the opponent. We cannot move money anywhere else.
- Tournaments: players may pay an entry fee into a prize pot, paid out by points to the top finishers after our cut (above).
- Players sign up with a passkey (Face ID or fingerprint). Today we collect a username and nothing else: no name, no ID, no email.
- We operate the website, the game referee (an automated service that settles checkmates and illegal moves) and a fair-play service.

## Where we are and who we'd serve first

- Founder based in Nigeria, lagos.
- First players likely from countries: Nigeria.

## What we found so far (please confirm or correct)

Our own reading as of November 2026, from law-firm notes and trade press. None of it has been checked against primary texts.

- **Gaming is regulated by the states.** The Supreme Court judgment of 22 November 2024 held the National Lottery Act 2005 inapplicable outside the FCT, where it still applies. The Central Gaming Bill 2025 passed the Senate in December 2025 but reportedly was not signed.
- **Lagos.** The Lagos State Lotteries and Gaming Authority Law 2021 lists remote/online gaming as a licence category. Commentary says the LSLGA's remit includes "skill-based games involving prizes". Section 33(3) reportedly bars anyone without an LSLGA licence from accepting wagers or advertising gaming in Lagos, wherever the operator is based. Reported 2026 figures are ₦100m a year per category and an 11% "good causes" levy on gross gaming revenue (via the Federation of State Gaming Regulators of Nigeria). An older LSLGA sheet for "other games" shows a ₦500,000 application fee and ₦5m a year. We don't know which applies to us.
- **Enforcement is active.** In September 2026 the FSGRN and LSLGA reportedly declared an offshore operator illegal across member states. In October 2026 the LSLGA gave telecom and VAS providers 30 days to verify the licence and tax status of every gaming service they carry.
- **Stablecoins.** The CBN's *Regulations for the Operations of Non-Security Virtual Assets in Nigeria* (reported effective 5 November 2026) reportedly require a foreign-currency stablecoin offered to Nigerians to be issued through a Nigerian-incorporated licensed entity. They reportedly restrict the "recognised foreign stablecoin" route to wholesale use, excluding retail, and require licences (around ₦1bn capital) for virtual-asset service providers. The Investments and Securities Act 2025 also brings digital assets within the SEC's remit.
- **Tax.** The Nigeria Tax Act 2025 (in force 1 January 2026) reportedly subjects gaming operators to income tax and removes gaming stakes from VAT. Sources conflict on a 5% withholding tax on winnings.

Sources: [Mondaq: gaming regulation after the Supreme Court judgment](https://webiis08.mondaq.com/nigeria/gaming/1556628/gaming-regulation-in-nigeria-states-take-the-lead-following-landmark-supreme-court-judgment), [PwC on the judgment](https://www.pwc.com/ng/en/assets/pdf/supreme-court-verdict-on-the-national-lottery-act.pdf), [LSLGA on remote gaming licences](https://lslga.org/lagos-state-lotteries-and-gaming-authority-clarifies-misconceptions-on-remote-gaming-licenses-in-nigeria/), [Lagos gaming law 2021 (PDF)](https://srjlegal.com/wp-content/uploads/2025/08/LAGOS-STATE-LOTTERIES-AND-GAMING-AUTHORITY-law-2021-1.pdf), [Mondaq: Nigeria's gaming laws, a new chapter](https://www.mondaq.com/nigeria/gaming/1662320/navigating-nigerias-gaming-laws-the-start-of-a-new-chapter), [Launch Base Africa: the ₦100m question](https://launchbaseafrica.com/2026/10/14/the-%E2%82%A6100m-question-facing-lagos-gaming-founders/), [Launch Base Africa: new stablecoin rules](https://launchbaseafrica.com/2026/11/06/nigeria-new-stablecoin-rules/), [Channels TV: Central Gaming Bill](https://www.channelstv.com/2025/12/03/senate-moves-to-repeal-national-lottery-act-passes-central-gaming-bill-2025/), [Focus GN: bill not signed](https://focusgn.com/africa/president-tinubu-refuses-to-sign-nigerias-central-gaming-bill-giving-operators-clarity-and-stability-for-2026), [Aluko & Oyebode: ISA 2025 and virtual assets](https://www.aluko-oyebode.com/wp-content/uploads/2025/07/ISA-2025-and-NTAA-2025_How-the-New-Tax-Regime-Shapes-SEC-Oversight-of-Virtual-Assets.pdf), [KPMG: Nigeria Tax Act 2025](https://kpmg.com/us/en/taxnewsflash/news/2026/06/nigeria-tax-act-2025-reforms.html).

## Questions for Lagos first

These come before the general questions below.

A. **Which LSLGA category, if any, covers peer-to-peer staked chess** (players stake against each other, the operator takes a fee, no house), and what are its current fees, share capital, levy and documents? Is there a lower category ("other games", gamification) or a sandbox or provisional licence for a small start-up?
B. **Does an LSLGA licence cover players in other states?** If not, what does the FSGRN reciprocity arrangement cover, and which states must we block until we hold their licence? What applies to players in the FCT (Abuja)?
C. **Stakes in a dollar stablecoin.** Do the CBN's November 2026 non-security virtual-asset regulations stop a Nigerian operator accepting USDC stakes from Nigerian players, even through a non-custodial smart contract? Would a CBN-approved naira stablecoin (such as cNGN) or plain naira through a licensed payment provider be the compliant route?
D. **Are we a virtual-asset service provider** under the SEC (ISA 2025) or the CBN regulations, given that we run the app and contracts but never hold players' keys?
E. **KYC.** What identity checks does the LSLGA require at sign-up, and what does the Nigeria Data Protection Act 2023 then require of us for that data?
F. **Cheapest lawful way to start**: for example free-entry tournaments with sponsored prizes (is that a "promotional competition" needing its own permit?), or launching first outside Nigeria while the Lagos licence is pending.

## General questions

1. **Classification.** In Nigeria and in each first market, is a stake on one's own chess game a game of skill outside gambling law, a regulated "skill gaming" activity, or gambling? Does charging a fee on won games change that?
2. **Licensing.** If any regulation applies, what licence or registration would we need, roughly what does it cost, and how long does it take? Is there a de minimis or low-stake exemption?
3. **Operator status.** The stakes sit in a smart contract we cannot spend from. Are we still the operator for legal purposes, given we run the site, take the fee and hold the review powers above? (We assume yes.)
4. **Money transmission and AML.** Does holding stakes in a contract and paying out to players make us a money transmitter or payment service anywhere? Players can also send money to each other by username. At what point do we need KYC: from the first dollar, above a threshold, or at withdrawal?
5. **Tournaments with prize pots.** Do entry-fee prize pots count as a lottery, a prize competition or skill gaming? Would free-entry tournaments with sponsored prizes avoid that?
6. **Referral share.** Is paying part of the fee to whoever invited a player permitted, and are there disclosure duties?
7. **Restricted places.** Which jurisdictions must we block? Is blocking by IP address plus a self-declaration at sign-up enough, or do we need more?
8. **Consumer duties.** Required terms, age limits, responsible-play features (self-exclusion, limits) and complaint handling.
9. **Tax.** How the fee income is treated for us, and whether we have any reporting duty for players' winnings.
10. **Structure.** Should the operating entity sit somewhere other than the founder's home country? What would that change?

## Documents we can provide

Contract source and tests (public, MIT): <https://github.com/victor-onoja/degenChess>. Security review notes: `docs/AUDIT.md`. Live test version: <https://test.awaychess.com> (test dollars only).
