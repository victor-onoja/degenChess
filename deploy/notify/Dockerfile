# The Away Chess notifier (tools/notify/notify.mjs) as a container: sends the notifications players asked
# for when someone sits down at their board, a cup opponent opens their game, or a tournament they joined is about to start.
# See deploy/notify/README.md.
FROM node:24-trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

ARG REPO=https://github.com/victor-onoja/degenChess.git
ARG REF=master
ARG CACHE_BUST=0
WORKDIR /app
RUN git clone --depth 1 --branch "$REF" "$REPO" . \
    && rm package.json package-lock.json && npm init -y >/dev/null && npm pkg set type=module \
    && npm install --no-audit --no-fund viem@2.57.0 web-push@4.0.0
# type=module: the tools import src/*.ts as ES modules (npm init now writes type=commonjs).

ENV STATE_FILE=/state/notify-state.json
CMD ["node", "--no-warnings", "tools/notify/notify.mjs"]
