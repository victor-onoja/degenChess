import { consentMessage, deviceId, type Topic } from "./pushShared";

// This device's push subscription, without React: used by the notifications hook (push.ts) and by
// sign-up, which turns notifications on by itself.

/** Fired after this device is signed up, so every notifications control on the page can catch up. */
export const PUSH_CHANGED = "awaychess:push";

export const VAPID_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

/** Starts the service worker. It only shows notifications: it caches nothing and never touches requests. */
export function registerWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

export const isIos = () => typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent) && !("MSStream" in window);
export const isStandalone = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);

/**
 * ok: can be switched on. home-screen: an iPhone, where notifications need the app added to the Home
 * Screen first. blocked: the player said no to this site before (only the browser's settings undo that).
 * off: this browser has no push, or the site has no key yet.
 */
export type Support = "ok" | "home-screen" | "blocked" | "off";

export function support(): Support {
  if (typeof window === "undefined") return "off";
  if (isIos() && !isStandalone()) return "home-screen";
  if (!VAPID_KEY || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "off";
  if (Notification.permission === "denied") return "blocked";
  return "ok";
}

export async function api(body: object): Promise<{ topics?: Topic[] | null }> {
  const res = await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `Couldn't save that (${res.status}).`);
  return json;
}

export function urlBase64ToBytes(base64: string) {
  const raw = atob((base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/**
 * Asks the browser and subscribes this device. Null when the browser says no, can't, or won't ask without
 * a tap (Safari and Firefox): the steps after sign-up then offer a button. Never throws.
 */
export async function subscribeDevice(): Promise<PushSubscription | null> {
  try {
    if (support() !== "ok") return null;
    if (Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") return null;
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    return (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(VAPID_KEY) }));
  } catch {
    return null;
  }
}

/** Signs this device up for `topics` with the player's money key (already unlocked: no extra prompt). */
export async function saveDevice(sub: PushSubscription, address: `0x${string}`, sign: (message: string) => Promise<`0x${string}`>, topics: Topic[]) {
  const id = await deviceId(sub.endpoint);
  const issuedAt = new Date().toISOString();
  const signature = await sign(consentMessage(address, id, issuedAt));
  const json = sub.toJSON();
  await api({ action: "add", address, subscription: { endpoint: json.endpoint, keys: json.keys }, topics, issuedAt, signature });
  window.dispatchEvent(new Event(PUSH_CHANGED));
}
