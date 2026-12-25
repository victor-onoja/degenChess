// The moves chess players expect: premoves (made, cancelled, played at once, dropped when illegal), castling
// by king-onto-rook, a win on time without pressing anything, flipping the board, and how fast the
// opponent's move shows up. Runs against a LOCAL hardhat chain, like core-flows.mjs:
//
//   npx hardhat node, npm run deploy:local, build and start the app against it, then:
//   node tools/e2e/premoves.mjs
import { chromium } from "playwright";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const SHOTS = process.env.SHOTS_DIR;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--enable-gpu", "--use-angle=metal", "--ignore-gpu-blocklist"] });
const step = (msg) => console.log("-", msg);
const errors = [];
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};

async function player(n, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } : { viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem("awaychess.welcome", "done"));
  if (!phone) await ctx.addInitScript(() => localStorage.setItem("degenchess.view", "2d"));
  const page = await ctx.newPage();
  await page.clock.install();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  page.on("pageerror", (e) => errors.push(`P${n}: ${e.message.slice(0, 300)}`));
  await page.goto(APP);
  await page.getByLabel("Username").fill(`m${n}_${Date.now().toString(36).slice(-6)}`);
  await page.getByText("Available").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Play now", exact: true }).first().click();
  await page.getByText("Creating your account: done").waitFor({ timeout: 60000 });
  return { page, n, phone };
}
const shot = (p, name) => (SHOTS ? p.page.screenshot({ path: `${SHOTS}/premove-${name}.png` }) : null);
const idle = (p) => p.page.waitForFunction(() => !document.querySelector(".Toastify__spinner"), null, { timeout: 60000 });
const go = async (p, url) => {
  await p.page.evaluate((path) => window.next.router.push(path), new URL(url, APP).pathname + new URL(url, APP).search);
  await p.page.waitForTimeout(500);
};
const square = (p, s) => p.page.locator(`[data-square="${s}"]`).first();
const tap = (p, s) => (p.phone ? square(p, s).tap() : square(p, s).click());
const drag = (p, from, to) => p.page.dragAndDrop(`[data-square="${from}"] [data-piece]`, `[data-square="${to}"]`);
const on = (p, s, piece) => p.page.locator(`[data-square="${s}"] [data-piece="${piece}"]`).waitFor({ timeout: 15000 });
const text = (p, t) => p.page.getByText(t).first().waitFor({ timeout: 15000 });
async function open(white, black, clock = "5 + 3") {
  await go(white, "/");
  await white.page.getByRole("button", { name: new RegExp(`^${clock.replace(/\+/g, "\\+")}`) }).click();
  await white.page.getByRole("button", { name: "White", exact: true }).click();
  await white.page.getByRole("button", { name: "Create Game", exact: true }).first().click();
  await white.page.waitForURL(/game=\d+/, { timeout: 60000 });
  await idle(white);
  await go(black, white.page.url());
  await black.page.getByRole("button", { name: /^Join as Black/ }).first().click();
  for (const p of [white, black]) await text(p, "White to move");
  // Black does not wait for the payment to finish confirming: a tap in that moment must not be lost.
  await white.page.waitForTimeout(500);
}

const desk = await player(1, false);
const phone = await player(2, true);

step("The opponent's move shows up at once");
await open(desk, phone);
const waits = [];
for (const [p, q, from, to, piece] of [[desk, phone, "e2", "e4", "wP"], [phone, desk, "e7", "e5", "bP"], [desk, phone, "g1", "f3", "wN"], [phone, desk, "b8", "c6", "bN"]]) {
  if (p.phone) {
    await tap(p, from);
    await tap(p, to);
  } else await drag(p, from, to);
  const start = Date.now();
  await on(q, to, piece);
  waits.push(Date.now() - start);
  await p.page.waitForTimeout(300);
}
console.log("  ms from the move to the opponent's board:", waits.join(", "));
check(waits[1] < 10000, "a tap made while the join was still confirming was kept, and played");
check(Math.max(waits[0], waits[2], waits[3]) < 1000, "every other move arrived in under a second");

