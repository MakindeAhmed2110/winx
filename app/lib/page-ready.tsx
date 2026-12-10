import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";

type Report = (id: string, ready: boolean | null) => void;

/** loading: skeletons up. revealing: content fading in. done: skeletons gone. */
export type RevealPhase = "loading" | "revealing" | "done";

const PageReadyContext = createContext<Report | null>(null);

export const PageReadyProvider = PageReadyContext.Provider;

/** How long the content fade-in runs before the skeletons leave the DOM. */
const REVEAL_MS = 450;

/**
 * Tell the nearest page-ready gate whether this part of the page has finished
 * its first load. Unmounting drops the entry so hidden parts never block.
 */
export function useReportReady(name: string, ready: boolean) {
  const report = useContext(PageReadyContext);
  const id = `${name}:${useId()}`;
  useEffect(() => {
    if (!report) return;
    report(id, ready);
    return () => report(id, null);
  }, [report, id, ready]);
}

/** True once the window `load` event has fired and web fonts are in. */
function useDocumentLoaded() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const finish = () => {
      const fonts = document.fonts?.ready ?? Promise.resolve();
      void fonts.then(() => {
        if (!cancelled) setLoaded(true);
      });
    };
    if (document.readyState === "complete") finish();
    else window.addEventListener("load", finish, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener("load", finish);
    };
  }, []);
  return loaded;
}

/** Resolves once every eager image has loaded (or failed) and decoded, and late fonts are in. */
async function settleAssets() {
  const images = [...document.images].filter((img) => img.loading !== "lazy");
  await Promise.all(
    images.map(
      (img) =>
        new Promise<void>((resolve) => {
          const done = () => {
            if (img.naturalWidth > 0) void img.decode().catch(() => {}).then(() => resolve());
            else resolve();
          };
          if (img.complete) return done();
          img.addEventListener("load", done, { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        }),
    ),
  );
  await (document.fonts?.ready ?? Promise.resolve());
}

/**
 * Collects readiness from every `useReportReady` below it, plus the document
 * itself and any `extraReady` the page computes. Once all are done it waits for
 * every image and font, then reveals, and stays revealed. `maxWaitMs` is only
 * a fail-safe so a dead third-party feed can't hold the page forever.
 */
export function usePageReadyGate(extraReady: boolean, maxWaitMs = 20_000) {
  const entries = useRef(new Map<string, boolean>());
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [phase, setPhase] = useState<RevealPhase>("loading");
  const docLoaded = useDocumentLoaded();
  const reveal = useCallback(() => setPhase((p) => (p === "loading" ? "revealing" : p)), []);

  const report = useCallback<Report>((id, ready) => {
    const map = entries.current;
    if (ready === null) {
      if (!map.delete(id)) return;
    } else {
      if (map.get(id) === ready) return;
      map.set(id, ready);
    }
    bump();
  }, []);

  useEffect(() => {
    if (phase !== "loading" || !docLoaded || !extraReady) return;
    for (const ready of entries.current.values()) if (!ready) return;
    let cancelled = false;
    let frame = 0;
    void settleAssets().then(() => {
      // Wait a frame so the last loader's content paints before the reveal.
      if (!cancelled) frame = requestAnimationFrame(reveal);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [version, docLoaded, extraReady, phase, reveal]);

  useEffect(() => {
    if (phase !== "revealing") return;
    const timer = window.setTimeout(() => setPhase("done"), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    const timer = window.setTimeout(reveal, maxWaitMs);
    return () => window.clearTimeout(timer);
  }, [maxWaitMs, reveal]);

  return { phase, revealed: phase !== "loading", report };
}
