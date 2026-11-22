import type { NextApiRequest, NextApiResponse } from "next";

// Where staking is offered. ALLOWED_COUNTRIES (comma-separated ISO codes, e.g. "NG") limits it to those
// countries; BLOCKED_COUNTRIES turns it off in the ones listed. Neither set: everywhere. The country
// comes from the host's geolocation header (Vercel sets x-vercel-ip-country). Practice and watching stay
// open everywhere. The legal opinion decides the lists, not this code.
const list = (v: string | undefined) => (v ?? "").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);

export default function handler(req: NextApiRequest, res: NextApiResponse<{ country: string | null; allowed: boolean }>) {
  const country = ((req.headers["x-vercel-ip-country"] as string | undefined) ?? "").toUpperCase() || null;
  const allow = list(process.env.ALLOWED_COUNTRIES);
  const block = list(process.env.BLOCKED_COUNTRIES);
  let allowed = true;
  if (allow.length) allowed = country !== null && allow.includes(country);
  if (country && block.includes(country)) allowed = false;
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).json({ country, allowed });
}
