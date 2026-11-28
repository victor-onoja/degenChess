#!/bin/sh
# Adds the watcher to this user's crontab (every two minutes) and sends a test message. Safe to run again.
set -e
cd "$(dirname "$0")"
here=$(pwd)
chmod +x uptime.sh
line="*/2 * * * * $here/uptime.sh >> $here/uptime.log 2>&1"
{ crontab -l 2>/dev/null | grep -v "$here/uptime.sh" || true; echo "$line"; } | crontab -
crontab -l | grep -q "$here/uptime.sh" || { echo "could not add the cron line"; exit 1; }
echo "cron: $line"
./uptime.sh test
./uptime.sh && echo "first check done; state in $here/state"
