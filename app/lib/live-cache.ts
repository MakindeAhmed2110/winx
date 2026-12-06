/**
 * The last live market data (order book, trades, ticker stats), kept in
 * localStorage so a refresh can paint straight away and let the live feeds
 * take over in the background. Anything older than MAX_AGE_MS is ignored and
 * the page loads live as usual.
 */
const PREFIX = "winx:live:";
const MAX_AGE_MS = 60_000;
/** Writes are batched: live feeds update many times a second. */
const WRITE_EVERY_MS = 1_000;

export function readLiveCache<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw) as { t: number; v: T };
    if (!Number.isFinite(t) || Date.now() - t > MAX_AGE_MS) return null;
    return v;
  } catch {
    return null;
  }
}

const pending = new Map<string, () => unknown>();
let timer: number | undefined;
/** Set by clearLiveCache so nothing is saved again before the reload. */
let disabled = false;

function flush() {
  timer = undefined;
  const t = Date.now();
  for (const [key, value] of pending) {
    try {
      window.localStorage.setItem(PREFIX + key, JSON.stringify({ t, v: value() }));
    } catch {
      // storage full or blocked: the cache is only a head start
    }
  }
  pending.clear();
}

/** Save `value()` under `key` at the next batch; the latest call per key wins. */
export function writeLiveCache(key: string, value: () => unknown) {
  if (disabled) return;
  pending.set(key, value);
  if (timer == null) timer = window.setTimeout(flush, WRITE_EVERY_MS);
}

/**
 * Dev only (the footer's Reset cache button): forget every saved feed and
 * stop saving, so the reload that follows is a cold, live-only load.
 */
export function clearLiveCache() {
  disabled = true;
  window.clearTimeout(timer);
  timer = undefined;
  pending.clear();
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(PREFIX)) window.localStorage.removeItem(key);
    }
  } catch {
    // storage blocked: nothing was cached
  }
}

if (typeof window !== "undefined") {
  // Catch the last second of data when the page is refreshed or closed.
  window.addEventListener("pagehide", () => {
    if (timer == null) return;
    window.clearTimeout(timer);
    flush();
  });
}
