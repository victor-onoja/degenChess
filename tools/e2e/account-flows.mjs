// End-to-end checks for usernames and the wallet: a taken name blocks sign-up, a player who skipped the
// name is asked for one and claims it, and money is sent to another player by username.
//   (app running against a local chain or testnet) node tools/e2e/account-flows.mjs
//   With NEXT_PUBLIC_CONTRACT_ADDRESS (and RPC_URL) set it also checks the invite was recorded on-chain.
import { chromium } from "playwright";
import { createPublicClient, http, parseAbi } from "viem";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const SHOTS = process.env.SHOTS_DIR;
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};

async function player(phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } : { viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem("degenchess.set", "classic")); // the 3D board is not under test
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 300)));
  await page.goto(APP);
  return page;
}

const stamp = Date.now().toString(36).slice(-7);
const taken = `a_${stamp}`;
const play = (page) => page.getByRole("button", { name: "Play now", exact: true });
const idle = (page) => page.waitForFunction(() => !document.querySelector(".Toastify__spinner"), null, { timeout: 60000 });
const shot = (page, name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/account-${name}.png` }) : null);
const first = await player(false);
// The second player arrives through the first one's invite link, and wants the same name.
const p = await player(true);
await p.goto(`${APP}/?ref=${taken}`);

await play(p).click();
await p.getByText("Pick a username first").waitFor({ timeout: 10000 });
check((await p.evaluate(() => localStorage.getItem("degenchess.address"))) === null, "Play now without a username asks for one and makes no account");
await shot(p, "name-first");
await p.getByLabel("Username").fill(taken);
await p.getByText("Available").waitFor({ timeout: 20000 });

await first.getByLabel("Username").fill(taken);
await first.getByText("Available").waitFor({ timeout: 20000 });
await play(first).click();
await first.getByText("Creating your account: done").waitFor({ timeout: 60000 });
await first.locator("header").getByText(taken, { exact: true }).waitFor({ timeout: 30000 });
check(true, `first player signed up as ${taken}`);

// The set-up steps after sign-up: one at a time, in order, and only once.
const welcome = first.getByRole("dialog");
const titles = ["Turn on notifications", ...(process.env.NEXT_PUBLIC_RATINGS_ADDRESS ? ["Connect your chess.com account"] : []), "Invite friends and earn", "Add, receive and send money", "Set your limits"];
await welcome.getByText(`Welcome, ${taken}`).waitFor({ timeout: 30000 });
const seen = [];
for (;;) {
  seen.push(await welcome.getByRole("heading", { level: 2 }).innerText());
  if ((await welcome.getByRole("button", { name: "Start playing" }).count()) === 1) break;
  await welcome.getByRole("button", { name: "Next", exact: true }).click();
}
check(seen.filter((t) => t !== "Turn on notifications").join() === titles.filter((t) => t !== "Turn on notifications").join(), `set-up steps in order: ${seen.join(" > ")}`);
await welcome.getByRole("button", { name: "Start playing" }).click();
await welcome.waitFor({ state: "detached" });
await first.reload();
await first.getByRole("button", { name: /^Unlock/ }).waitFor({ timeout: 30000 });
await first.waitForTimeout(2500);
check((await first.getByRole("dialog").count()) === 0, "once finished, they don't come back");

// The name was free when the second player typed it and gone by the time they signed up: they choose
// another before anything else on the page can be used.
await play(p).click();
await p.getByText("Creating your account: done").waitFor({ timeout: 60000 });
const gate = p.getByRole("dialog", { name: "Choose a username" });
await gate.waitFor({ timeout: 30000 });
await p.keyboard.press("Escape");
check((await gate.count()) === 1 && (await gate.getByRole("button", { name: "Close" }).count()) === 0, "an account without a username must choose one: the dialog can't be closed");
await shot(p, "gate");
await gate.getByLabel("Username").fill(taken);
await gate.getByText("Someone has that name").waitFor({ timeout: 20000 });
check(await gate.getByRole("button", { name: "Claim" }).isDisabled(), "a taken name can't be claimed");
const mine = `b_${stamp}`;
await gate.getByLabel("Username").fill(mine);
await gate.getByText("Available").waitFor({ timeout: 20000 });
await gate.getByRole("button", { name: "Claim" }).click();
await p.getByText(`Welcome, ${mine}`).waitFor({ timeout: 60000 });
check(true, `claimed ${mine}; the set-up steps follow`);
await idle(p);
if (process.env.NEXT_PUBLIC_CONTRACT_ADDRESS) {
  const client = createPublicClient({ transport: http(process.env.RPC_URL ?? "http://127.0.0.1:8545") });
  const [referrerSet] = parseAbi(["event ReferrerSet(address indexed player, address indexed referrer)"]);
  const logs = await client.getLogs({ address: process.env.NEXT_PUBLIC_CONTRACT_ADDRESS, event: referrerSet, fromBlock: 0n });
  check(logs.length > 0, `signing up through ${taken}'s link recorded them as the referrer`);
}

