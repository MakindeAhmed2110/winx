import type { IncomingMessage, ServerResponse } from "node:http";
import { handleStopsRequest } from "../stops-middleware.ts";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleStopsRequest(req, res);
}
