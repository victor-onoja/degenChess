// Fair play in the app, end to end on a LOCAL hardhat chain:
//   1. page focus: White leaves the page during one of their moves; the record reaches the store, signed by the
//      game key, with nothing for the moves nobody left on (after each side's first) and nothing for leaving
//      while the opponent thinks;
//   2. the endpoints refuse records and reports signed by anyone but the players;
//   3. after the game Black reports it from the board, and the risk service posts the report with White's
//      focus record.
// The store (Upstash) is a stand-in run by this script, as in notifications.mjs, so the app must be started with
// KV_REST_API_URL=http://127.0.0.1:8790 KV_REST_API_TOKEN=e2e.
//   node tools/e2e/fair-play.mjs
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { focusKey, focusMessage, reportMessage, reportsKey } from "../../src/lib/fairPlay.ts";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const CHESS = process.env.NEXT_PUBLIC_CONTRACT_ADDRESS;
if (!CHESS) throw new Error("set NEXT_PUBLIC_CONTRACT_ADDRESS (from npm run deploy:local)");
const KV_PORT = 8790;
const CHAIN_ID = 31337;
const step = (msg) => console.log("-", msg);
const errors = [];
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};
const until = async (fn, what, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`FAILED: timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 250));
  }
};

// ---- Stand-in for Upstash: the REST pipeline, in memory ----
const db = new Map();
const kv = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.headers.authorization !== "Bearer e2e" || req.url !== "/pipeline") return res.writeHead(401).end("[]");
    const out = JSON.parse(body).map(([cmd, key, ...a]) => {
      const v = db.get(key);
      switch (cmd) {
        case "HSETNX":
          if (v?.has(a[0])) return { result: 0 };
          db.set(key, (v ?? new Map()).set(a[0], a[1]));
          return { result: 1 };
        case "HGETALL":
          return { result: v ? [...v].flat() : [] };
        case "EXPIRE":
          return { result: v ? 1 : 0 };
        default:
          return { error: `ERR unknown command ${cmd}` };
      }
    });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
});
await new Promise((r) => kv.listen(KV_PORT, "127.0.0.1", r));
const focusOf = (game) => db.get(focusKey(CHAIN_ID, CHESS, game)) ?? new Map();
const reports = () => db.get(reportsKey(CHAIN_ID, CHESS)) ?? new Map();

const browser = await chromium.launch({ channel: "chrome", headless: true });
async function player(n) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => {
    localStorage.setItem("degenchess.view", "2d");
    localStorage.setItem("awaychess.welcome", "done");
    // Headless pages share one window: decide here whether this one is "away" (another tab or app).
    window.__away = false;
    Object.defineProperty(Document.prototype, "visibilityState", { get: () => (window.__away ? "hidden" : "visible"), configurable: true });
    Object.defineProperty(Document.prototype, "hidden", { get: () => window.__away, configurable: true });
    Document.prototype.hasFocus = () => !window.__away;
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  page.on("pageerror", (e) => errors.push(`P${n}: ${e.message.slice(0, 300)}`));
  await page.goto(APP);
  await page.getByLabel("Username").fill(`f${n}_${Date.now().toString(36).slice(-6)}`);
  await page.getByText("Available").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Play now", exact: true }).first().click();
  await page.getByText("Creating your account: done").waitFor({ timeout: 60000 });
  const address = await page.evaluate(() => localStorage.getItem("degenchess.address"));
  return { page, n, address };
}
const setAway = (p, away) => p.page.evaluate((a) => ((window.__away = a), document.dispatchEvent(new Event("visibilitychange"))), away);
const post = (path, body) => fetch(`${APP}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json() }));