step("A premove is marked, can be cancelled, and plays the moment the opponent moves");
await drag(desk, "f1", "c4");
await on(desk, "c4", "wB");
await drag(desk, "b1", "c3"); // Black to move: this is a premove
await text(desk, "Premove: knight to c3");
await shot(desk, "marked-desktop");
await desk.page.getByRole("button", { name: "Cancel", exact: true }).click();
check((await desk.page.getByText("Premove:").count()) === 0, "Cancel takes it back");
await drag(desk, "b1", "c3");
await square(desk, "h5").click({ button: "right" });
check((await desk.page.getByText("Premove:").count()) === 0, "so does a right-click");
await drag(desk, "e1", "h1"); // castling, king onto rook
await text(desk, "Premove: king to h1");
await tap(phone, "g8");
await tap(phone, "f6");
await on(phone, "g1", "wK");
await on(phone, "f1", "wR");
check(true, "castling by king-onto-rook was premoved and reached the opponent");

step("A premove made by tapping on the phone");
await tap(phone, "f8"); // it is Black's turn now
await tap(phone, "c5");
await on(desk, "c5", "bB");
await tap(phone, "e8");
await tap(phone, "g8");
await text(phone, "Premove: king to g8");
await shot(phone, "marked-phone");
await drag(desk, "d2", "d3");
await on(desk, "g8", "bK");
check(true, "Black castled without touching the board again");

step("A premove that turns out illegal is dropped, and the player can move normally");
await drag(desk, "c1", "g5");
await on(phone, "g5", "wB");
await drag(desk, "d3", "d5"); // impossible in one step: not accepted
check((await desk.page.getByText("Premove:").count()) === 0, "a pawn can't be premoved two squares from the third rank");
await drag(desk, "f3", "e5"); // takes e5 only if it is still there and Black allows it: it is legal
await tap(phone, "h7");
await tap(phone, "h6");
await on(phone, "e5", "wN");
check(true, "a premoved capture is played");
await desk.page.waitForTimeout(600);
await drag(desk, "e4", "f5"); // a pawn capture with nothing there to take
await text(desk, "Premove: pawn to f5");
await tap(phone, "c6");
await tap(phone, "e5");
await on(desk, "e5", "bN");
await desk.page.waitForTimeout(1200);
check((await desk.page.getByText("Premove:").count()) === 0, "the illegal premove is gone");
await drag(desk, "g5", "h4");
await on(phone, "h4", "wB");
check(true, "and White could still move by hand");

step("Flip the board");
const above = async (p, a, b) => (await square(p, a).boundingBox()).y < (await square(p, b).boundingBox()).y;
check(await above(desk, "a8", "a1"), "White sits at the bottom");
await desk.page.getByRole("button", { name: "Open panel" }).click();
await desk.page.getByRole("button", { name: "Flip the board" }).click();
check(await above(desk, "a1", "a8"), "flipped, Black does");

step("The same on the 3D board: it draws the premove");
await desk.page.getByRole("button", { name: "Flip the board" }).click();
await drag(desk, "d1", "g4");
await text(desk, "Premove: queen to g4");
await desk.page.getByRole("button", { name: "3D", exact: true }).click();
await desk.page.waitForTimeout(7000);
await shot(desk, "marked-3d");
await desk.page.getByRole("button", { name: "2D", exact: true }).click();

step("Out of time: the win is claimed without pressing anything");
const rpc = (method, params = []) => fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
await text(desk, "Premove: queen to g4"); // still set: it must not get in the way
await rpc("evm_increaseTime", [400]);
await rpc("evm_mine");
const chainNow = Number((await rpc("eth_getBlockByNumber", ["latest", false])).result.timestamp);
for (const p of [desk, phone]) {
  await p.page.clock.setSystemTime(chainNow * 1000);
  await p.page.clock.fastForward(4000);
}
await desk.page.getByText("Finished - White wins").first().waitFor({ timeout: 30000 }).catch(async (e) => {
  await shot(desk, "fail-claim");
  console.log("  page:", (await desk.page.locator("body").innerText()).replace(/\n+/g, " | ").slice(0, 700));
  throw e;
});
check(true, "White won on time by itself");
const link = await desk.page.getByRole("link", { name: "Analyse", exact: true }).getAttribute("href");
check(link.startsWith("https://lichess.org/analysis/pgn/e4_e5_Nf3_Nc6_Bc4_Nf6_O-O_"), `analysis link: ${link.slice(0, 90)}`);
await shot(desk, "finished");
await shot(phone, "finished-phone");

await browser.close();
check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" / ") : ""}`);
console.log("PREMOVES OK");
