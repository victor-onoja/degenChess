import type { NextApiRequest, NextApiResponse } from "next";
import { createPublicClient, http, isHex, recoverMessageAddress } from "viem";
import { CHAIN, CONTRACT_ADDRESS } from "../../config";
import { degenChessAbi } from "../../contracts/abi";
import { encodeFocus, FOCUS_TTL_SECONDS, focusKey, focusMessage } from "../../lib/fairPlay";
import { store } from "../../lib/store";

// Fair play: whether a player left the game page during their own move (see src/lib/turnFocus.ts). Each
// record is signed by the game key registered for that side of the game, so nobody can write one for someone
// else, and each move's record is written once. Only the risk service reads them.

const MAX_PLY = 2000;
const DAY_MS = 86_400_000;
const client = createPublicClient({ chain: CHAIN, transport: http() });
const contract = { address: CONTRACT_ADDRESS, abi: degenChessAbi } as const;

const whole = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : null);

type Body = { ok: true } | { error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const run = store();
  if (!run) return res.status(503).json({ error: "not switched on here" });

  const { game, ply: p, count: c, ms: m, hiddenMs: h, signature } = req.body ?? {};
  const ply = whole(p, MAX_PLY);
  const count = whole(c, 10_000);
  const ms = whole(m, DAY_MS);
  const hiddenMs = whole(h, DAY_MS);
  if (typeof game !== "string" || !/^\d{1,12}$/.test(game) || !ply || count === null || ms === null || hiddenMs === null || hiddenMs > ms)
    return res.status(400).json({ error: "bad record" });
  if (typeof signature !== "string" || !isHex(signature)) return res.status(400).json({ error: "bad signature" });

  try {
    const focus = { count, ms, hiddenMs };
    const signer = await recoverMessageAddress({ message: focusMessage(CHAIN.id, CONTRACT_ADDRESS, game, ply, focus), signature }).catch(() => null);
    if (!signer) return res.status(401).json({ error: "bad signature" });
    const id = BigInt(game);
    // The move this is about can take a moment to reach the node we ask.
    let info: readonly unknown[] = [];
    let keys: readonly [`0x${string}`, `0x${string}`] = ["0x", "0x"];
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500));
      [info, keys] = await Promise.all([
        client.readContract({ ...contract, functionName: "getGame", args: [id] }),
        client.readContract({ ...contract, functionName: "getGameKeys", args: [id] }),
      ]);
      if (BigInt(info[9] as bigint) >= BigInt(ply)) break;
    }
    const [white, black, , , , , , , , moveCount] = info as [`0x${string}`, `0x${string}`, ...unknown[]];
    if (BigInt(moveCount as bigint) < BigInt(ply)) return res.status(409).json({ error: "that move isn't on the board" });
    // White plays the odd moves. The player's own address is accepted too (moves can be sent without a key).
    const [player, key] = ply % 2 === 1 ? [white, keys[0]] : [black, keys[1]];
    const same = (a: string) => a.toLowerCase() === signer.toLowerCase();
    if (!same(player) && !same(key)) return res.status(401).json({ error: "not that player's key" });
    const k = focusKey(CHAIN.id, CONTRACT_ADDRESS, game);
    await run(["HSETNX", k, String(ply), encodeFocus(focus)], ["EXPIRE", k, FOCUS_TTL_SECONDS]);
    return res.json({ ok: true });
  } catch (e) {
    console.error("focus:", e instanceof Error ? e.message : e);
    return res.status(502).json({ error: "couldn't save it" });
  }
}
