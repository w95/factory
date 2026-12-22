import { createInterface } from "node:readline";
import { MCP_TOKEN_ENV, MCP_URL_ENV } from "../mcp-env";

/**
 * A stdio MCP server that holds no tools of its own: each message the agent sends goes to the factory's gateway as one
 * POST, and the gateway's JSON answer comes back on stdout. The agent's side holds only the turn's token; the server's
 * own credential stays with the factory.
 */
const GATEWAY_ERROR = -32004;
const url = process.env[MCP_URL_ENV];
const token = process.env[MCP_TOKEN_ENV];

let session: string | null = null;
let protocolVersion: string | null = null;

type Id = string | number;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const write = (frame: object): void => void process.stdout.write(`${JSON.stringify(frame)}\n`);
const failure = (id: Id, message: string) => write({ jsonrpc: "2.0", id, error: { code: GATEWAY_ERROR, message } });

async function relay(message: Record<string, unknown>): Promise<void> {
  if (typeof message.method !== "string") return;
  const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
  if (!url || !token) {
    if (id !== null) failure(id, "The factory's MCP gateway is not configured for this turn.");
    return;
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(session !== null && { "mcp-session-id": session }),
        ...(protocolVersion !== null && { "mcp-protocol-version": protocolVersion }),
      },
      body: JSON.stringify(message),
    });
  } catch {
    if (id !== null) failure(id, "The factory's MCP gateway could not be reached.");
    return;
  }
  session = response.headers.get("mcp-session-id") ?? session;
  if (id === null) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await response.text());
  } catch {
    body = null;
  }
  if (!isRecord(body) || body.jsonrpc !== "2.0" || !("result" in body || "error" in body)) return failure(id, `The factory's MCP gateway answered ${response.status}.`);
  if (message.method === "initialize" && isRecord(body.result) && typeof body.result.protocolVersion === "string") protocolVersion = body.result.protocolVersion;
  write({ ...body, id });
}

/** A notification is delivered before anything sent after it, so `initialized` never trails the first request. Requests do not wait for each other. */
let notified: Promise<void> = Promise.resolve();

createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (!isRecord(message)) return;
  const next = message;
  notified = "id" in next ? notified.then(() => void relay(next)) : notified.then(() => relay(next));
});
