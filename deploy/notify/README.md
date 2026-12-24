# Notifier on a server

Runs `tools/notify/notify.mjs` in a container next to the referee. Every few seconds it reads the game
contract's new events and sends a notification to the players who asked for one on the website:

- **My games**: someone sat down at your board; a cup opponent opened a game you can take; your move, in a
  game without a clock.
- **My tournaments**, only to the players in one: 30, 5 and 1 minute before the start time its host picked
  on the website (the host too, to press Start), and when the host starts it. Only once at least two
  players have joined: until then it isn't on. Never to a player on a break they
  chose (`selfExcludedUntil`). A tournament without a start time has no reminder.

Nothing else, and never anything promotional: players turn notifications on for their own games, and the
first unwanted message is the one that makes them turn them off.

## How it fits together

```
browser ── signs up (passkey-signed) ──> /api/push (Vercel) ──> Upstash Redis <── reads ── notifier (here)
   ^                                                                                         │
   └────────────── push service (Google, Mozilla, Apple, Microsoft) <── encrypted push ──────┘
```

The website stores each device's push address in Upstash; the notifier reads it and sends to it. Start
times are there too: the contract has none, so the host signs one and `/api/starts` checks on-chain that
they are the host before saving it. Only the
four browser push services are accepted, on the way in and again before sending, so a sign-up can never
make this server call an address inside our own network.

## Set up

1. In Vercel: Storage, create an Upstash Redis database (the free plan is plenty) and connect it to the
   project. That adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` to the website.
2. Make a VAPID key pair (the notifier's signing key for push services), once per site:

   ```
   npx web-push generate-vapid-keys
   ```

   The public key goes in Vercel as `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (redeploy after). Both go in this
   folder's `.env`. Keep the private key off the website and out of the repo.
3. On the server, copy this folder, then create `.env`:

   ```
   KV_REST_API_URL=https://...upstash.io
   KV_REST_API_TOKEN=...
   VAPID_PUBLIC_KEY=B...
   VAPID_PRIVATE_KEY=...
   # optional
   # VAPID_SUBJECT=https://awaychess.com   (default https://test.awaychess.com)
   # CHAIN=monad                           (mainnet; testnet by default)
   # CHESS_ADDRESS=0x...                   (defaults to src/deployments.ts)
   # NOTIFY_DRY_RUN=1                      (log what would be sent, send nothing)
   ```

4. `./update.sh`

Changing the VAPID keys later turns off every device's notifications (each browser has to sign up
again), so keep the pair.

## Checking it

`docker compose logs -f notify` shows each notification sent ("game 12: told 0xabcd…1234 someone sat
down") and each device forgotten because its push service said it is gone. The uptime watcher
(`../uptime`) checks that its state file keeps being written.
