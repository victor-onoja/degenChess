// The anti-cheat launch policy, end to end on a LOCAL hardhat chain, with a stand-in for the anti-cheat
// service whose answers the test chooses:
//   1. a Hold freezes the player and puts the flag on their record;
//   2. a reviewer's `clear` unfreezes them and takes the flag off;
//   3. while the service is down, players with games waiting go to level 0 (the longest payout hold);
//   4. a player who leaves the page on the critical moves (the website's focus record, in a stand-in store) is
//      flagged and kept from promotion, not frozen; the service is told about each watched move; and a
//      player's report is posted with the verdict and the focus record.
// Our own Stockfish check is off here (no binary), and only alerts anyway.
//   npx hardhat node & npm run deploy:local, then with NEXT_PUBLIC_CONTRACT_ADDRESS and NEXT_PUBLIC_TOKEN_ADDRESS set:
//   node tools/e2e/risk-policy.mjs
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { createPublicClient, createWalletClient, http, maxUint256, parseAbi, parseUnits, zeroAddress } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { focusKey, reportsKey } from "../../src/lib/fairPlay.ts";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const CHESS = process.env.NEXT_PUBLIC_CONTRACT_ADDRESS;
const TOKEN = process.env.NEXT_PUBLIC_TOKEN_ADDRESS;
if (!CHESS || !TOKEN) throw new Error("set NEXT_PUBLIC_CONTRACT_ADDRESS and NEXT_PUBLIC_TOKEN_ADDRESS (from npm run deploy:local)");

const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};
const step = (msg) => console.log("-", msg);

// Hardhat's default accounts: 0 deploys (the owner), 1 and 2 play, 5 is the risk service's key.
const MNEMONIC = "test test test test test test test test test test test junk";
const account = (i) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
const [owner, white, black, risk] = [account(0), account(1), account(2), account(5)];
const pub = createPublicClient({ chain: hardhat, transport: http(RPC) });
const wallet = (a) => createWalletClient({ account: a, chain: hardhat, transport: http(RPC) });
const chessAbi = parseAbi([
  "function createGame(uint256 stake, address key, uint32 base, uint32 increment)",
  "function joinGame(uint256 id, address key) payable",
  "function makeMove(uint256 id, uint16 move)",
  "function resign(uint256 id)",
  "function gameCount() view returns (uint256)",
  "function setRiskOperator(address operator)",
  "function setTrustTier(address[] players, uint8 tier)",
  "function limitsOf(address) view returns (uint8 tier, uint256 maxStake, uint32 payoutHold, uint64 frozen)",
]);
const tokenAbi = parseAbi(["function approve(address, uint256) returns (bool)"]);
const write = async (a, address, abi, functionName, args) => {
  const hash = await wallet(a).writeContract({ address, abi, functionName, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
};
const limits = async (a) => {
  const [tier, , , frozen] = await pub.readContract({ address: CHESS, abi: chessAbi, functionName: "limitsOf", args: [a.address] });
  return { tier, frozen: Number(frozen) };
};
const now = async () => Number((await pub.getBlock()).timestamp);

// A real opening, so the moves are legal chess for the risk service.
const LINE = "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 c4 c6".split(" ");
const SQ = (s) => (s.charCodeAt(0) - 97) + (Number(s[1]) - 1) * 8;
async function playGame() {
  const id = await pub.readContract({ address: CHESS, abi: chessAbi, functionName: "gameCount" });
  await write(white, CHESS, chessAbi, "createGame", [parseUnits("1", 6), zeroAddress, 180, 2]);
  await write(black, CHESS, chessAbi, "joinGame", [id, zeroAddress]);
  const game = new Chess();
  for (const san of LINE) {
    const m = game.move(san);
    await write(game.turn() === "b" ? white : black, CHESS, chessAbi, "makeMove", [id, SQ(m.from) | (SQ(m.to) << 6)]);
  }
  await write(black, CHESS, chessAbi, "resign", [id]);
  return id;
}

// The stand-in service. `verdict.white` / `verdict.black` are the flags it gives; `down` makes it answer 503;
// `critical` are the plies it calls critical (each then the engine's first choice). `moves` keeps what it was sent.
const service = { down: false, verdict: { white: "clean", black: "clean" }, players: {}, critical: [], moves: {} };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const send = (code, json) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(json));
    if (service.down) return send(503, { error: { code: "down" } });
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" && url.pathname === "/v1/games") {
      const start = JSON.parse(body);
      service.players[start.gameId] = { white: start.white.playerId, black: start.black.playerId };
      return send(201, {});
    }
    const posted = url.pathname.match(/^\/v1\/games\/([^/]+)\/moves$/);
    if (req.method === "POST" && posted) (service.moves[decodeURIComponent(posted[1])] ??= []).push(JSON.parse(body));
    if (req.method === "POST") return send(200, {});
    const game = url.pathname.match(/^\/v1\/games\/([^/]+)$/);
    if (game) {
      const ids = service.players[decodeURIComponent(game[1])];
      const moves = (s) =>
        LINE.map((san, i) => ({ ply: i + 1, san, critical: service.critical.includes(i + 1), top1: service.critical.includes(i + 1) })).filter((m) => m.ply % 2 === (s === "white" ? 1 : 0));
      const side = (s) => ({ playerId: ids[s], flag: service.verdict[s], cheatScore: service.verdict[s] === "clean" ? 10 : 80, countedMoves: 8, engineMatchPct: 90, moveCheck: { points: 9, holdAt: 8 }, reasons: ["stand-in verdict"], moves: moves(s) });
      return send(200, { status: "done", players: { white: side("white"), black: side("black") } });
    }
    const player = url.pathname.match(/^\/v1\/players\/([^/]+)$/);
    if (player) {
      const p = decodeURIComponent(player[1]).toLowerCase();
      return send(200, { playerId: p, flag: p === white.address.toLowerCase() ? service.verdict.white : service.verdict.black, gamesAnalysed: 1, reasons: [] });
    }
    send(404, {});
  });
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));

