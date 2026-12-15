export type DeskTrade = {
  venue: "private" | "hyperliquid";
  kind: "open" | "close" | "tp" | "sl";
  market: string;
  at: number;
};

export type DeskVerdict = {
  tone: "ok" | "thin" | "short";
  title: string;
  detail: string;
};

export type DeskPool = {
  ok: true;
  left: number;
  house: number;
  fees: number;
  seized: number;
  poolHeld: number;
  vaultReserve: number;
  traders: number;
  longs: number;
  shorts: number;
  book: number;
  cover: number | null;
  verdict: DeskVerdict;
  cap: string;
  markets: { id: number; label: string; longOi: number; shortOi: number }[];
};

export type DeskStats = {
  at: number;
  presence: "database" | "memory";
  users: { onSite: number; connected: number };
  trades: {
    indexing: boolean;
    error: string | null;
    hour: number;
    today: number;
    all: number;
    privateOpens: number;
    privateCloses: number;
    publicFills: number;
    recent: DeskTrade[];
  };
  pool: DeskPool | { ok: false; error: string };
};
