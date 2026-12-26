// node --no-warnings --test tools/notify/notify.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createECDH, createVerify, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ece from "http_ece";
import * as webpush from "web-push";
import { isPushEndpoint, keys } from "../../src/lib/pushShared.ts";
import { STATUS } from "../risk/chain.mjs";
import { cupOpponents, cupReminder, dueReminders, notify, reminderKey, seatedMessage, addOpenTopic, openGameMessage, rematchMessage, rematchOf, stakeText } from "./notify.mjs";

const A = "0xAAAA000000000000000000000000000000000001";
const B = "0xBBBB000000000000000000000000000000000002";
const C = "0xCCCC000000000000000000000000000000000003";
const D = "0xDDDD000000000000000000000000000000000004";

test("only the browsers' push services are ever sent to", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
    "https://web.push.apple.com/QGx2",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
  ])
    assert.ok(isPushEndpoint(ok), ok);
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/x", // not https
    "https://fcm.googleapis.com:8443/x", // a port
    "https://fcm.googleapis.com.evil.example/x",
    "https://evil.example/fcm.googleapis.com",
    "https://user:pw@fcm.googleapis.com/x",
    "https://127.0.0.1/x",
    "https://awaychess-anticheat:8080/x",
    "https://notify.windows.com.evil.example/x",
    "not a url",
    42,
  ])
    assert.ok(!isPushEndpoint(bad), String(bad));
  assert.ok(isPushEndpoint("https://127.0.0.1:9999/x", "127.0.0.1:9999"), "the local test host, when given");
});

test("a cup game is announced to the opponents the creator hasn't played yet", () => {
  const tournament = { started: true, stake: 10n, firstGameId: 5n, players: [A, B, C, D] };
  const games = [
    { id: 3, white: A, black: B, stake: 10n, status: STATUS.Finished }, // before the cup: doesn't count
    { id: 5, white: A, black: B, stake: 10n, status: STATUS.Finished }, // A has played B
    { id: 6, white: C, black: A, stake: 10n, status: STATUS.Cancelled }, // cancelled: still to play
    { id: 7, white: A, black: D, stake: 99n, status: STATUS.Active }, // another stake: not the cup
  ];
  assert.deepEqual(cupOpponents({ tournament, gameId: 8, creator: A, stake: 10n, games }), [C.toLowerCase(), D.toLowerCase()]);
  assert.deepEqual(cupOpponents({ tournament, gameId: 8, creator: A, stake: 5n, games }), [], "a different stake is not a cup game");
  assert.deepEqual(cupOpponents({ tournament: { ...tournament, started: false }, gameId: 8, creator: A, stake: 10n, games }), []);
  assert.deepEqual(cupOpponents({ tournament, gameId: 8, creator: "0x1111000000000000000000000000000000000009", stake: 10n, games }), [], "not in the cup");
});

test("a tournament is reminded about once per start time, in the half hour before, never late", () => {
  const start = Date.parse("2026-12-27T18:00:00Z") / 1000;
  const starts = [{ id: "4", startsAt: start }];
  const due = (minutes, reminded = [], list = starts) => dueReminders(start + minutes * 60, reminded, list).map((s) => s.id);
  assert.deepEqual(due(-31), []);
  assert.deepEqual(due(-29), ["4"]);
  assert.deepEqual(due(-29, [reminderKey(starts[0], 1800)]), [], "already reminded");
  const leads = (minutes, reminded = []) => dueReminders(start + minutes * 60, reminded, starts).map((s) => s.lead);
  assert.deepEqual(leads(-29), [1800]);
  assert.deepEqual(leads(-4.5, [reminderKey(starts[0], 1800)]), [300], "again at 5 minutes");
  assert.deepEqual(leads(-0.5, [reminderKey(starts[0], 1800), reminderKey(starts[0], 300)]), [60], "and at 1 minute");
  assert.deepEqual(leads(-3), [300], "a notifier that was down sends the one that matters now, not all three");
  assert.deepEqual(due(1), [], "its time has passed: too late");
  const moved = [{ id: "4", startsAt: start + 3600 }];
  assert.deepEqual(due(35, [reminderKey(starts[0], 1800)], moved), ["4"], "the host moved it: reminded about the new time");
  assert.equal(cupReminder({ id: "4", name: "Cup", seconds: 1795 }).title, "Cup starts in 30 minutes");
  assert.equal(cupReminder({ id: "4", name: "Cup", seconds: 20 }).title, "Cup starts in 1 minute");
  assert.equal(cupReminder({ id: "4", name: "Cup", seconds: 20 }).url, "/tournaments?t=4");
  assert.match(cupReminder({ id: "4", name: "Cup", seconds: 20, host: true }).body, /press Start/);
});