// A stand-in for the website's store (Upstash's REST pipeline): only what the risk service reads.
const db = new Map();
const store = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const out = JSON.parse(body).map(([cmd, key]) => (cmd === "HGETALL" ? { result: db.has(key) ? [...db.get(key)].flat() : [] } : { error: `ERR ${cmd}` }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
});
await new Promise((ok) => store.listen(0, "127.0.0.1", ok));
const dir = mkdtempSync(join(tmpdir(), "risk-policy-"));
const env = {
  ...process.env,
  CHAIN: "localhost",
  CHESS_ADDRESS: CHESS,
  RPC_URL: RPC,
  RISK_PRIVATE_KEY: `0x${Buffer.from(risk.getHdKey().privateKey).toString("hex")}`,
  ANTICHEAT_URL: `http://127.0.0.1:${server.address().port}`,
  ANTICHEAT_KEY: "test",
  STATE_FILE: join(dir, "state.json"),
  KV_REST_API_URL: `http://127.0.0.1:${store.address().port}`,
  KV_REST_API_TOKEN: "test",
  STOCKFISH_PATH: "/nonexistent",
  DISCORD_RISK_WEBHOOK: "",
  DISCORD_ALERTS_WEBHOOK: "",
};
delete env.DISCORD_RISK_WEBHOOK;
delete env.DISCORD_ALERTS_WEBHOOK;
// Async, so the stand-in service in this same process can answer while it runs.
const riskWatch = async (...args) => (await promisify(execFile)(process.execPath, ["--no-warnings", "tools/risk/risk-watch.mjs", ...args], { env, encoding: "utf8" })).stdout;

