# Anti-cheat service on a server

Runs the private `awaychess-anticheat` service (Stockfish plus Maia-2, a model of how humans play) next to
the risk service. After each finished game the risk service sends it the moves, the time spent on each and
the players' ratings, then reads back a verdict for the game and for each account. **It only advises.**

```
game contract ──► risk service (tools/risk) ──► anti-cheat ──► verdict ──► Discord
```

- `tools/risk/times.mjs` recovers move times from the chain, `ratings.mjs` rates players from our own games
  (starting from chess.com when an account is linked), and `anticheat.mjs` talks to the service.
- The account's standing matters more than one game. In our own check, an account playing only Stockfish's
  moves looked clean in most single games and was still on watch by its second game.

## Set up

From your own computer, with the service's repo at `~/personal/awaychess-anticheat`:

```
./push.sh            # sends its committed source to the server, builds and starts it
```

The first run makes a random `ANTICHEAT_KEY` in `~/awaychess-anticheat/.env` on the server. Put the same key in
`~/awaychess-risk/.env` with `ANTICHEAT_URL=http://anticheat:4400`, then run `./update.sh` there.

It listens on the private `awaychess` Docker network and on the server's own localhost, never publicly. It
uses one engine by default (`ENGINES` in `.env`), about 35 seconds a game, and is limited to 2 cores and 2.5 GB.

## Modes (`ANTICHEAT_MODE` on the risk service)

- `trial` (default): verdicts go to Discord and nothing else happens.
- `review`: a hold or worse also goes on the account's record, so it isn't promoted until someone looks.

Neither freezes an account or holds money. Move to `review` after about 200 real games show how often honest
players are flagged.

## Look inside

- `docker compose exec risk node tools/risk/risk-watch.mjs anticheat` (in `~/awaychess-risk`): every verdict so far
- `docker compose logs` here: it must say "Maia and Stockfish"; it refuses to start without Maia
- Start over: `docker compose down -v && docker compose up -d` deletes every player's history
