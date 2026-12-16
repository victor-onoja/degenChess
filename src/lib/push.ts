import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useDegenAccount } from "./account";
import { consentMessage, deviceId, type Topic } from "./pushShared";

// Notifications on this device: the service worker (public/sw.js), the browser's push subscription,
// and the sign-up stored by /api/push. The server's notifier (tools/notify) sends them.

const VAPID_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

/** Starts the service worker. It only shows notifications: it caches nothing and never touches requests. */
export function registerWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

const isIos = () => typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent) && !("MSStream" in window);
export const isStandalone = () =>
  typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);

/**
 * ok: can be switched on. home-screen: an iPhone, where notifications need the app added to the Home
 * Screen first. blocked: the player said no to this site before (only the browser's settings undo that).
 * off: this browser has no push, or the site has no key yet.
 */
export type Support = "ok" | "home-screen" | "blocked" | "off";

function support(): Support {
  if (typeof window === "undefined") return "off";
  if (isIos() && !isStandalone()) return "home-screen";
  if (!VAPID_KEY || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "off";
  if (Notification.permission === "denied") return "blocked";
  return "ok";
}

async function api(body: object): Promise<{ topics?: Topic[] | null }> {
  const res = await fetch("/api/push", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `Couldn't save that (${res.status}).`);
  return json;
}

function urlBase64ToBytes(base64: string) {
  const raw = atob((base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/**
 * This device's notifications. `topics` is null while they are off (or unknown). `confirm` is set when
 * the browser has agreed but the passkey step still has to happen (some phones won't open the passkey
 * straight after the browser's own question): call it from a tap.
 */
export function usePush() {
  const { signNote } = useDegenAccount();
  const [state, setState] = useState<Support>("off");
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ sub: PushSubscription; topics: Topic[] } | null>(null);

  useEffect(() => {
    const s = support();
    setState(s);
    if (s !== "ok") return;
    let live = true;
    currentSubscription()
      .then(async (sub) => {
        if (!sub || Notification.permission !== "granted") return;
        const { topics } = await api({ action: "get", endpoint: sub.endpoint });
        if (live) setTopics(topics ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const run = useCallback(async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setState(support());
    }
  }, []);

  const signUp = useCallback(
    async (sub: PushSubscription, wanted: Topic[]) => {
      const id = await deviceId(sub.endpoint);
      const issuedAt = new Date().toISOString();
      let signed: { address: `0x${string}`; signature: `0x${string}` };
      try {
        signed = await signNote((address) => consentMessage(address, id, issuedAt));
      } catch (e) {
        setPending({ sub, topics: wanted });
        throw e;
      }
      setPending(null);
      const json = sub.toJSON();
      const { topics } = await api({ action: "add", address: signed.address, subscription: { endpoint: json.endpoint, keys: json.keys }, topics: wanted, issuedAt, signature: signed.signature });
      setTopics(topics ?? wanted);
    },
    [signNote]
  );

  /** Asks the browser, then the passkey, and signs this device up. */
  const enable = useCallback(
    (wanted: Topic[]) =>
      run(async () => {
        if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site. You can allow them in the browser's site settings.");
        const reg = await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
        const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(VAPID_KEY) }));
        await signUp(sub, wanted);
      }),
    [run, signUp]
  );

  const confirm = useCallback(() => run(async () => {
        if (pending) await signUp(pending.sub, pending.topics);
      }), [run, pending, signUp]);

  /** Changes what this device is told about. An empty list turns it off. */
  const choose = useCallback(
    (wanted: Topic[]) =>
      run(async () => {
        const sub = await currentSubscription();
        if (!sub) return setTopics(null);
        if (wanted.length === 0) {
          await api({ action: "remove", endpoint: sub.endpoint });
          await sub.unsubscribe().catch(() => {});
          return setTopics(null);
        }
        const { topics } = await api({ action: "topics", endpoint: sub.endpoint, topics: wanted });
        if (topics === null) await signUp(sub, wanted); // the server forgot this device: sign it up again
        else setTopics(topics ?? wanted);
      }),
    [run, signUp]
  );

  return { support: state, topics, busy, error, enable, choose, confirm: pending ? confirm : null };
}

// "Install app": Chrome and Edge offer it through an event that has to be caught when the page loads.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
let installEvent: InstallEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Call once at start-up (from _app). */
export function catchInstallPrompt() {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installEvent = e as InstallEvent;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    installEvent = null;
    changed();
  });
}

/** "prompt": the browser can install it with one tap. "ios": Share, then Add to Home Screen. null: installed, or not offered. */
export function useInstall(): { how: "prompt" | "ios" | null; install: () => Promise<void> } {
  const ready = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => installEvent !== null,
    () => false
  );
  const [ios, setIos] = useState(false);
  useEffect(() => setIos(isIos() && !isStandalone()), []);
  const install = useCallback(async () => {
    const e = installEvent;
    if (!e) return;
    await e.prompt();
    await e.userChoice.catch(() => null);
    installEvent = null;
    changed();
  }, []);
  return { how: ready ? "prompt" : ios ? "ios" : null, install };
}
