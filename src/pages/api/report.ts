import type { NextApiRequest, NextApiResponse } from "next";
import { createPublicClient, http, isHex, recoverMessageAddress } from "viem";
import { CHAIN, CONTRACT_ADDRESS } from "../../config";
import { degenChessAbi } from "../../contracts/abi";
import { REPORT_NOTE_MAX, REPORT_REASONS, REPORT_WINDOW_SECONDS, reportMessage, reportsKey, type Report } from "../../lib/fairPlay";
import { store } from "../../lib/store";

// A player's fair-play report about a game they just played. Signed by them (their game key for that game, or
// their own key), once per player per game, for a week after it ends. The risk service picks reports up,
// adds what the anti-cheat service and the page-focus record say about the game, and posts it for review.

const SIGNATURE_WINDOW_MS = 10 * 60 * 1000;
const FINISHED = 3;
const client = createPublicClient({ chain: CHAIN, transport: http() });
const contract = { address: CONTRACT_ADDRESS, abi: degenChessAbi } as const;

type Body = { ok: true } | { error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const run = store();
  if (!run) return res.status(503).json({ error: "Reports aren't switched on here yet." });

  const { game, reason, note, issuedAt, signature } = req.body ?? {};
  if (typeof game !== "string" || !/^\d{1,12}$/.test(game)) return res.status(400).json({ error: "which game?" });
  if (typeof reason !== "string" || !(reason in REPORT_REASONS)) return res.status(400).json({ error: "Pick a reason." });
  if (typeof note !== "string" || note.length > REPORT_NOTE_MAX) return res.status(400).json({ error: `Keep the note under ${REPORT_NOTE_MAX} characters.` });
  if (typeof issuedAt !== "string" || !(Math.abs(Date.now() - Date.parse(issuedAt)) <= SIGNATURE_WINDOW_MS)) return res.status(400).json({ error: "That took too long. Try again." });
  if (typeof signature !== "string" || !isHex(signature)) return res.status(400).json({ error: "bad signature" });

  try {
    const signer = await recoverMessageAddress({ message: reportMessage(CHAIN.id, CONTRACT_ADDRESS, game, reason, note, issuedAt), signature }).catch(() => null);
    if (!signer) return res.status(401).json({ error: "bad signature" });
    const id = BigInt(game);
    const [[white, black, , , , status, , , lastMoveAt], [whiteKey, blackKey]] = await Promise.all([
      client.readContract({ ...contract, functionName: "getGame", args: [id] }),
      client.readContract({ ...contract, functionName: "getGameKeys", args: [id] }),
    ]);
    const is = (a: string) => a.toLowerCase() === signer.toLowerCase();
    const by = is(white) || is(whiteKey) ? white : is(black) || is(blackKey) ? black : null;
    if (!by) return res.status(401).json({ error: "Only the players can report a game." });
    if (Number(status) !== FINISHED) return res.status(409).json({ error: "Report a game once it's over." });
    if (Date.now() / 1000 > Number(lastMoveAt) + REPORT_WINDOW_SECONDS) return res.status(409).json({ error: "That game is too old to report." });
    const report: Report = {
      game,
      by: by.toLowerCase(),
      against: (by === white ? black : white).toLowerCase(),
      reason: reason as Report["reason"],
      note: note.replace(/[\u0000-\u001f]/g, " ").trim(),
      at: new Date().toISOString(),
    };
    const [added] = (await run(["HSETNX", reportsKey(CHAIN.id, CONTRACT_ADDRESS), `${game}:${report.by}`, JSON.stringify(report)])) as [number];
    if (!added) return res.status(409).json({ error: "You've already reported this game." });
    return res.json({ ok: true });
  } catch (e) {
    console.error("report:", e instanceof Error ? e.message : e);
    return res.status(502).json({ error: "Couldn't send that just now. Try again." });
  }
}
