import type { NextApiRequest, NextApiResponse } from "next";

// Who is looking for an opponent right now: the numbers of their open games. Quick pairing only seats
// you against someone who is still at their board, which the contract can't know.
//
// Kept in memory, and the host may run several copies of this server that don't share it. So a waiting
// page checks in often enough to reach every copy, and a search asks several times (src/lib/seek.ts).
// The list is only a hint: the app reads each game from the contract before anyone stakes anything.

const STALE_MS = 15_000;
const MOST = 200;
const seeking = new Map<string, number>(); // game -> last seen

type Body = { games: string[] } | { error: string };

export default function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  const now = Date.now();
  res.setHeader("Cache-Control", "no-store");
  for (const [game, seen] of seeking) if (now - seen > STALE_MS) seeking.delete(game);

  if (req.method === "POST") {
    const { game, here } = req.body ?? {};
    if (typeof game !== "string" || !/^\d{1,12}$/.test(game)) return res.status(400).json({ error: "bad request" });
    if (here !== true) seeking.delete(game);
    else if (seeking.has(game) || seeking.size < MOST) seeking.set(game, now);
  } else if (req.method !== "GET") return res.status(405).json({ error: "GET or POST" });

  return res.status(200).json({ games: [...seeking.keys()] });
}
