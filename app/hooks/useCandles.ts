import { useEffect, useRef, useState } from "react";
import { fetchBars, mergeBars, PAGE, watchBar, INTERVAL_MS, type Bar, type Interval } from "../lib/chart/candles";
import { useTabActive } from "../lib/tab-alive";

/** Refetch of the newest candles, in case the live feed missed something. */
const CATCH_UP_MS = 30_000;

export type CandleFeed = {
  /** Which request the bars belong to; changes when the market or range does. */
  key: string;
  bars: Bar[];
  status: "loading" | "ready" | "error";
  loadOlder: () => void;
  retry: () => void;
};

/** Candles for one market and candle size: history, then the live candle. */
export function useCandles(coin: string | null, interval: Interval, from: number | null, to: number): CandleFeed {
  const key = `${coin}|${interval}|${from}|${to}`;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; bars: Bar[]; status: CandleFeed["status"] }>({
    key,
    bars: [],
    status: "loading",
  });
  const active = useTabActive();
  const current = useRef(key);
  current.current = key;
  const older = useRef({ busy: false, done: false });
  const oldest = useRef<number | null>(null);
  const ms = INTERVAL_MS[interval];

  useEffect(() => {
    older.current = { busy: false, done: from == null };
    oldest.current = null;
    setState({ key, bars: [], status: "loading" });
    if (!coin) return;
    let cancelled = false;
    // A page more than what shows, so the first scroll back is instant.
    fetchBars(coin, interval, from == null ? 0 : from - PAGE * ms, Date.now()).then(
      (bars) => {
        if (cancelled) return;
        oldest.current = bars[0]?.t ?? null;
        setState({ key, bars, status: "ready" });
      },
      () => {
        if (!cancelled) setState({ key, bars: [], status: "error" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = state.status === "ready" && state.key === key;
  useEffect(() => {
    if (!coin || !active || !ready) return;
    const add = (next: Bar[]) =>
      setState((s) => (s.key === key && next.length ? { ...s, bars: mergeBars(s.bars, next) } : s));
    const catchUp = () => {
      if (document.hidden) return;
      fetchBars(coin, interval, Date.now() - ms * 5, Date.now()).then(
        (next) => {
          if (current.current === key) add(next);
        },
        () => {},
      );
    };
    const stop = watchBar(coin, interval, (bar) => add([bar]));
    const timer = window.setInterval(catchUp, CATCH_UP_MS);
    document.addEventListener("visibilitychange", catchUp);
    return () => {
      stop();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", catchUp);
    };
  }, [key, active, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadOlder = () => {
    const end = oldest.current;
    if (!coin || end == null || older.current.busy || older.current.done) return;
    const mark = older.current;
    mark.busy = true;
    fetchBars(coin, interval, end - PAGE * ms, end - 1).then(
      (bars) => {
        mark.busy = false;
        if (current.current !== key) return;
        if (!bars.length) {
          mark.done = true;
          return;
        }
        oldest.current = bars[0].t;
        setState((s) => (s.key === key ? { ...s, bars: mergeBars(bars, s.bars) } : s));
      },
      () => {
        mark.busy = false;
      },
    );
  };

  return {
    key,
    bars: state.key === key ? state.bars : [],
    status: state.key === key ? state.status : "loading",
    loadOlder,
    retry: () => setAttempt((n) => n + 1),
  };
}
