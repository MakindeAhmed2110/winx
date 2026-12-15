import { useEffect } from "react";
import { useAccount } from "wagmi";

const KEY = "winx.here";

/** Counts browsers that have the site open. Sends a random id, not a wallet. */
export function DeskPulse() {
  const { address } = useAccount();

  useEffect(() => {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(KEY, id);
    }
    const beat = () => {
      void fetch("/api/desk", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "beat", id, connected: Boolean(address) }),
      }).catch(() => undefined);
    };
    beat();
    const timer = window.setInterval(beat, 20_000);
    return () => window.clearInterval(timer);
  }, [address]);

  return null;
}
