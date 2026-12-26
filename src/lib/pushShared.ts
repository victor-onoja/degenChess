// Shared by the website (/api/push) and the notifier on the server (tools/notify). Plain TypeScript with
// no imports, so Node can load it directly.

/** What a player can be told about. games: someone sat down at your board, a cup opponent opened your
 * game, your move in a game without a clock. cups: a tournament you joined starts soon, or has started.
 * open: someone created a game and is waiting for an opponent (at most one every few minutes). */
export const TOPICS = ["games", "cups", "open"] as const;
export type Topic = (typeof TOPICS)[number];

/** Most devices one account keeps notifications on. A new one pushes out the oldest. */
export const MAX_DEVICES = 5;

/**
 * The push services browsers use. A subscription is a URL the server will later POST to, so only these
 * hosts are stored or sent to; anything else (an address inside our own network, say) is refused.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: unknown, extraHost?: string): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (extraHost && url.host === extraHost) return true; // a local test server, never set on a live site
  return url.protocol === "https:" && url.port === "" && !url.username && !url.password && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

/** Storage keys, one set per chain so testnet and mainnet never mix. */
export const keys = (chainId: number) => ({
  /** Hash for one player: device id -> stored device. */
  player: (address: string) => `${chainId}:push:player:${address.toLowerCase()}`,
  /** Device id -> the player it belongs to. */
  device: (id: string) => `${chainId}:push:device:${id}`,
  /** Every player with at least one device. */
  all: `${chainId}:push:all`,
});

export interface StoredDevice {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  topics: Topic[];
  /** Unix ms it was added. */
  at: number;
}

/** What a player signs (once, with their passkey) to turn notifications on for one device. */
export const consentMessage = (address: string, device: string, issuedAt: string) =>
  `Away Chess notifications\n\nSend notifications about my games to this device.\n\nAccount: ${address.toLowerCase()}\nDevice: ${device}\nTime: ${issuedAt}`;

/** A short id for a device, from its push URL (hex of SHA-256, first 32 characters). */
export async function deviceId(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(hash)]
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
