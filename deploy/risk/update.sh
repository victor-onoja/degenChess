#!/bin/sh
# Rebuild from the latest master and restart. Run from this folder on the server.
set -e
docker network inspect awaychess >/dev/null 2>&1 || docker network create awaychess >/dev/null
docker compose build --build-arg CACHE_BUST="$(date +%s)"
docker compose up -d
docker compose logs --tail 20 risk
