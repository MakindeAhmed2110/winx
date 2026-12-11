import type { Route } from "./+types/home";
import { StockLanding } from "../components/landing/StockLanding";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Winx - Private Perpetual Dex" },
    {
      name: "description",
      content:
        "Hide your positions from the public. Private orderbook, private market, private settlement on Robinhood Chain.",
    },
  ];
}

export default function Home() {
  return <StockLanding />;
}
