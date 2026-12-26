// Notifications, end to end on a LOCAL hardhat chain: a player switches them on from the waiting screen
// (browser permission, then their passkey), the notifier sees someone sit down and sends an encrypted push,
// the service worker shows it, and the wallet's toggles change and remove the sign-up. Then a tournament
// whose host picks a start time: its players are reminded, and told when it starts. The store
// (Upstash) and the push service are stand-ins run by this script, so the app must be started with:
//
//   KV_REST_API_URL=http://127.0.0.1:8790 KV_REST_API_TOKEN=e2e PUSH_TEST_HOST=127.0.0.1:8791 \
//   NEXT_PUBLIC_VAPID_PUBLIC_KEY=<any key> NEXT_PUBLIC_CHAIN=localhost ... next build && next start
//
//   node tools/e2e/notifications.mjs
import { spawn, execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ece from "http_ece";
import { chromium } from "playwright";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import * as webpush from "web-push";
import { consentMessage, deviceId } from "../../src/lib/pushShared.ts";
import { startMessage, startsKey } from "../../src/lib/startTime.ts";

const APP = process.env.APP_URL ?? "http://localhost:3000";
const KV_PORT = 8790;
const PUSH_HOST = "127.0.0.1:8791";
const step = (msg) => console.log("-", msg);
const errors = [];
const check = (cond, what) => {
  if (!cond) throw new Error(`FAILED: ${what}`);
  console.log(`  ok: ${what}`);
};
const until = async (fn, what, ms = 60000) => {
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
        case "GET":
          return { result: typeof v === "string" ? v : null };
        case "SET":
          db.set(key, a[0]);
          return { result: "OK" };
        case "DEL":
          return { result: db.delete(key) ? 1 : 0 };
        case "HSET":
          db.set(key, (v ?? new Map()).set(a[0], a[1]));
          return { result: 1 };
        case "HGET":
          return { result: v?.get(a[0]) ?? null };
        case "HGETALL":
          return { result: v ? [...v].flat() : [] };
        case "HDEL":
          return { result: v?.delete(a[0]) ? 1 : 0 };
        case "HLEN":
          return { result: v?.size ?? 0 };
        case "SADD":
          db.set(key, (v ?? new Set()).add(a[0]));
          return { result: 1 };
        case "SREM":
          return { result: v?.delete(a[0]) ? 1 : 0 };
        case "SCARD":
          return { result: v?.size ?? 0 };
        case "SMEMBERS":
          return { result: v ? [...v] : [] };
        default:
          return { error: `ERR unknown command ${cmd}` };
      }
    });
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
});
await new Promise((r) => kv.listen(KV_PORT, "127.0.0.1", r));
const devicesOf = (address) => db.get(`31337:push:player:${address.toLowerCase()}`) ?? new Map();

// ---- Stand-in for a browser push service, over HTTPS with a throwaway certificate ----
const dir = mkdtempSync(join(tmpdir(), "push-e2e-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
  "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
const pushes = [];
const pushService = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    pushes.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(201).end();
  });
});
await new Promise((r) => pushService.listen(8791, "127.0.0.1", r));

