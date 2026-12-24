# Risk service on a server

Runs `tools/risk/risk-watch.mjs` in a container next to the referee. Each pass (every five minutes) it
reads newly finished games, checks moves against Stockfish, looks for collusion between pairs of accounts,
posts flags to Discord, freezes accounts on strong flags, and promotes clean players to higher trust tiers.

## Set up

1. Make a fresh key for the service. Fund it with a little MON (each freeze or promotion is one transaction).
2. From the owner key, make it the risk operator: `setRiskOperator(<service address>)` on the game
   contract (or pass `RISK_OPERATOR=<address>` to `scripts/deploy.js` at deploy time). That key can set
   tiers, freeze (at most 14 days, then a 7-day cooldown) and penalize. It cannot touch fees, the
   arbiter or ownership.
3. On the server, copy this folder, then create `.env`:

   ```
   RISK_PRIVATE_KEY=0x...
   DISCORD_RISK_WEBHOOK=https://discord.com/api/webhooks/...
   # optional
   # CHESS_ADDRESS=0x...        (defaults to src/deployments.ts)
   # RISK_AUTO_FREEZE=0         (alert only, never freeze)
   # RISK_FREEZE_HOURS=72
   # ENGINE_DEPTH=14
   # ANTICHEAT_URL=http://anticheat:4400   (the anti-cheat service, see ../anticheat; off when unset)
   # ANTICHEAT_KEY=...                     (the key in its .env)
   # ANTICHEAT_MODE=trial                  (trial: Discord only; review: a hold also blocks promotion)
   ```

4. `./update.sh`

## Reviewing a flag

A Discord flag gives the accounts, the evidence and a link to the game. Open the game and its replay. Then:

- Fair: `docker compose exec risk node tools/risk/risk-watch.mjs unfreeze <address>`
- Cheating: `docker compose exec risk node tools/risk/risk-watch.mjs penalize <gameId> <cheater>`. That
  gives the cheater's unwithdrawn winnings from that game to the opponent and corrects both records.
- Look up an account: `docker compose exec risk node tools/risk/risk-watch.mjs status <address>`

Before a penalty the accounts stay frozen; if nobody acts, the freeze ends by itself when it runs out.

## Watching it work

Discord only hears about flags. The log hears everything: each finished game as it is sent to the
anti-cheat service, a line for every move as the service judged it, each side's verdict, and each player's
rating from our games next to their chess.com rating.

From your Mac's Terminal:

1. `ssh quantic-vps` (logs you into the server)
2. `cd ~/awaychess-risk`
3. `docker compose logs -f --tail 50 risk | grep -E "anti-cheat|rating"`

It shows the last 50 matching lines, then new ones as they come. Press **Ctrl+C** to stop watching (the
service keeps running), and `exit` to leave the server. A game appears within 5 minutes of finishing, if it
had at least 20 half-moves (10 each) and a clock.

What the lines say:

```
anti-cheat: game 42, 86 moves, 10+5, sent
anti-cheat: game 42 12. Nf3 (engine: Bc4) loss 35 accuracy 81 2.1s human 40% [unusual]
anti-cheat: game 42 white 0x1673…96BC: clean, cheat score 4/100, 38% engine moves over 30 counted, moves look like 1350-1500
rating: 0x1673…96BC 1420 ± 118 over 17 game(s), settled; chess.com 1350 (+70)
```

- A move line: the move, the engine's choice if different, how much it lost (centipawns), accuracy, thinking
  time, how likely a human of that rating was to play it, and tags (book, only move, blunder, engine's first
  choice, unusual).
- A rating line: strength from Away Chess games, with everyone else's linked chess.com rating as a
  reference but never the player's own, so the two can be compared. "Still settling" until it is sure to
  about 130 points, usually 15 to 20 games. A settled rating 300 or more above the chess.com rating they
  linked is posted to Discord once, as a **Rating check**: not a flag, a prompt to look.

Every player at once: `docker compose exec risk node tools/risk/risk-watch.mjs ratings`.
