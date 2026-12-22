import { demoActive } from "./demo-account";
import { rememberedExternalWallets } from "./injected-wallets";
import { privyAppId } from "./privy-env";

/**
 * Onboarding: full screen on phones, a pop-up window over the dashboard on
 * wider screens. Shown once per browser. It counts as seen the moment it
 * opens, finished or not. Reloading the same tab partway through (phones do
 * that when you switch to your mail for the code) carries on where you were.
 *
 * `?onboarding` shows it again on any device; `?onboarding=3` opens screen 3.
 */
const SEEN_KEY = "winx.onboarding.v1";
/** This tab's progress: gone once it ends or the tab closes. */
const PROGRESS_KEY = "winx.onboarding.progress";
/** From this width the app uses its desktop layout (Tailwind's lg). */
export const ONBOARDING_POPUP = "(min-width: 1024px)";

export type OnboardingProgress = {
  step: number;
  /** Opened with `?onboarding`, so it shows to people who are signed in too. */
  asked: boolean;
  email: string;
};

export function onboardingProgress(): OnboardingProgress | null {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(PROGRESS_KEY) ?? "null") as OnboardingProgress | null;
    return saved && Number.isInteger(saved.step) && saved.step >= 0 && saved.step <= 5 ? saved : null;
  } catch {
    return null;
  }
}

export function saveOnboardingProgress(progress: OnboardingProgress | null) {
  try {
    if (progress) window.sessionStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
    else window.sessionStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Storage blocked: a reload starts over.
  }
}

function markSeen() {
  try {
    window.localStorage.setItem(SEEN_KEY, "done");
  } catch {
    // Storage blocked: it shows again next visit.
  }
}

function seen() {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    return false;
  }
}

/** The screen asked for in the address (0-based), or null when it isn't asked for. */
function onboardingParam(): number | null {
  const value = new URLSearchParams(window.location.search).get("onboarding");
  if (value === null) return null;
  const n = Number.parseInt(value, 10);
  return n >= 1 && n <= 6 ? n - 1 : 0;
}

function hasSession() {
  try {
    return Boolean(
      window.localStorage.getItem("privy:token") ?? window.localStorage.getItem("privy:refresh_token"),
    );
  } catch {
    return false;
  }
}

/** Decided once per page load, before the first paint. */
export function shouldShowOnboarding(): boolean {
  // Without Privy there is no sign-in to offer, so never stand in the way.
  if (typeof window === "undefined" || !privyAppId || demoActive()) return false;
  const asked = onboardingParam();
  if (asked !== null) {
    saveOnboardingProgress({ step: asked, asked: true, email: "" });
    // Out of the address, so a reload doesn't start it over.
    const url = new URL(window.location.href);
    url.searchParams.delete("onboarding");
    window.history.replaceState(window.history.state, "", url);
    return true;
  }
  if (onboardingProgress()) return true;
  if (seen()) return false;
  markSeen();
  // Already signed in, or has used a wallet here before: not new.
  if (hasSession() || rememberedExternalWallets().length > 0) return false;
  saveOnboardingProgress({ step: 0, asked: false, email: "" });
  return true;
}
