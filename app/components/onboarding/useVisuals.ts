import { useCallback, useEffect, useRef, useState } from "react";

export type VisualName = "butterfly" | "eyes" | "vault";
export type VisualStep = { vis: VisualName; show?: number };

type Visual = { el: HTMLIFrameElement | null; warm: boolean; show: number | null; ready: boolean };

/**
 * Runs the three live backgrounds (public/onboarding/visuals). They share one
 * smoke clock, so a cross fade only changes what sits in the smoke, and any
 * that is off screen is paused.
 */
export function useVisuals(step: VisualStep, onLook: (look: number) => void) {
  const visuals = useRef<Record<VisualName, Visual>>({
    butterfly: { el: null, warm: false, show: null, ready: false },
    eyes: { el: null, warm: false, show: null, ready: false },
    vault: { el: null, warm: false, show: null, ready: false },
  });
  const [ready, setReady] = useState<Record<VisualName, boolean>>({ butterfly: false, eyes: false, vault: false });
  const start = useRef(performance.now());
  const current = useRef(step);
  const previous = useRef<VisualName | null>(null);
  const look = useRef(onLook);
  look.current = onLook;

  const send = useCallback((name: VisualName, message: Record<string, unknown>) => {
    const t = (performance.now() - start.current) / 1000 + 30;
    visuals.current[name].el?.contentWindow?.postMessage({ winx: 1, t, ...message }, window.location.origin);
  }, []);

  const rest = useCallback(() => {
    for (const name of Object.keys(visuals.current) as VisualName[]) {
      if (name !== current.current.vis && !visuals.current[name].warm) send(name, { active: false });
    }
  }, [send]);

  useEffect(() => {
    const was = previous.current;
    previous.current = step.vis;
    current.current = step;
    const v = visuals.current[step.vis];
    if (step.show !== undefined) v.show = step.show;
    send(step.vis, {
      active: true,
      ...(v.show !== null && { show: v.show }),
      // the eyes and the vault start again each time their screen arrives
      ...(was !== step.vis && step.vis !== "butterfly" && { restart: true }),
    });
    // once the cross fade is over, let the hidden ones rest
    const timer = window.setTimeout(rest, 1300);
    return () => window.clearTimeout(timer);
  }, [step, send, rest]);

  useEffect(() => {
    const timers: number[] = [];
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const name = (Object.keys(visuals.current) as VisualName[]).find(
        (n) => visuals.current[n].el && visuals.current[n].el?.contentWindow === event.source,
      );
      if (!name || !event.data) return;
      if (name === "eyes" && typeof event.data.look === "number") return look.current(event.data.look);
      if (!event.data.ready) return;
      const v = visuals.current[name];
      // Run each one briefly as it loads, so it is built before its screen comes up.
      v.warm = true;
      if (name === current.current.vis && current.current.show !== undefined) v.show = current.current.show;
      send(name, { active: true, ...(v.show !== null && { show: v.show }) });
      timers.push(window.setTimeout(() => setReady((r) => ({ ...r, [name]: true })), 300));
      timers.push(
        window.setTimeout(() => {
          v.warm = false;
          rest();
        }, 1200),
      );
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      for (const t of timers) window.clearTimeout(t);
    };
  }, [send, rest]);

  const attach = useCallback(
    (name: VisualName) => (el: HTMLIFrameElement | null) => {
      visuals.current[name].el = el;
    },
    [],
  );

  return { attach, ready };
}