// The device's keys, as a browser would make them.
const deviceKey = createECDH("prime256v1");
deviceKey.generateKeys();
const authSecret = randomBytes(16);
const subscriptionOf = (n) => ({ endpoint: `https://${PUSH_HOST}/push/device-${n}`, keys: { p256dh: deviceKey.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") } });
const subscription = subscriptionOf(1);
const read = (p) => JSON.parse(ece.decrypt(p.body, { version: "aes128gcm", privateKey: deviceKey, authSecret }).toString());

const browser = await chromium.launch({ channel: "chrome", headless: true });
async function player(n, { push = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  await ctx.addInitScript(() => (localStorage.setItem("degenchess.view", "2d"), localStorage.setItem("awaychess.welcome", "done")));
  if (push) {
    await ctx.grantPermissions(["notifications"], { origin: APP });
    // Headless Chrome has no push service of its own: hand out the stand-in's subscription instead.
    await ctx.addInitScript((sub) => {
      if (!("PushManager" in self)) return;
      let current = null;
      const make = () => ({ endpoint: sub.endpoint, toJSON: () => sub, unsubscribe: async () => ((current = null), true) });
      PushManager.prototype.getSubscription = async () => current;
      PushManager.prototype.subscribe = async () => (current = make());
    }, subscriptionOf(n));
  }
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true },
  });
  page.on("pageerror", (e) => errors.push(`P${n}: ${e.message.slice(0, 300)}`));
  await page.goto(APP);
  await page.getByLabel("Username").fill(`n${n}_${Date.now().toString(36).slice(-6)}`);
  await page.getByText("Available").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Play now", exact: true }).first().click();
  await page.getByText("Creating your account: done").waitFor({ timeout: 60000 });
  const address = await page.evaluate(() => localStorage.getItem("degenchess.address"));
  return { page, cdp, n, address };
}
const api = (body) => fetch(`${APP}/api/push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json() }));

let notifier;
try {
  step("The sign-up endpoint refuses what it should");
  const stranger = privateKeyToAccount(generatePrivateKey());
  const victim = privateKeyToAccount(generatePrivateKey());
  const id = await deviceId(subscription.endpoint);
  const issuedAt = new Date().toISOString();
  const good = { action: "add", address: stranger.address, subscription, topics: ["games"], issuedAt, signature: await stranger.signMessage({ message: consentMessage(stranger.address, id, issuedAt) }) };
  check((await api({ ...good, address: victim.address })).status === 401, "a sign-up for someone else's account (signed by another key) is refused");
  check((await api({ ...good, subscription: { ...subscription, endpoint: "https://awaychess-anticheat:8080/x" } })).status === 400, "a push address inside our own network is refused");
  check((await api({ ...good, subscription: { ...subscription, endpoint: "http://169.254.169.254/latest" } })).status === 400, "a cloud metadata address is refused");
  const old = new Date(Date.now() - 3600_000).toISOString();
  check((await api({ ...good, issuedAt: old, signature: await stranger.signMessage({ message: consentMessage(stranger.address, id, old) }) })).status === 400, "an hour-old confirmation is refused");
  check((await api({ ...good, topics: ["games", "promotions"] })).status === 400, "an unknown topic is refused");
  check((await api(good)).status === 200 && devicesOf(stranger.address).size === 1, "a properly signed sign-up is stored");
  check((await api({ action: "remove", endpoint: subscription.endpoint })).json.topics === null && devicesOf(stranger.address).size === 0, "and removed with its push address");

  step("Notifications are on from sign-up: the browser asks, and no extra passkey prompt");
  const a = await player(1, { push: true });
  const b = await player(2, { push: true });
  for (const p of [a, b]) await p.page.getByRole("button", { name: /^5 \+ 3/ }).first().click();
  await a.page.getByRole("button", { name: "White", exact: true }).click();
  await a.page.getByRole("button", { name: "Create Game", exact: true }).click();
  await a.page.waitForURL(/game=\d+/, { timeout: 60000 });
  const gameId = a.page.url().match(/game=(\d+)/)[1];
  await a.page.getByText("Notifications on", { exact: true }).waitFor({ timeout: 60000 });
  await a.page.getByRole("button", { name: "About these notifications" }).click();
  await a.page.getByText("We'll tell you when someone sits down.").waitFor({ timeout: 10000 });
  check((await a.page.getByRole("button", { name: "Notify me when someone sits down" }).count()) === 0, "the waiting screen has nothing to switch on");
  const stored = [...devicesOf(a.address).values()].map((v) => JSON.parse(v));
  check(stored.length === 1 && stored[0].subscription.endpoint === subscription.endpoint && stored[0].topics.sort().join() === "cups,games,open", "signing up stored the device for games, tournaments and new games");

  step("Someone sits down: the notifier sends an encrypted push");
  const vapid = webpush.generateVAPIDKeys();
  const env = {
    ...process.env,
    CHAIN: "localhost",
    CHESS_ADDRESS: process.env.NEXT_PUBLIC_CONTRACT_ADDRESS,
    NAMES_ADDRESS: process.env.NEXT_PUBLIC_NAMES_ADDRESS,
    TOURNAMENTS_ADDRESS: process.env.NEXT_PUBLIC_TOURNAMENTS_ADDRESS,
    KV_REST_API_URL: `http://127.0.0.1:${KV_PORT}`,
    KV_REST_API_TOKEN: "e2e",
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    PUSH_TEST_HOST: PUSH_HOST,
    NODE_TLS_REJECT_UNAUTHORIZED: "0", // the stand-in push service's certificate (this child process only)
    NOTIFY_INTERVAL_SECONDS: "1",
    NOTIFY_STARTS_SECONDS: "1",
    NOTIFY_OPEN_DELAY_SECONDS: "2",
    NOTIFY_OPEN_EVERY_SECONDS: "15",
    STATE_FILE: join(dir, "notify-state.json"),
  };
  notifier = spawn(process.execPath, ["--no-warnings", "tools/notify/notify.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let notifierLog = "";
  notifier.stdout.on("data", (d) => (notifierLog += d));
  notifier.stderr.on("data", (d) => (notifierLog += d));
  await until(() => notifierLog.includes("notifier watching"), "the notifier to start", 20000).catch((e) => {
    throw new Error(`${e.message}\n${notifierLog}`);
  });
  const url = new URL(a.page.url());
  await b.page.evaluate((to) => window.next.router.push(to), url.pathname + url.search); // keeps the tab unlocked
  await b.page.getByRole("button", { name: /^Join as Black/ }).first().click();
  // A's game may also have been announced to B as waiting before B sat down: find the "sat down" push.
  const push = await until(() => pushes.find((p) => p.path === "/push/device-1" && read(p).title.endsWith("sat down")), "a push");
  const message = read(push);
  check(message.title.endsWith("sat down") && message.url === `/?game=${gameId}`, `it says who sat down and links to the game ("${message.title}")`);
  check(push.headers.authorization?.startsWith("vapid t=") && push.headers.authorization.includes(`k=${vapid.publicKey}`), "it is signed with our VAPID key");
  check(Number(push.headers.ttl) === 300, "it expires after five minutes, while the game is still young");

  step("The service worker shows it");
  await a.cdp.send("ServiceWorker.enable");
  const registrationId = await new Promise((resolve) => {
    a.cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const r = registrations.find((x) => x.scopeURL.startsWith(APP) && !x.isDeleted);
      if (r) resolve(r.registrationId);
    });
  });
  const shown = () => a.page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag })));
  await a.cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(APP).origin, registrationId, data: JSON.stringify({ ...message, url: "/?game=999999", tag: "other" }) });
  const list = await until(async () => (await shown()).find((n) => n.tag === "other") && (await shown()), "a notification");
  check(list.some((n) => n.title === message.title && n.body === message.body), "a push about another game is shown with its title and text");

  step("A new game waits for an opponent: everyone else is told, at most once in 5 minutes");
  // B may have been told about A's first game: wait out the (shortened, 15-second) limit first.
  await a.page.waitForTimeout(16000);
  const waitingBefore = pushes.length;
  const createGame = async () => {
    await a.page.evaluate(() => window.next.router.push("/")); // keeps the tab unlocked
    await a.page.getByRole("button", { name: "Create Game", exact: true }).click();
    await a.page.waitForURL(/game=\d+/, { timeout: 60000 });
    return a.page.url().match(/game=(\d+)/)[1];
  };
  const open1 = await createGame();
  const toB = await until(() => pushes.slice(waitingBefore).find((p) => p.path === "/push/device-2"), "the waiting-game push");
  const waitingMsg = read(toB);
  check(/^Game waiting: 1 tUSD, 10 \+ 5$/.test(waitingMsg.title) && waitingMsg.url === `/?game=${open1}` && /is looking for an opponent/.test(waitingMsg.body), `B is told a game is waiting ("${waitingMsg.title}")`);
  check(!pushes.slice(waitingBefore).some((p) => p.path === "/push/device-1"), "the creator isn't told about their own game");
  const afterFirst = pushes.length;
  await createGame();
  await a.page.waitForTimeout(6000);
  check(pushes.length === afterFirst, "a second game a moment later doesn't notify B again");

  step("A rematch: the last opponent is told, and nobody else");
  await a.page.evaluate((to) => window.next.router.push(to), `/?game=${gameId}`);
  await a.page.getByRole("button", { name: "Open panel" }).click(); // the bottom panel is one line during play
  await a.page.getByRole("button", { name: "Resign", exact: true }).click();
  await a.page.getByRole("button", { name: "Yes, resign" }).click();
  const rematchFrom = pushes.length;
  await a.page.getByRole("button", { name: /^Rematch/ }).click({ timeout: 60000 });
  await a.page.waitForURL((u) => u.searchParams.get("game") !== gameId, { timeout: 60000 });
  const rematchId = new URL(a.page.url()).searchParams.get("game");
  const rematch = read(await until(() => pushes.slice(rematchFrom).find((p) => p.path === "/push/device-2"), "the rematch push"));
  check(rematch.title.endsWith("wants a rematch") && rematch.url === `/?game=${rematchId}`, `B is told ("${rematch.title}")`);
  await a.page.waitForTimeout(5000);
  check(pushes.slice(rematchFrom).filter((p) => p.path === "/push/device-2").length === 1, "and isn't also told it's a game waiting for anyone");

  step("The wallet's toggles change what the device is told about, and turn it off");
  await a.page.evaluate(() => window.next.router.push("/")); // keeps the tab unlocked
  await a.page.getByTitle("Add funds or send").click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Notifications", exact: true }).click();
  // Each topic is a switch: aria-checked says whether it is on.
  const games = a.page.getByRole("switch", { name: "My games" });
  const cups = a.page.getByRole("switch", { name: "My tournaments" });
  const is = async (sw, on) => {
    for (let i = 0; i < 60 && (await sw.getAttribute("aria-checked")) !== String(on); i++) await a.page.waitForTimeout(500);
    return (await sw.getAttribute("aria-checked")) === String(on);
  };
  await games.waitFor({ timeout: 30000 });
  check((await is(games, true)) && (await is(cups, true)), "both switches are on");
  await cups.click();
  check(await is(cups, false), "tournaments switch off");
  check(JSON.parse([...devicesOf(a.address).values()][0]).topics.sort().join() === "games,open", "tournaments turned off on their own");
  await cups.click();
  check(await is(cups, true), "and back on");
  await games.click();
  check(await is(games, false), "games switch off");
  await cups.click();
  check(await is(cups, false), "tournaments switch off too");
  const fresh = a.page.getByRole("switch", { name: "New games" });
  check((await is(fresh, true)) && devicesOf(a.address).size === 1, "new games is still on, so the device stays");
  await fresh.click();
  check(await is(fresh, false), "new games switch off");
  check(devicesOf(a.address).size === 0 && !(db.get("31337:push:all")?.has(a.address.toLowerCase())), "all off: the device is forgotten");

  step("A tournament with a start time: the host picks it, and its players are reminded");
  const c = await player(3);
  const go = (p, path) => p.page.evaluate((to) => window.next.router.push(to), path);
  const inMinutes = (n) => {
    const at = new Date(Date.now() + n * 60_000);
    return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  };
  const told = (n, from = 0) => pushes.slice(from).filter((p) => p.path === `/push/device-${n}`).map(read);
  const cup = `Cup ${Date.now().toString(36).slice(-6)}`;
  await go(a, "/tournaments");
  await a.page.getByLabel("Tournament name").fill(cup);
  await a.page.getByLabel(/^Starts/).fill(inMinutes(-5));
  await a.page.getByText("That time has passed.").waitFor();
  check(await a.page.getByRole("button", { name: "Create tournament", exact: true }).isDisabled(), "a start time in the past is refused");
  await a.page.getByLabel(/^Starts/).fill(inMinutes(120));
  await a.page.getByRole("button", { name: "Create tournament", exact: true }).click();
  await a.page.waitForURL(/tournaments\?t=\d+/, { timeout: 60000 });
  const t = a.page.url().match(/t=(\d+)/)[1];
  await a.page.getByText(/· in 1h 5\dm/).waitFor({ timeout: 30000 });
  const startOf = () => Number(db.get(startsKey(31337, process.env.NEXT_PUBLIC_TOURNAMENTS_ADDRESS))?.get(t) ?? 0);
  check(Math.abs(startOf() - Date.now() / 1000 - 7200) < 120, "the start time is saved with the tournament, under the same passkey prompt");

  const starts = (body) => fetch(`${APP}/api/starts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.status);
  const soon = Math.floor(Date.now() / 1000) + 600;
  const forged = { tournament: t, startsAt: soon, issuedAt, signature: await stranger.signMessage({ message: startMessage(t, soon, issuedAt) }) };
  check((await starts(forged)) === 401, "someone who isn't the host can't move it");
  check((await starts({ ...forged, tournament: "999999" })) === 404, "nor set one for a tournament that doesn't exist");
  check((await starts({ ...forged, startsAt: soon - 7200 })) === 400, "a time in the past is refused by the server too");

  await go(c, "/");
  await c.page.getByRole("region", { name: "Next tournament" }).getByText(cup).waitFor({ timeout: 90000 });
  check(true, "the home page counts down to it");
  await go(b, `/tournaments?t=${t}`);
  await b.page.getByRole("button", { name: /^Join/ }).click();
  // B has had them on since sign-up; A turned everything off above, so the button is back for A.
  await b.page.getByText("Notifications on", { exact: true }).waitFor({ timeout: 60000 });
  await a.page.getByRole("button", { name: "Remind me before it starts" }).click();
  await a.page.getByText("Notifications on", { exact: true }).waitFor({ timeout: 60000 });
  await a.page.getByRole("button", { name: "About these notifications" }).click();
  await a.page.getByText("We'll remind you 30, 5 and 1 minute before it starts.").waitFor({ timeout: 10000 });
  check([a, b].every((p) => JSON.parse([...devicesOf(p.address).values()][0]).topics.includes("cups")), "host and player asked for the reminder");

  const before = pushes.length;
  await a.page.getByRole("button", { name: "Change the start time" }).click();
  await a.page.getByLabel(/^Starts/).fill(inMinutes(20));
  await a.page.getByRole("button", { name: "Save with passkey" }).click();
  await until(() => told(1, before).length && told(2, before).length, "both reminders");
  const [toHost, toPlayer] = [told(1, before)[0], told(2, before)[0]];
  check(new RegExp(`^${cup} starts in (19|20) minutes$`).test(toPlayer.title) && toPlayer.url === `/tournaments?t=${t}`, `moving it to 20 minutes from now reminds the player ("${toPlayer.title}")`);
  check(/press Start/.test(toHost.body), `and the host, to press Start ("${toHost.body}")`);

  await a.page.getByRole("button", { name: "Start: close entries" }).click();
  await until(() => told(2, before).length > 1, "the push that it started");
  check(told(2, before)[1].title === `${cup} has started`, "the player is told when the host starts it");
  check(told(1, before).length === 1 && told(2, before).length === 2, "one reminder each, and the host isn't told about their own button");
  await a.page.getByText("0 of 1 games played").waitFor({ timeout: 60000 });
  check((await a.page.getByText(/Change the start time|· in \d|waiting for the host/).count()) === 0, "once started, the start time is gone from the page");
  const late = { tournament: t, startsAt: soon, issuedAt, signature: forged.signature };
  check((await starts(late)) === 401 && startOf() > 0, "and a stranger still can't change it");

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  console.log("NOTIFICATIONS OK");
} finally {
  notifier?.kill();
  await browser.close();
  kv.close();
  pushService.close();
}