try {
  step("Set up: the risk key, and both players allowed to stake");
  await write(owner, CHESS, chessAbi, "setRiskOperator", [risk.address]);
  for (const p of [white, black]) await write(p, TOKEN, tokenAbi, "approve", [CHESS, maxUint256]);
  check(true, "risk operator set");

  step("A Hold freezes the player, and the flag goes on their record");
  service.verdict = { white: "hold", black: "clean" };
  const g1 = await playGame();
  const out1 = await riskWatch("once");
  const frozen = await limits(white);
  check(frozen.frozen > (await now()), `White is frozen (until ${new Date(frozen.frozen * 1000).toISOString()})`);
  check((await limits(black)).frozen === 0, "Black, who played clean, is not");
  check(/frozen for \d+h \(anti-cheat hold\)/.test(out1) && out1.toLowerCase().includes(`penalize ${g1} ${white.address.toLowerCase()}`), "the alert says what was done and how to rule");

  step("A reviewer clears White: unfrozen, and the flag comes off");
  await riskWatch("clear", white.address);
  check((await limits(white)).frozen <= (await now()), "White is unfrozen");
  service.verdict = { white: "clean", black: "clean" };
  const out2 = await riskWatch("once");
  check(out2.includes("cleared by a reviewer"), "the watcher takes the flag off on its next pass");

  step("The service goes down: players with games waiting go to the longest payout hold");
  await write(risk, CHESS, chessAbi, "setTrustTier", [[white.address, black.address], 2]);
  service.down = true;
  await playGame();
  await riskWatch("once");
  check((await limits(white)).tier === 2, "one pass down: nothing yet (a blip)");
  const out3 = await riskWatch("once");
  check((await limits(white)).tier === 0 && (await limits(black)).tier === 0, "two passes down: both players are at level 0");
  check(out3.includes("holding payouts"), "and it says so");
  service.down = false;
  const out4 = await riskWatch("once");
  check(out4.includes("Anti-cheat service is back"), "when it answers again the waiting game is checked");

  step("Leaving the page on the critical moves: flagged and kept from promotion, not frozen");
  await write(risk, CHESS, chessAbi, "setTrustTier", [[white.address], 1]);
  service.critical = [11, 15, 19];
  const g3 = await playGame();
  // White's device recorded from move 1, and White left the page on each critical move.
  db.set(focusKey(31337, CHESS, String(g3)), new Map([["1", "0:0:0"], ["11", "1:6000:6000"], ["15", "1:5000:5000"], ["19", "2:9000:4000"]]));
  db.set(reportsKey(31337, CHESS), new Map([[`${g3}:${black.address.toLowerCase()}`, JSON.stringify({ game: String(g3), by: black.address.toLowerCase(), against: white.address.toLowerCase(), reason: "engine", note: "long pauses", at: new Date().toISOString() })]]));
  const out5 = await riskWatch("once");
  const sent = service.moves[Object.keys(service.players).find((k) => k.endsWith(`:${g3}`))];
  check(sent.find((m) => m.ply === 11).away?.count === 1 && sent.find((m) => m.ply === 3).away?.count === 0 && sent.find((m) => m.ply === 2).away === undefined, "the anti-cheat service is told about each watched move (and not Black's, unwatched)");
  check(out5.includes("leaves the page on critical moves") && out5.includes("engine's first choice on 3 critical moves"), "the alert says White left the page on the critical moves");
  check(/left the page on 100% of critical moves \(3 of 3\) against 0% of other moves/.test(out5), "and compares it with their other moves");
  check(out5.includes("[left the page 1x, 6.0s"), "the move log marks the moves they left the page on");
  check((await limits(white)).frozen <= (await now()), "White is not frozen for it");
  const report = out5.split("\n").find((l) => l.includes("Fair-play report")) ?? "";
  check(report.includes("Anti-cheat: clean in this game") && report.includes("on 3 of 3 critical moves"), "Black's report is posted with the verdict and the focus record");
  const focusFlags = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).flags.filter((f) => f.kind === "focus" && f.players.includes(white.address.toLowerCase()));
  check(focusFlags().length === 1, "it goes on White's record, which keeps them from promotion");
  await riskWatch("clear", white.address);
  await riskWatch("once");
  check(focusFlags().length === 0, "a reviewer's clear takes it off");
} finally {
  server.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log("RISK POLICY OK");
