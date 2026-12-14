"use strict";
// Starts the service with settings its own entry point doesn't offer: how many engines to run (it defaults to
// 6, for a 10-core laptop), and no falling back to a well-known key.
const { start } = require("./src/api/server");

const key = process.env.ANTICHEAT_KEY;
if (!key || key.length < 24) {
  console.error("ANTICHEAT_KEY must be set to a long random value");
  process.exit(1);
}
start({ port: 4400, host: "0.0.0.0", key, dataDir: process.env.DATA_DIR, engines: Number(process.env.ENGINES) || 1 })
  .then((s) => {
    console.log(`anti-cheat on port ${s.port}, ${s.analyser.hasMaia ? "Maia and Stockfish" : "Stockfish only: MAIA IS MISSING"}`);
    // Without Maia there is no move-by-move check, which is the reason to run this at all.
    if (!s.analyser.hasMaia && process.env.MAIA !== "0") process.exit(1);
  })
  .catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
