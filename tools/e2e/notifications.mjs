// Notifications, end to end on a LOCAL hardhat chain: a player switches them on from the waiting screen
// (browser permission, then their passkey), the notifier sees someone sit down and sends an encrypted push,
// the service worker shows it, and the wallet's toggles change and remove the sign-up. The store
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
const subscription = { endpoint: `https://${PUSH_HOST}/push/device-1`, keys: { p256dh: deviceKey.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") } };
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
    }, subscription);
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
  await page.getByText("You're in.").waitFor({ timeout: 60000 });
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

  step("A player waiting for an opponent switches notifications on");
  const a = await player(1, { push: true });
  const b = await player(2);
  for (const p of [a, b]) await p.page.getByRole("button", { name: /^5 \+ 3/ }).first().click();
  await a.page.getByRole("button", { name: "Find an opponent", exact: true }).click();
  await a.page.waitForURL(/game=\d+/, { timeout: 60000 });
  const gameId = a.page.url().match(/game=(\d+)/)[1];
  const notify = a.page.getByRole("button", { name: "Notify me when someone sits down" });
  await notify.waitFor({ timeout: 30000 });
  await notify.click();
  await a.page.getByText("Notifications are on: we'll tell you when someone sits down.").waitFor({ timeout: 60000 });
  const stored = [...devicesOf(a.address).values()].map((v) => JSON.parse(v));
  check(stored.length === 1 && stored[0].subscription.endpoint === subscription.endpoint && stored[0].topics.join() === "games", "the device is stored for the player, for their games only");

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
    STATE_FILE: join(dir, "notify-state.json"),
  };
  notifier = spawn(process.execPath, ["--no-warnings", "tools/notify/notify.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let notifierLog = "";
  notifier.stdout.on("data", (d) => (notifierLog += d));
  notifier.stderr.on("data", (d) => (notifierLog += d));
  await until(() => notifierLog.includes("notifier watching"), "the notifier to start", 20000).catch((e) => {
    throw new Error(`${e.message}\n${notifierLog}`);
  });
  await b.page.getByRole("button", { name: "Find an opponent", exact: true }).click();
  await b.page.waitForURL(new RegExp(`game=${gameId}\\b`), { timeout: 60000 });
  const push = await until(() => pushes[0], "a push");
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

  step("The wallet's toggles change what the device is told about, and turn it off");
  await a.page.evaluate(() => window.next.router.push("/")); // keeps the tab unlocked
  await a.page.getByTitle("Add funds or send").click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Notifications", exact: true }).click();
  const games = a.page.getByRole("button", { name: /^My games: on/ });
  await games.waitFor({ timeout: 30000 });
  await a.page.getByRole("button", { name: /^Cups: off/ }).click();
  await a.page.getByRole("button", { name: /^Cups: on/ }).waitFor({ timeout: 30000 });
  check(JSON.parse([...devicesOf(a.address).values()][0]).topics.sort().join() === "cups,games", "cups added");
  await games.click();
  await a.page.getByRole("button", { name: /^My games: off/ }).waitFor({ timeout: 30000 });
  await a.page.getByRole("button", { name: /^Cups: on/ }).click();
  await a.page.getByRole("button", { name: /^Cups: off/ }).waitFor({ timeout: 30000 });
  check(devicesOf(a.address).size === 0 && !(db.get("31337:push:all")?.has(a.address.toLowerCase())), "both off: the device is forgotten");

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  console.log("NOTIFICATIONS OK");
} finally {
  notifier?.kill();
  await browser.close();
  kv.close();
  pushService.close();
}
