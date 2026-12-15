import type { IncomingMessage, ServerResponse } from "node:http";
import { handleDeskRequest } from "../desk-middleware.ts";

export default function handler(req: IncomingMessage, res: ServerResponse) {
  return handleDeskRequest(req, res);
}
