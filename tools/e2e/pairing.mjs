// Quick pairing, and the draw when time runs out against too little to checkmate with. Three players: one
// waits and another is seated with them; two look at the same instant; two go for the same seat; one walks
// away. Runs against a LOCAL hardhat chain, like core-flows.mjs:
//   node tools/e2e/pairing.mjs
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
const shot = (p, name) => (SHOTS ? p.page.screenshot({ path: `${SHOTS}/pair-${name}.png` }) : null);
const home = async (p) => {
  await p.page.evaluate(() => window.next.router.push("/"));
  await p.page.getByRole("button", { name: "Find an opponent", exact: true }).waitFor({ timeout: 30000 });
};
const clock = (p, c) => p.page.getByRole("button", { name: new RegExp(`^${c.replace(/\+/g, "\\+")}`) }).first().click();
const find = async (p) => {
  await p.page.getByRole("button", { name: "Find an opponent", exact: true }).click();
  await p.page.waitForURL(/game=\d+/, { timeout: 60000 });
  return p.page.url();
};
const waiting = (p) => p.page.getByText("Looking for an opponent at").waitFor({ timeout: 30000 });
const playing = (p) => p.page.getByText("White to move").first().waitFor({ timeout: 30000 });
const balance = async (p) => (await p.page.locator("header").innerText()).match(/([\d.]+) tUSD/)?.[1];
const side = async (p) => ((await p.page.locator("body").innerText()).match(/White · [^|\n]*\(you\)/) ? "w" : "b");

const a = await player(1);
const b = await player(2);
const c = await player(3, true);

step("One waits, the next player with the same settings is seated with them");
for (const p of [a, b, c]) await clock(p, "3 + 2");
const first = await find(a);
await waiting(a);
await shot(a, "waiting");
await c.page.getByText("Looking for an opponent now").waitFor({ timeout: 30000 });
await c.page.getByText("Someone is waiting for this game right now.").waitFor({ timeout: 30000 });
await c.page.getByRole("button", { name: "Find an opponent", exact: true }).scrollIntoViewIfNeeded();
await shot(c, "yard-phone");
await shot(b, "yard-desktop");
check((await find(b)) === first, "the second player lands in the first player's game, not a new one");
for (const p of [a, b]) await playing(p);
check((await side(a)) !== (await side(b)), "one is White and one is Black");

step("Different settings are not paired, but each can see the other");
await home(a);
await home(b);
await clock(a, "5 + 3");
await clock(b, "10 + 5");
const five = await find(a);
await waiting(a);
const ten = await find(b);
check(five !== ten, "5 + 3 and 10 + 5 open separate boards");
await c.page.getByRole("button", { name: /1 tUSD\s*10 \+ 5/ }).waitFor({ timeout: 30000 });
check(true, "the third player sees them waiting, with their stake and clock");

step("Someone who has left is not offered");
await home(a); // leaves the 5 + 3 board open on the contract
await b.page.getByRole("button", { name: "Cancel & Refund" }).click();
await b.page.getByText("This game was cancelled and refunded.").waitFor({ timeout: 60000 });
await home(b);
await clock(b, "5 + 3");
await b.page.waitForTimeout(1500);
const fresh = await find(b);
check(fresh !== five, "a player who walked away is not paired: the next one gets a new board");
await waiting(b);

step("Two players go for the same seat: one gets it, the other waits for the next");
await home(a);
await clock(a, "5 + 3");
await clock(c, "5 + 3");
const [ua, uc] = await Promise.all([find(a), find(c)]);
check((ua === fresh) !== (uc === fresh), "exactly one of them took the seat");
const spare = ua === fresh ? c : a;
const seated = ua === fresh ? a : c;
await playing(seated);
await waiting(spare);
check(true, "the other is at a new board, still looking");
await spare.page.getByRole("button", { name: "Cancel & Refund" }).click();
await spare.page.getByText("This game was cancelled and refunded.").waitFor({ timeout: 60000 });

step("Two start looking at the same instant: the newer board's player is offered the older one's seat");
const [x, y] = [a, b];
for (const p of [x, y]) {
  await home(p);
  await clock(p, "3 + 2");
}
// Neither can see the other yet, as when both press within the same second.
for (const p of [x, y]) await p.page.route("**/api/seek**", (r) => (r.request().method() === "GET" ? r.fulfill({ json: { games: [] } }) : r.continue()));
const [ux, uy] = await Promise.all([find(x), find(y)]);
check(ux !== uy, "both opened a board");
for (const p of [x, y]) await p.page.unroute("**/api/seek**");
const num = (u) => Number(new URL(u).searchParams.get("game"));
const [older, newer] = num(ux) < num(uy) ? [x, y] : [y, x];
const join = newer.page.getByRole("button", { name: /is waiting for the same game\. Join them$/ });
await join.waitFor({ timeout: 30000 });
await shot(newer, "switch");
check((await older.page.getByRole("button", { name: /Join them$/ }).count()) === 0, "only one of them is asked to move");
await join.click();
for (const p of [older, newer]) await playing(p);
check(older.page.url() === newer.page.url(), "they are in the same game");

step("Out of time against a bare king: a draw, settled by itself");
const white = (await side(older)) === "w" ? older : newer;
const black = white === older ? newer : older;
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
const rpc = (method, params = []) => fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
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
console.log("PAIRING OK");
