# Uptime watcher

A small script on the server, run by cron every two minutes. It posts to Discord when:

- **the website** stops answering: `/api/health` does not return 200;
- **a wallet runs low**: the faucet, the referee or the risk service (as `/api/health` reports them);
- **the referee, the risk service, the anti-cheat service or the notifier** is down: its container is not
  running, or it has stopped making progress. Each service writes a state file on every loop (the referee
  and the notifier every few seconds, the risk service every five minutes). If the file is older than 3
  minutes (referee, notifier) or 20 minutes (risk service), the service is stuck. The anti-cheat service
  has its own Docker health check instead.

A check has to fail twice in a row before it counts, so one network blip stays quiet. While something stays
down it reminds every 6 hours, and it says when it is back and how long it was down.

It needs `bash`, `curl`, `jq` and access to `docker` (the user is in the `docker` group). It has no keys of
its own and changes nothing.

## Set up

Copy this folder to the server (for example `~/awaychess-uptime`), then create `.env`:

```
UPTIME_WEBHOOK=https://discord.com/api/webhooks/...
# optional
# SITE_URL=https://awaychess.com          (default https://test.awaychess.com)
# REPEAT_SECONDS=21600
# SERVICES="Referee|degenchess-referee-referee-1|/state/referee-state.json|180
# Risk service|awaychess-risk-risk-1|/state/risk-state.json|1200
# Anti-cheat|awaychess-anticheat-anticheat-1||
# Notifier|awaychess-notify-notify-1|/state/notify-state.json|180"
```

Then `./install.sh`: it adds the cron line, sends a test message and runs the first check.

- Run a check by hand: `./uptime.sh` (output goes to `uptime.log` when cron runs it)
- Stop it: `crontab -e` and delete the `uptime.sh` line
- Mainnet: add a second copy of this folder with `SITE_URL=https://awaychess.com` and the mainnet
  container names in `SERVICES`, or list all four services in one copy.

For the low-balance part on mainnet, set `REFEREE_WALLET` and `RISK_WALLET` in Vercel to the mainnet
addresses; without them `/api/health` leaves those wallets out.
