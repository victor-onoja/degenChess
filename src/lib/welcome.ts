// The set-up steps a new player is shown once, after their account and username exist. Remembered on
// this device as the step they are on, so a reload or a first game in between picks up where they were.

const KEY = "awaychess.welcome";

/** Called when an account is created here. */
export function startWelcome() {
  try {
    if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, "0");
  } catch {}
}

/** The step to show, or null when there is nothing (left) to show. */
export function welcomeStep(): number | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved !== null && /^\d+$/.test(saved) ? Number(saved) : null;
  } catch {
    return null;
  }
}

export function saveWelcome(step: number | "done") {
  try {
    localStorage.setItem(KEY, String(step));
  } catch {}
}
