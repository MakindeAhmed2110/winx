import type { Route } from "./+types/ops";
import { DeskPage } from "../components/desk/DeskPage";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Winx" },
    { name: "robots", content: "noindex, nofollow" },
  ];
}

export default function Ops() {
  return <DeskPage />;
}
