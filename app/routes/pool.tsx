import type { Route } from "./+types/pool";
import { PoolPage } from "../components/pool/PoolPage";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Liquidity pool · Winx Perp" },
    {
      name: "description",
      content: "The Winx house liquidity pool: balance, fees, liquidated margin and open interest, read live from the contracts.",
    },
  ];
}

export default function Pool() {
  return <PoolPage />;
}
