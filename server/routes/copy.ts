import type { IncomingMessage, ServerResponse } from "node:http";
import { handleCopyRequest } from "../copy-middleware.ts";

export const maxDuration = 60;

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleCopyRequest(req, res);
}
