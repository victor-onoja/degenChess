import type { NextApiRequest, NextApiResponse } from "next";
import { createPublicClient, http, isAddress, isHex } from "viem";
import { CHAIN, IS_LOCAL } from "../../config";
import { consentMessage, deviceId, isPushEndpoint, keys, MAX_DEVICES, TOPICS, type StoredDevice, type Topic } from "../../lib/pushShared";

// Which devices want notifications, for the notifier on the server (tools/notify) to read. Kept in
// Upstash Redis (Vercel Storage), which both can reach.
//
//   add     signed once with the player's passkey, so nobody can sign a device up for someone else's games
//   topics  change what a device is told about
//   remove  turn a device off
//   get     what a device is signed up for
//
// The device's push URL is the proof for the last three: only that browser knows it.

const SIGNATURE_WINDOW_MS = 10 * 60 * 1000;
const MAX_PLAYERS = 100_000; // a ceiling on storage, far above any real number
const KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

type Command = (string | number)[];

function store() {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return async function run(...commands: Command[]): Promise<unknown[]> {
    const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`store answered ${res.status}`);
    const out = (await res.json()) as { result?: unknown; error?: string }[];
    const failed = out.find((r) => r.error);
    if (failed) throw new Error(`store: ${failed.error}`);
    return out.map((r) => r.result);
  };
}

const topicsOf = (x: unknown): Topic[] | null =>
  Array.isArray(x) && x.length <= TOPICS.length && x.every((t) => (TOPICS as readonly unknown[]).includes(t)) ? [...new Set(x as Topic[])] : null;

/** A local test push server, only ever on a local chain. */
const testHost = () => (IS_LOCAL ? process.env.PUSH_TEST_HOST : undefined);

type Body = { ok: true; topics?: Topic[] | null } | { error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const run = store();
  if (!run) return res.status(503).json({ error: "Notifications are not switched on here yet." });
  const k = keys(CHAIN.id);
  const body = req.body ?? {};

  try {
    if (body.action === "add") {
      const { address, subscription, issuedAt, signature } = body;
      const topics = topicsOf(body.topics);
      const endpoint = subscription?.endpoint;
      if (typeof address !== "string" || !isAddress(address)) return res.status(400).json({ error: "bad address" });
      if (!isPushEndpoint(endpoint, testHost())) return res.status(400).json({ error: "This browser's push service isn't one we know." });
      const p256dh = subscription?.keys?.p256dh;
      const auth = subscription?.keys?.auth;
      if (typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth)) return res.status(400).json({ error: "bad subscription" });
      if (!topics?.length) return res.status(400).json({ error: "bad topics" });
      if (typeof issuedAt !== "string" || Math.abs(Date.now() - Date.parse(issuedAt)) > SIGNATURE_WINDOW_MS) return res.status(400).json({ error: "That confirmation is out of date. Try again." });
      if (typeof signature !== "string" || !isHex(signature)) return res.status(400).json({ error: "bad signature" });

      const id = await deviceId(endpoint);
      const client = createPublicClient({ chain: CHAIN, transport: http() });
      const valid = await client.verifyMessage({ address, message: consentMessage(address, id, issuedAt), signature }).catch(() => false);
      if (!valid) return res.status(401).json({ error: "That confirmation didn't match the account." });

      const player = address.toLowerCase();
      const [count, previous, devices] = await run(["SCARD", k.all], ["GET", k.device(id)], ["HGETALL", k.player(player)]);
      if (Number(count) >= MAX_PLAYERS) return res.status(503).json({ error: "Notifications are full right now." });

      const drop: Command[] = [];
      // The same browser signed up before for another account: it now belongs to this one.
      if (typeof previous === "string" && previous !== player) drop.push(["HDEL", k.player(previous), id]);
      // Keep the newest few devices.
      const list = devices as string[];
      const held: { id: string; at: number }[] = [];
      for (let i = 0; i + 1 < list.length; i += 2) {
        if (list[i] === id) continue;
        let at = 0;
        try {
          at = (JSON.parse(list[i + 1]) as StoredDevice).at;
        } catch {}
        held.push({ id: list[i], at });
      }
      held.sort((a, b) => a.at - b.at);
      for (const old of held.slice(0, Math.max(0, held.length - (MAX_DEVICES - 1)))) drop.push(["HDEL", k.player(player), old.id], ["DEL", k.device(old.id)]);

      const device: StoredDevice = { subscription: { endpoint, keys: { p256dh, auth } }, topics, at: Date.now() };
      await run(...drop, ["HSET", k.player(player), id, JSON.stringify(device)], ["SET", k.device(id), player], ["SADD", k.all, player]);
      if (typeof previous === "string" && previous !== player) await forgetIfEmpty(run, k, previous);
      return res.json({ ok: true, topics });
    }

    if (body.action === "topics" || body.action === "remove" || body.action === "get") {
      if (!isPushEndpoint(body.endpoint, testHost())) return res.status(400).json({ error: "bad endpoint" });
      const id = await deviceId(body.endpoint);
      const [owner] = await run(["GET", k.device(id)]);
      if (typeof owner !== "string") return res.json({ ok: true, topics: null });
      const [raw] = await run(["HGET", k.player(owner), id]);
      if (typeof raw !== "string") return res.json({ ok: true, topics: null });
      const device = JSON.parse(raw) as StoredDevice;
      if (body.action === "get") return res.json({ ok: true, topics: device.topics });

      const topics = body.action === "remove" ? [] : topicsOf(body.topics);
      if (!topics) return res.status(400).json({ error: "bad topics" });
      if (topics.length === 0) {
        await run(["HDEL", k.player(owner), id], ["DEL", k.device(id)]);
        await forgetIfEmpty(run, k, owner);
        return res.json({ ok: true, topics: null });
      }
      await run(["HSET", k.player(owner), id, JSON.stringify({ ...device, topics })]);
      return res.json({ ok: true, topics });
    }
    return res.status(400).json({ error: "unknown action" });
  } catch (e) {
    console.error("push:", e instanceof Error ? e.message : e);
    return res.status(502).json({ error: "Couldn't save that. Try again in a moment." });
  }
}

async function forgetIfEmpty(run: (...c: Command[]) => Promise<unknown[]>, k: ReturnType<typeof keys>, player: string) {
  const [left] = await run(["HLEN", k.player(player)]);
  if (Number(left) === 0) await run(["SREM", k.all, player]);
}