// On a phone: every step fits the screen and keeps its buttons in reach, and the header is easy to tap.
const steps = p.getByRole("dialog");
for (let i = 1; ; i++) {
  await p.waitForTimeout(400);
  await shot(p, `step-${i}`);
  const foot = await steps.locator(".sheet__foot").boundingBox();
  check(foot.y + foot.height <= 844 && foot.y > 0, `step ${i}'s buttons are on screen`);
  if (i === 2) break;
  await steps.getByRole("button", { name: "Next", exact: true }).click();
}
while ((await steps.getByRole("button", { name: "Next", exact: true }).count()) === 1) {
  await steps.getByRole("button", { name: "Next", exact: true }).click();
  await p.waitForTimeout(400);
  await shot(p, `step-${(await steps.getByText(/^\d of \d$/).innerText())[0]}`);
}
await steps.getByRole("button", { name: "Start playing" }).click();
await steps.waitFor({ state: "detached" });
await p.evaluate(() => window.scrollTo(0, 0));
await idle(p);
const money = p.getByTitle("Add funds or send");
// A username is for good: it shows in the header as plain text, not as something to tap and change.
await p.locator("header").getByText(mine, { exact: true }).waitFor({ timeout: 30000 });
check((await p.getByRole("button", { name: mine }).count()) === 0, "the username can't be tapped to change it");
for (const [what, b] of [["the balance", money], ["the lock", p.locator("header").getByRole("button", { name: "Lock" })]]) {
  const box = await b.boundingBox();
  check(box.y >= 16 && box.height >= 44, `${what} is ${Math.round(box.height)}px tall, ${Math.round(box.y)}px from the top`);
}
await shot(p, "named");
if (SHOTS) await p.screenshot({ path: `${SHOTS}/account-home.png`, fullPage: true });

// Defaults, and tournaments above the games.
const pressed = await p.locator("#yard .rank__square[aria-pressed=true]").allInnerTexts();
check(pressed.length === 3 && pressed[0] === "$1" && pressed[1].startsWith("10 + 5") && pressed[2] === "Random", `defaults: ${pressed.map((t) => t.split("\n")[0]).join(", ")}`);
const cups = await p.getByRole("heading", { name: "Tournaments" }).boundingBox();
const waiting = await p.getByRole("button", { name: /^Waiting \d+$/ }).boundingBox();
check(cups.y < waiting.y, "tournaments come before the waiting and live games");

await money.click();
await p.getByRole("dialog").waitFor();
await p.waitForTimeout(300);
await shot(p, "wallet");
await p.getByRole("dialog").getByRole("button", { name: "Send", exact: true }).click();
await p.getByLabel("Send to").fill(taken);
await p.locator("input[aria-label=Amount]").fill("2");
await p.getByText(`To ${taken}.`).waitFor({ timeout: 20000 });
await shot(p, "send");
await p.getByRole("button", { name: "Send", exact: true }).click();
await p.getByText(`Send 2 tUSD to ${taken}: done`).waitFor({ timeout: 60000 });
check(true, `sent 2 tUSD to ${taken} by username`);

await browser.close();
console.log("ACCOUNT FLOWS OK");