test("messages say who and link to the game", () => {
  const m = seatedMessage({ gameId: 12n, joinerName: "magnus", creatorIsWhite: true });
  assert.equal(m.title, "magnus sat down");
  assert.equal(m.url, "/?game=12");
  assert.match(m.body, /your move/);
});

/** An in-memory stand-in for the Upstash pipeline. */
function fakeStore() {
  const hashes = new Map();
  const sets = new Map();
  const strings = new Map();
  const run = async (...commands) =>
    commands.map(([cmd, key, ...rest]) => {
      const h = hashes.get(key) ?? new Map();
      switch (cmd) {
        case "HSET":
          hashes.set(key, h.set(rest[0], rest[1]));
          return 1;
        case "HGETALL":
          return [...h].flat();
        case "HDEL":
          return h.delete(rest[0]) ? 1 : 0;
        case "HLEN":
          return h.size;
        case "DEL":
          return strings.delete(key) ? 1 : 0;
        case "SREM":
          return sets.get(key)?.delete(rest[0]) ? 1 : 0;
        default:
          throw new Error(cmd);
      }
    });
  return { run, hashes, sets, strings };
}

test("only devices signed up for the topic are sent to, and gone devices are forgotten", async () => {
  const k = keys(10143);
  const s = fakeStore();
  const player = A.toLowerCase();
  const device = (endpoint, topics) => JSON.stringify({ subscription: { endpoint, keys: { p256dh: "x", auth: "y" } }, topics, at: 1 });
  await s.run(
    ["HSET", k.player(player), "d1", device("https://fcm.googleapis.com/fcm/send/1", ["games"])],
    ["HSET", k.player(player), "d2", device("https://fcm.googleapis.com/fcm/send/2", ["cups"])],
    ["HSET", k.player(player), "d3", device("https://web.push.apple.com/gone", ["games", "cups"])],
    ["HSET", k.player(player), "d4", device("https://internal.example/steal", ["games"])]
  );
  s.sets.set(k.all, new Set([player]));
  const sentTo = [];
  const send = async (sub) => {
    if (sub.endpoint.includes("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
    sentTo.push(sub.endpoint);
  };
  const n = await notify({ run: s.run, k, send, player, topic: "games", message: { title: "t" }, ttl: 60, log: () => {} });
  assert.equal(n, 1);
  assert.deepEqual(sentTo, ["https://fcm.googleapis.com/fcm/send/1"], "not the cups-only device, not the internal address");
  assert.deepEqual([...s.hashes.get(k.player(player)).keys()], ["d1", "d2", "d4"], "the gone device was dropped");
});

test("a real push arrives encrypted for the device and signed with our key", async () => {
  // A local HTTPS push service with a throwaway certificate.
  const dir = mkdtempSync(join(tmpdir(), "push-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
  const got = [];
  const server = https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      got.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(201).end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const host = `127.0.0.1:${server.address().port}`;

  // The browser's side: its key pair and auth secret.
  const browser = createECDH("prime256v1");
  browser.generateKeys();
  const authSecret = randomBytes(16);
  const subscription = { endpoint: `https://${host}/push/abc`, keys: { p256dh: browser.getPublicKey().toString("base64url"), auth: authSecret.toString("base64url") } };
  const vapid = webpush.generateVAPIDKeys();

  const k = keys(10143);
  const s = fakeStore();
  await s.run(["HSET", k.player("p"), "d", JSON.stringify({ subscription, topics: ["games"], at: 1 })]);
  const agent = new https.Agent({ rejectUnauthorized: false });
  const send = (sub, payload, opts) =>
    webpush.sendNotification(sub, payload, { ...opts, agent, vapidDetails: { subject: "https://test.awaychess.com", publicKey: vapid.publicKey, privateKey: vapid.privateKey } });
  const message = seatedMessage({ gameId: 3n, joinerName: "bea", creatorIsWhite: false });
  const n = await notify({ run: s.run, k, send, player: "p", topic: "games", message, ttl: 300, testHost: host, log: () => {} });
  server.close();
  assert.equal(n, 1);

  const [{ headers, body }] = got;
  assert.equal(headers.ttl, "300");
  assert.equal(headers["content-encoding"], "aes128gcm");
  const plain = ece.decrypt(body, { version: "aes128gcm", privateKey: browser, authSecret });
  assert.deepEqual(JSON.parse(plain.toString()), message);

  // The VAPID header: a JWT for this push service's origin, signed by our private key.
  const [, jwt, pub] = headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(pub, vapid.publicKey);
  const [h, p, sig] = jwt.split(".");
  const claims = JSON.parse(Buffer.from(p, "base64url"));
  assert.equal(claims.aud, `https://${host}`);
  assert.equal(claims.sub, "https://test.awaychess.com");
  const raw = Buffer.from(vapid.publicKey, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") };
  const ok = createVerify("SHA256").update(`${h}.${p}`).verify({ key: jwk, format: "jwk", dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
  assert.ok(ok, "signed with our VAPID key");
});

test("a waiting game: what everyone else is told", () => {
  assert.equal(stakeText(5_000_000n, "tUSD"), "5 tUSD");
  assert.equal(stakeText(2_500_000n, "USDC"), "2.5 USDC");
  assert.equal(stakeText(39n, "tUSD"), "no stake");
  assert.deepEqual(openGameMessage({ gameId: 7n, creatorName: "t_bob", stake: "5 tUSD", clock: "10 + 5" }), {
    title: "Game waiting: 5 tUSD, 10 + 5",
    body: "t_bob is looking for an opponent. Tap to join.",
    url: "/?game=7",
    tag: "open-game",
  });
});

test("devices signed up before \"new games\" existed get it, once", async () => {
  const k = keys(10143);
  const db = new Map([
    [k.all, new Set(["0xa", "0xb"])],
    [k.player("0xa"), new Map([["d1", JSON.stringify({ topics: ["games", "cups"] })], ["d2", JSON.stringify({ topics: ["cups", "open"] })]])],
    [k.player("0xb"), new Map([["d3", JSON.stringify({ topics: ["games"] })]])],
  ]);
  const run = async (...commands) =>
    commands.map(([cmd, key, ...a]) => {
      const v = db.get(key);
      if (cmd === "SET") return v ? null : (db.set(key, a[0]), "OK");
      if (cmd === "SMEMBERS") return [...(v ?? [])];
      if (cmd === "HGETALL") return v ? [...v].flat() : [];
      if (cmd === "HSET") return (v.set(a[0], a[1]), 1);
      throw new Error(cmd);
    });
  assert.equal(await addOpenTopic(run, k), 2);
  const topics = (p, d) => JSON.parse(db.get(k.player(p)).get(d)).topics;
  assert.deepEqual([topics("0xa", "d1"), topics("0xa", "d2"), topics("0xb", "d3")], [["games", "cups", "open"], ["cups", "open"], ["games", "open"]]);
  // Switched off afterwards, it stays off: the change is made once.
  db.get(k.player("0xb")).set("d3", JSON.stringify({ topics: ["games"] }));
  assert.equal(await addOpenTopic(run, k), 0);
  assert.deepEqual(topics("0xb", "d3"), ["games"]);
});

test("a rematch: the creator's previous game, finished, same stake, within the hour", () => {
  const [A, B, C] = ["0xAaaa000000000000000000000000000000000001", "0xbbbb000000000000000000000000000000000002", "0xcccc000000000000000000000000000000000003"];
  const ZERO = "0x0000000000000000000000000000000000000000";
  const now = 1_800_000_000;
  const g = (id, white, black, status, stake = 1_000_000n, ago = 60) => ({ id, white, black, status, stake, lastMoveAt: now - ago });
  const games = [g(1, A, C, 3, 1_000_000n, 7200), g(2, B, A, 3), g(3, C, ZERO, 1)];
  assert.equal(rematchOf({ gameId: 4n, creator: A.toLowerCase(), stake: 1_000_000n, games, now }), B);
  assert.equal(rematchOf({ gameId: 4n, creator: B, stake: 1_000_000n, games, now }), A);
  assert.equal(rematchOf({ gameId: 4n, creator: A, stake: 5_000_000n, games, now }), null, "another stake");
  assert.equal(rematchOf({ gameId: 4n, creator: A, stake: 1_000_000n, games: [g(2, B, A, 3, 1_000_000n, 5000)], now }), null, "too long ago");
  assert.equal(rematchOf({ gameId: 4n, creator: A, stake: 1_000_000n, games: [g(2, B, A, 2)], now }), null, "still being played");
  assert.equal(rematchOf({ gameId: 4n, creator: C, stake: 1_000_000n, games, now }), null, "their open game isn't a finished one");
  assert.equal(rematchMessage({ gameId: 9n, creatorName: "t_bob" }).title, "t_bob wants a rematch");
});
