// The anti-cheat launch policy, end to end on a LOCAL hardhat chain, with a stand-in for the anti-cheat
// service whose answers the test chooses:
//   1. a Hold freezes the player and puts the flag on their record;
//   2. a reviewer's `clear` unfreezes them and takes the flag off;
//   3. while the service is down, players with games waiting go to level 0 (the longest payout hold).
// Our own Stockfish check is off here (no binary), and only alerts anyway.
//   npx hardhat node & npm run deploy:local, then with NEXT_PUBLIC_CONTRACT_ADDRESS and NEXT_PUBLIC_TOKEN_ADDRESS set:
//   node tools/e2e/risk-policy.mjs
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chess } from "chess.js";
import { createPublicClient, createWalletClient, http, maxUint256, parseAbi, parseUnits, zeroAddress } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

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

// The stand-in service. `verdict.white` / `verdict.black` are the flags it gives; `down` makes it answer 503.
const service = { down: false, verdict: { white: "clean", black: "clean" }, players: {} };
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
    if (req.method === "POST") return send(200, {});
    const game = url.pathname.match(/^\/v1\/games\/([^/]+)$/);
    if (game) {
      const ids = service.players[decodeURIComponent(game[1])];
      const side = (s) => ({ playerId: ids[s], flag: service.verdict[s], cheatScore: service.verdict[s] === "clean" ? 10 : 80, countedMoves: 8, engineMatchPct: 90, moveCheck: { points: 9, holdAt: 8 }, reasons: ["stand-in verdict"], moves: [] });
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
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log("RISK POLICY OK");
