import type { NextApiRequest, NextApiResponse } from "next";
import { createPublicClient, http, isHex, verifyMessage } from "viem";
import { CHAIN, TOURNAMENTS_ADDRESS } from "../../config";
import { tournamentsAbi } from "../../contracts/abi";
import { MAX_AHEAD_SECONDS, startMessage, startsKey } from "../../lib/startTime";
import { store } from "../../lib/store";

// When tournaments start. GET: every start time that has been set. POST: the host sets or moves theirs,
// signed with their passkey, until they press Start. Players who joined are reminded by the notifier
// (tools/notify), which reads the same store.

const SIGNATURE_WINDOW_MS = 10 * 60 * 1000;

type Body = { starts: Record<string, number> } | { ok: true } | { error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  const run = store();
  if (req.method === "GET") {
    // Every visitor asks, so the host's network answers most of them.
    res.setHeader("Cache-Control", "public, s-maxage=20, stale-while-revalidate=60");
    if (!run || !TOURNAMENTS_ADDRESS) return res.json({ starts: {} });
    try {
      const [list] = (await run(["HGETALL", startsKey(CHAIN.id, TOURNAMENTS_ADDRESS)])) as [string[] | null];
      const starts: Record<string, number> = {};
      for (let i = 0; i + 1 < (list?.length ?? 0); i += 2) starts[list![i]] = Number(list![i + 1]);
      return res.json({ starts });
    } catch (e) {
      console.error("starts:", e instanceof Error ? e.message : e);
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).json({ error: "Couldn't read the start times." });
    }
  }

  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "GET or POST" });
  if (!run || !TOURNAMENTS_ADDRESS) return res.status(503).json({ error: "Start times are not switched on here yet." });
  const { tournament, startsAt, issuedAt, signature } = req.body ?? {};
  if (typeof tournament !== "string" || !/^\d{1,12}$/.test(tournament)) return res.status(400).json({ error: "which tournament?" });
  const now = Date.now() / 1000;
  if (!Number.isInteger(startsAt) || startsAt <= now || startsAt > now + MAX_AHEAD_SECONDS) return res.status(400).json({ error: "Pick a time in the next 90 days." });
  if (typeof issuedAt !== "string" || !(Math.abs(Date.now() - Date.parse(issuedAt)) <= SIGNATURE_WINDOW_MS)) return res.status(400).json({ error: "That confirmation is out of date. Try again." });
  if (typeof signature !== "string" || !isHex(signature)) return res.status(400).json({ error: "bad signature" });

  try {
    const client = createPublicClient({ chain: CHAIN, transport: http() });
    const contract = { address: TOURNAMENTS_ADDRESS, abi: tournamentsAbi } as const;
    const id = BigInt(tournament);
    // A tournament made a moment ago can take a moment to reach the node we ask.
    let count = 0n;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
      count = await client.readContract({ ...contract, functionName: "count" });
      if (id < count) break;
    }
    if (id >= count) return res.status(404).json({ error: "That tournament does not exist." });
    const [[host, , , , , , , started], [, , , , , cancelled]] = await Promise.all([
      client.readContract({ ...contract, functionName: "get", args: [id] }),
      client.readContract({ ...contract, functionName: "getPrize", args: [id] }),
    ]);
    const valid = await verifyMessage({ address: host, message: startMessage(tournament, startsAt, issuedAt), signature }).catch(() => false);
    if (!valid) return res.status(401).json({ error: "Only the host can set the start time." });
    if (started || cancelled) return res.status(409).json({ error: started ? "It has already started." : "It was cancelled." });
    await run(["HSET", startsKey(CHAIN.id, TOURNAMENTS_ADDRESS), tournament, String(startsAt)]);
    return res.json({ ok: true });
  } catch (e) {
    console.error("starts:", e instanceof Error ? e.message : e);
    return res.status(502).json({ error: "Couldn't save the start time. Try again in a moment." });
  }
}
