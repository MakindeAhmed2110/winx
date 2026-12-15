import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("docs", "routes/docs.tsx"),
  route("pool", "routes/pool.tsx"),
  route("ops", "routes/ops.tsx"),
  // One phone dock shared by the three app tabs (see dock-layout.tsx).
  layout("routes/dock-layout.tsx", [
    route("trade", "routes/trade.tsx"),
    route("markets", "routes/markets.tsx"),
    route("portfolio", "routes/portfolio.tsx"),
  ]),
] satisfies RouteConfig;
