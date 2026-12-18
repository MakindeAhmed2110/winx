import { demoActive } from "./demo-account";
import { rememberedExternalWallets } from "./injected-wallets";
import { privyAppId } from "./privy-env";

/**
 * Phone onboarding: who sees it, and where they were if the page reloads.
 *
 * - no value: never seen it
 * - "intro":  signed in, still going through the screens
 * - "done":   finished, or was already a user before it existed
 *
 * `?onboarding` shows it again on any device; `?onboarding=3` opens screen 3.
 */
const KEY = "winx.onboarding.v1";
/** Below this width the app uses its phone layout (Tailwind's lg). */
const PHONE = "(max-width: 1023.98px)";

export type OnboardingStage = "intro" | "done" | null;

export function onboardingStage(): OnboardingStage {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === "intro" || value === "done" ? value : null;
  } catch {
    return null;
  }
}

export function setOnboardingStage(stage: "intro" | "done") {
  try {
    window.localStorage.setItem(KEY, stage);
  } catch {
    // Storage blocked: it shows again next visit.
  }
}

/** The screen asked for in the address (0-based), or null when it isn't asked for. */
export function onboardingParam(): number | null {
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
  if (onboardingParam() !== null) return true;
  const stage = onboardingStage();
  if (stage === "done" || !window.matchMedia(PHONE).matches) return false;
  if (stage === "intro") return true;
  // Already signed in, or has used a wallet here before: not new.
  if (hasSession() || rememberedExternalWallets().length > 0) {
    setOnboardingStage("done");
    return false;
  }
  return true;
}
