#!/usr/bin/env bash
# Uptime watcher for Away Chess. Run by cron every two minutes on the server (see README.md).
# Checks the website, the referee and the risk service, and posts to Discord when one goes down,
# every few hours while it stays down, and once when it recovers. A check must fail twice in a row
# before it counts as down, so a single network blip stays quiet.
#
#   ./uptime.sh         run every check once
#   ./uptime.sh test    send a test message to the webhook
set -u
cd "$(dirname "$0")"
[ -f .env ] && . ./.env

SITE_URL="${SITE_URL:-https://test.awaychess.com}"
# name|container|heartbeat file inside it|seconds before it counts as stuck
# Leave the file empty (name|container||) for a container with its own Docker health check.
SERVICES="${SERVICES:-Referee|degenchess-referee-referee-1|/state/referee-state.json|180
Risk service|awaychess-risk-risk-1|/state/risk-state.json|1200
Anti-cheat|awaychess-anticheat-anticheat-1||
Notifier|awaychess-notify-notify-1|/state/notify-state.json|180}"
REPEAT_SECONDS="${REPEAT_SECONDS:-21600}" # remind every 6 hours while something stays down
STATE_DIR="${STATE_DIR:-./state}"
mkdir -p "$STATE_DIR"
now=$(date +%s)

post() { # title, description, colour
  [ -n "${UPTIME_WEBHOOK:-}" ] || { echo "no UPTIME_WEBHOOK: $1: $2"; return; }
  jq -n --arg t "$1" --arg d "$2" --argjson c "$3" --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    '{username: "Away Chess uptime", allowed_mentions: {parse: []}, embeds: [{title: $t, description: $d, color: $c, timestamp: $ts}]}' |
    curl -sS -m 15 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d @- "$UPTIME_WEBHOOK" |
    { read -r code; case "$code" in 2*) echo "$(date -u +%FT%TZ) sent: $1" ;; *) echo "$(date -u +%FT%TZ) webhook answered ${code:-nothing}: $1" ;; esac; }
}

human() { # seconds -> "3 h 12 min"
  local s=$1
  if [ "$s" -ge 3600 ]; then echo "$((s / 3600)) h $(((s % 3600) / 60)) min"; else echo "$((s / 60)) min"; fi
}

# State per check, one line: failures down_since last_alert
record() { # key, ok (1/0), problem text
  local key=$1 ok=$2 problem=$3 file="$STATE_DIR/$1"
  local fails=0 since=0 alerted=0
  [ -f "$file" ] && read -r fails since alerted <"$file"
  if [ "$ok" = 1 ]; then
    if [ "$since" -gt 0 ]; then
      post "$key is back" "It was down for $(human $((now - since)))." 3066993
    fi
    echo "0 0 0" >"$file"
    return
  fi
  fails=$((fails + 1))
  if [ "$fails" -ge 2 ]; then
    if [ "$since" -eq 0 ]; then
      since=$now
      post "$key is down" "$problem" 14251087
      alerted=$now
    elif [ $((now - alerted)) -ge "$REPEAT_SECONDS" ]; then
      post "$key is still down" "$problem Down for $(human $((now - since)))." 14251087
      alerted=$now
    fi
  fi
  echo "$fails $since $alerted" >"$file"
}

if [ "${1:-}" = "test" ]; then
  post "Uptime watcher: test" "Messages about the site, the referee and the risk service will arrive here." 3447003
  exit 0
fi

# 1. The website, through /api/health (it also reads the wallets the game depends on).
body=$(curl -sS -m 20 -w '\n%{http_code}' "$SITE_URL/api/health" 2>&1)
code=$(printf '%s' "$body" | tail -n1)
json=$(printf '%s' "$body" | sed '$d')
if [ "$code" = 200 ]; then
  record "Website" 1 ""
else
  record "Website" 0 "$SITE_URL/api/health answered ${code:-nothing}. Players may not be able to load the game."
fi

# 2. Low wallets, as reported by the site. Each wallet is its own check, so it alerts once and again on refill.
if [ "$code" = 200 ]; then
  printf '%s' "$json" | jq -c '.wallets[]?' 2>/dev/null | while read -r w; do
    name=$(printf '%s' "$w" | jq -r .name)
    if [ "$(printf '%s' "$w" | jq -r .low)" = true ]; then
      record "$name wallet" 0 "$(printf '%s' "$w" | jq -r '"Only \(.mon) MON left at `\(.address)`. If it runs dry, \(.matters)."')"
    else
      record "$name wallet" 1 ""
    fi
  done
fi

# 3. The services: the container is running, and its heartbeat file has been written recently.
printf '%s\n' "$SERVICES" | while IFS='|' read -r name container file limit; do
  [ -n "$name" ] || continue
  running=$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)
  if [ "$running" != true ]; then
    record "$name" 0 "Container \`$container\` is not running. On the server: \`docker compose up -d\` in its folder, then check \`docker compose logs\`."
    continue
  fi
  if [ -z "$file" ]; then
    if [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container" 2>/dev/null)" = unhealthy ]; then
      record "$name" 0 "Container \`$container\` is running but failing its health check. Try \`docker compose restart\` in its folder."
    else
      record "$name" 1 ""
    fi
    continue
  fi
  written=$(docker exec "$container" stat -c %Y "$file" 2>/dev/null || echo 0)
  age=$((now - written))
  if [ "$written" -eq 0 ] || [ "$age" -gt "$limit" ]; then
    record "$name" 0 "Container \`$container\` is running but has not made progress for $(human "$age") (it may be stuck on the RPC). Try \`docker compose restart\` in its folder."
  else
    record "$name" 1 ""
  fi
done
