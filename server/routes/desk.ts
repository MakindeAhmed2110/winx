import type { IncomingMessage, ServerResponse } from "node:http";
import { handleDeskRequest } from "../desk-middleware.ts";

/** The first read scans the engine, then the pool. */
export const maxDuration = 60;

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleDeskRequest(req, res);
}