const dir = mkdtempSync(join(tmpdir(), "fair-play-"));
try {
  const white = await player(1);
  const black = await player(2);

  step("White opens a 3 + 2 board, Black joins");
  await white.page.getByRole("button", { name: /^3 \+ 2/ }).first().click();
  await white.page.getByRole("button", { name: "White", exact: true }).click();
  await white.page.getByRole("button", { name: "Create Game", exact: true }).click();
  await white.page.waitForURL(/game=\d+/, { timeout: 60000 });
  const game = white.page.url().match(/game=(\d+)/)[1];
  await black.page.evaluate((to) => window.next.router.push(to), new URL(white.page.url()).pathname + new URL(white.page.url()).search);
  await black.page.getByRole("button", { name: /^Join as Black/ }).first().click();
  for (const p of [white, black]) await p.page.getByText("White to move").first().waitFor({ timeout: 30000 });

  let ply = 0;
  const move = async (p, m, watchers = [white, black]) => {
    await p.page.waitForTimeout(300);
    await p.page.dragAndDrop(`[data-square="${m.slice(0, 2)}"] [data-piece]`, `[data-square="${m.slice(2)}"]`);
    ply++;
    for (const q of watchers) await q.page.getByText(`ply ${ply + 1} `).first().waitFor({ timeout: 20000 });
  };

  step("Page focus: only the moves a player left the page on are recorded, after each side's first");
  await move(white, "e2e4");
  await move(black, "e7e5");
  await until(() => focusOf(game).size === 2, "both sides' first records");
  check(focusOf(game).get("1") === "0:0:0" && focusOf(game).get("2") === "0:0:0", "each side's first move is recorded as it was: stayed on the page");
  await setAway(white, true); // White's move: off to another tab for a moment
  await white.page.waitForTimeout(1500);
  await setAway(white, false);
  await move(white, "g1f3");
  const third = await until(() => focusOf(game).get("3"), "White's third-ply record");
  const [count, ms, hidden] = third.split(":").map(Number);
  check(count === 1 && ms >= 1400 && ms < 10000 && hidden === ms, `White's departure is recorded: once, ${ms} ms, hidden all along`);
  await move(black, "b8c6");
  await setAway(black, true); // Black leaves while White thinks: nobody's business
  await move(white, "f1c4", [white]);
  await black.page.waitForTimeout(1500);
  await setAway(black, false);
  await black.page.getByText(`ply ${ply + 1} `).first().waitFor({ timeout: 20000 });
  await move(black, "g8f6");
  await white.page.waitForTimeout(2000);
  check(!focusOf(game).has("4") && !focusOf(game).has("5") && !focusOf(game).has("6"), "no record for moves nobody left on, or for leaving while the opponent thought");

  step("The endpoints refuse anyone but the players");
  const stranger = privateKeyToAccount(generatePrivateKey());
  const fake = { count: 0, ms: 0, hiddenMs: 0 };
  const forged = await post("/api/focus", { game, ply: 5, ...fake, signature: await stranger.signMessage({ message: focusMessage(CHAIN_ID, CHESS, game, 5, fake) }) });
  check(forged.status === 401 && !focusOf(game).has("5"), "a focus record signed by someone else's key is refused");
  const ahead = await post("/api/focus", { game, ply: 40, ...fake, signature: await stranger.signMessage({ message: focusMessage(CHAIN_ID, CHESS, game, 40, fake) }) });
  check(ahead.status === 409, "a record for a move that isn't on the board is refused");
  const issuedAt = new Date().toISOString();
  const strangerReport = await post("/api/report", { game, reason: "engine", note: "", issuedAt, signature: await stranger.signMessage({ message: reportMessage(CHAIN_ID, CHESS, game, "engine", "", issuedAt) }) });
  check(strangerReport.status === 401, "a report from someone who didn't play is refused");

  step("White resigns; Black reports the game from the board");
  await white.page.getByRole("button", { name: "Open panel" }).click(); // the bottom panel is one line during play
  await white.page.getByRole("button", { name: "Resign", exact: true }).click();
  await white.page.getByRole("button", { name: "Yes, resign" }).click();
  await black.page.getByText(/Finished/).first().waitFor({ timeout: 60000 });
  await black.page.getByRole("button", { name: "Report a fair-play concern" }).click();
  const sheet = black.page.getByRole("dialog");
  check((await sheet.getByRole("button", { name: "Moves looked like an engine's" }).getAttribute("aria-pressed")) === "true", "the engine reason is picked to begin with");
  await sheet.getByLabel("Anything to add? (optional)").fill("Long pauses away from the board on the sharp moves");
  await sheet.getByRole("button", { name: "Send report" }).click();
  await black.page.getByText("Reported. A person will look at this game.").waitFor({ timeout: 30000 });
  const stored = JSON.parse(await until(() => reports().get(`${game}:${black.address.toLowerCase()}`), "the stored report"));
  check(stored.against === white.address.toLowerCase() && stored.reason === "engine" && stored.note.startsWith("Long pauses"), "the report is stored: by Black, against White, with the note");
  check((await white.page.getByRole("button", { name: "Report a fair-play concern" }).count()) === 1, "White can report the game too");
  await black.page.reload();
  await black.page.getByText("Reported. A person will look at this game.").waitFor({ timeout: 30000 });
  check(true, "after a reload Black still sees it was reported");

  step("The risk service posts the report with White's focus record");
  const env = { ...process.env, CHAIN: "localhost", CHESS_ADDRESS: CHESS, RPC_URL: RPC, KV_REST_API_URL: `http://127.0.0.1:${KV_PORT}`, KV_REST_API_TOKEN: "e2e", STATE_FILE: join(dir, "state.json"), STOCKFISH_PATH: "/nonexistent" };
  for (const k of ["DISCORD_RISK_WEBHOOK", "DISCORD_ALERTS_WEBHOOK", "ANTICHEAT_URL", "RISK_PRIVATE_KEY"]) delete env[k];
  const { stdout } = await promisify(execFile)(process.execPath, ["--no-warnings", "tools/risk/risk-watch.mjs", "once"], { env, encoding: "utf8" });
  const line = stdout.split("\n").find((l) => l.includes("Fair-play report")) ?? "";
  check(line.includes(`game ${game}:`) && line.includes("Moves looked like an engine's") && line.includes("Long pauses"), "the report is posted with its reason and note");
  check(line.includes("Page focus: left the page on 1 of 3 moves"), "with White's focus record (left on 1 of their 3 moves)");
  check(line.includes(`penalize ${game} ${white.address.toLowerCase()}`), "and how to rule");
  const again = await promisify(execFile)(process.execPath, ["--no-warnings", "tools/risk/risk-watch.mjs", "once"], { env, encoding: "utf8" });
  check(!again.stdout.includes("Fair-play report"), "each report is posted once");

  await browser.close();
  check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" / ") : ""}`);
} finally {
  kv.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log("FAIR PLAY OK");
