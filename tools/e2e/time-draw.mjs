// The draw when time runs out against too little to checkmate with: White takes everything but Black's king,
// Black's clock runs out, and the game settles itself as a draw. Runs against a LOCAL hardhat chain, like
// core-flows.mjs:
//   node tools/e2e/time-draw.mjs
import { chromium } from "playwright";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const SHOTS = process.env.SHOTS_DIR;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
const step = (msg) => console.log("-", msg);
const errors = [];
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};
async function player(n, phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } : { viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => (localStorage.setItem("degenchess.view", "2d"), localStorage.setItem("awaychess.welcome", "done")));
  const page = await ctx.newPage();
  await page.clock.install();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  page.on("pageerror", (e) => errors.push(`P${n}: ${e.message.slice(0, 300)}`));
  await page.goto(APP);
  await page.getByLabel("Username").fill(`q${n}_${Date.now().toString(36).slice(-6)}`);
  await page.getByText("Available").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Play now", exact: true }).first().click();
  await page.getByText("Creating your account: done").waitFor({ timeout: 60000 });
  return { page, n, phone };
}
const shot = (p, name) => (SHOTS ? p.page.screenshot({ path: `${SHOTS}/time-${name}.png` }) : null);
const playing = (p) => p.page.getByText("White to move").first().waitFor({ timeout: 30000 });

const white = await player(1);
const black = await player(2);

const rpc = (method, params = []) => fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
const chainNow = async () => Number((await rpc("eth_getBlockByNumber", ["latest", false])).result.timestamp);
const tusd = async (p) => Number((await p.page.locator("header").innerText()).match(/([\d.]+) tUSD/)?.[1]);
async function openGame() {
  await white.page.evaluate(() => window.next.router.push("/"));
  await white.page.getByRole("button", { name: /^3 \+ 2/ }).first().click();
  await white.page.getByRole("button", { name: "White", exact: true }).click();
  await white.page.getByRole("button", { name: "Create Game", exact: true }).click();
  await white.page.waitForURL(/game=\d+/, { timeout: 60000 });
  await black.page.goto(white.page.url());
  await black.page.getByRole("button", { name: /^Join as Black/ }).first().click();
  for (const p of [white, black]) await playing(p);
}

step("No first move from White: the clocks wait, and after two minutes Black calls the game off");
await black.page.getByText(/100 tUSD/).first().waitFor({ timeout: 30000 }).catch(() => {});
const blackBefore = await tusd(black);
await openGame();
await black.page.getByText(/has (\d+m )?\d+s for their first move/).waitFor({ timeout: 30000 });
check((await black.page.getByText("the clocks start after both first moves").count()) > 0, "Black is told the clocks start after both first moves");
check((await black.page.getByText("3:00").count()) >= 2, "both clocks stand at 3:00");
await rpc("evm_increaseTime", [130]);
await rpc("evm_mine");
await black.page.clock.setSystemTime((await chainNow()) * 1000);
await black.page.getByRole("button", { name: "Call it off & refund both" }).click();
await black.page.getByText("Called off: a first move didn't come in time. Both stakes went back.").waitFor({ timeout: 60000 });
await shot(black, "called-off");
await black.page.evaluate(() => window.next.router.push("/"));
await black.page.locator("header").getByText(/tUSD/).first().waitFor({ timeout: 30000 });
for (let i = 0; i < 30 && (await tusd(black)) !== blackBefore; i++) await black.page.waitForTimeout(1000);
check((await tusd(black)) === blackBefore, `Black has the stake back (${blackBefore} tUSD)`);

step("White opens a 3 + 2 board, Black joins from the link");
await openGame();

step("Out of time against a bare king: a draw, settled by itself");
const line = "h2h4 g7g5 h4g5 a7a5 h1h7 b7b5 h7h8 d7d5 h8g8 a8a6 g8f8 e8d7 f8d8 d7c6 d8d5 c8h3 d5b5 f7f5 b5f5 c6d6 f5a5 h3e6 a5a6 d6d5 a6e6 d5c4 e6e7 c4b5 e7c7 b8c6 c7c6 b5b4".split(" ");
let ply = 0;
for (const m of line) {
  const p = ply++ % 2 === 0 ? white : black;
  const [from, to] = [m.slice(0, 2), m.slice(2)];
  await p.page.waitForTimeout(350);
  await p.page.dragAndDrop(`[data-square="${from}"] [data-piece]`, `[data-square="${to}"]`);
  for (const q of [white, black]) await q.page.getByText(`ply ${ply + 1} `).first().waitFor({ timeout: 20000 });
}
check((await black.page.locator('[data-square] [data-piece^="b"]').count()) === 1, "Black has only a king");
await rpc("evm_increaseTime", [600]);
await rpc("evm_mine");
const now = Number((await rpc("eth_getBlockByNumber", ["latest", false])).result.timestamp);
// Only White's clock moves on, so White alone settles it: the one who ran out of time can.
await white.page.clock.setSystemTime(now * 1000);
await white.page.clock.fastForward(2000);
await white.page.getByText("Out of time: a draw").waitFor({ timeout: 10000 }).then(() => shot(white, "time-draw"), () => undefined);
for (const p of [white, black]) await p.page.getByText("Finished - Draw").first().waitFor({ timeout: 30000 });
check(true, "both see the draw");
await shot(black, "draw-finished");

await browser.close();
check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" / ") : ""}`);
console.log("TIME DRAW OK");
