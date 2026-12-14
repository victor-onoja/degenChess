#!/bin/sh
# Run on your own computer: sends the service's committed source to the server, builds it there and restarts it.
#   ./push.sh [path to awaychess-anticheat] [ssh host] [commit]
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=${1:-$HOME/personal/awaychess-anticheat}
host=${2:-quantic-vps}
ref=${3:-HEAD}
dir=awaychess-anticheat
commit=$(git -C "$repo" rev-parse --short "$ref")
echo "sending $commit to $host:~/$dir"
ssh "$host" "mkdir -p $dir/source.new"
# Only what runs: not the calibration games, the demo or the tests.
git -C "$repo" archive "$commit" package.json src | ssh "$host" "tar -x -C $dir/source.new && rm -rf $dir/source && mv $dir/source.new $dir/source"
scp -q "$here/Dockerfile" "$here/start.cjs" "$here/compose.yml" "$host:$dir/"
ssh "$host" "cd $dir && set -e
  [ -f .env ] || (umask 077; echo ANTICHEAT_KEY=\$(openssl rand -hex 32) > .env)
  docker network inspect awaychess >/dev/null 2>&1 || docker network create awaychess >/dev/null
  echo $commit > DEPLOYED
  docker compose build && docker compose up -d"
