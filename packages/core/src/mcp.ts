import { z } from "zod";

/** The shape of a per-turn MCP token (`smt1.<turn id, base64url>.<HMAC-SHA256, base64url>`), for scans that look for one. */
export const MCP_TOKEN_PATTERN = /smt1\.[A-Za-z0-9_-]{1,270}\.[A-Za-z0-9_-]{43}/;

export const MCP_LIMITS = {
  servers: 10,
  toolsPerServer: 100,
  headerValueBytes: 4096,
  urlBytes: 2048,
  bodyBytes: 1024 * 1024,
  responseBytes: 4 * 1024 * 1024,
  callsPerTurn: 500,
  openCallsPerTurn: 8,
  callTimeoutMs: 120_000,
} as const;

/** The report server keeps `factory`, so the agent's tool names never collide with an owner's server. */
const RESERVED_SERVER_NAMES: ReadonlySet<string> = new Set(["factory"]);

export const McpServerName = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,30}$/, "expected a lowercase name of letters, digits and dashes, at most 31 characters")
  .refine((name) => !RESERVED_SERVER_NAMES.has(name), "this name is taken by the factory's own server")
  .brand<"McpServerName">();
export type McpServerName = z.infer<typeof McpServerName>;

export const McpToolName = z.string().regex(/^[A-Za-z0-9_.\/-]{1,128}$/, "expected a tool name of letters, digits, _ . / and -");

/** Null allows every tool the server lists. */
export const McpAllowedTools = z.array(McpToolName).min(1).max(MCP_LIMITS.toolsPerServer).nullable();
export type McpAllowedTools = z.infer<typeof McpAllowedTools>;

/** Headers the gateway sets itself, or that would change how the upstream request is framed. */
const GATEWAY_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "mcp-protocol-version",
  "mcp-session-id",
  "transfer-encoding",
  "upgrade",
]);

export const McpAuthHeader = z.strictObject({
  name: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/, "expected a header name")
    .refine((name) => !GATEWAY_HEADERS.has(name.toLowerCase()), "the gateway sets this header itself"),
  value: z
    .string()
    .min(1)
    .max(MCP_LIMITS.headerValueBytes)
    .regex(/^[\x20-\x7e]+$/, "expected printable ASCII"),
});
export type McpAuthHeader = z.infer<typeof McpAuthHeader>;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Why the factory will not forward to this URL, or null. Plain http is for a loopback fake in local runs only. */
export function mcpUrlIssue(text: string, allowLoopbackHttp: boolean): string | null {
  if (text.length > MCP_LIMITS.urlBytes) return "the URL is too long";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "expected an absolute URL";
  }
  if (url.username || url.password) return "put the credential in the header, not in the URL";
  if (url.hash) return "the URL must not carry a fragment";
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && allowLoopbackHttp && LOOPBACK_HOSTS.has(url.hostname)) return null;
  return "expected an https URL";
}

export const toolAllowed = (allowed: McpAllowedTools, tool: string): boolean => allowed === null || allowed.includes(tool);

/** The methods a turn may send. Tools only: resources, prompts, sampling and the rest are refused until they are needed. */
const REQUEST_METHODS: ReadonlySet<string> = new Set(["initialize", "ping", "tools/list", "tools/call"]);
const NOTIFICATION_METHODS: ReadonlySet<string> = new Set(["notifications/initialized", "notifications/cancelled"]);

export type JsonRpcId = string | number;

export type McpMessage =
  | { kind: "request"; id: JsonRpcId; method: "initialize" | "ping" | "tools/list" }
  | { kind: "request"; id: JsonRpcId; method: "tools/call"; tool: string }
  | { kind: "notification"; method: string }
  | { kind: "refused"; id: JsonRpcId | null; code: number; message: string };

export const JSON_RPC = { invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (value: unknown): JsonRpcId | null => (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? value : null);

/** Sorts one client message. A batch, a response and an unlisted method are refused; the gateway forwards nothing it has not named. */
export function classifyMcpMessage(message: unknown): McpMessage {
  if (!isRecord(message) || message.jsonrpc !== "2.0") return { kind: "refused", id: null, code: JSON_RPC.invalidRequest, message: "expected one JSON-RPC 2.0 message" };
  const id = idOf(message.id);
  const { method } = message;
  if (typeof method !== "string") return { kind: "refused", id, code: JSON_RPC.invalidRequest, message: "expected a request or a notification" };
  if (!("id" in message)) {
    return NOTIFICATION_METHODS.has(method) ? { kind: "notification", method } : { kind: "refused", id: null, code: JSON_RPC.methodNotFound, message: `the factory's MCP gateway does not forward ${method}` };
  }
  if (id === null) return { kind: "refused", id: null, code: JSON_RPC.invalidRequest, message: "expected a string or number id" };
  if (!REQUEST_METHODS.has(method)) return { kind: "refused", id, code: JSON_RPC.methodNotFound, message: `the factory's MCP gateway does not forward ${method}` };
  if (method !== "tools/call") return { kind: "request", id, method: method as "initialize" | "ping" | "tools/list" };
  const tool = isRecord(message.params) ? message.params.name : undefined;
  if (typeof tool !== "string" || !McpToolName.safeParse(tool).success) return { kind: "refused", id, code: JSON_RPC.invalidParams, message: "tools/call needs a tool name" };
  return { kind: "request", id, method, tool };
}

/** A `tools/list` response with the tools the owner did not allow taken out. Anything that is not such a response passes unchanged. */
export function filterToolsList(response: unknown, allowed: McpAllowedTools): unknown {
  if (allowed === null || !isRecord(response) || !isRecord(response.result) || !Array.isArray(response.result.tools)) return response;
  const tools = response.result.tools.filter((tool) => isRecord(tool) && typeof tool.name === "string" && allowed.includes(tool.name));
  return { ...response, result: { ...response.result, tools } };
}

/** The response to request `id` among the JSON-RPC messages an upstream sent, or null. */
export function responseTo(messages: readonly unknown[], id: JsonRpcId): Record<string, unknown> | null {
  for (const message of messages) {
    if (isRecord(message) && message.id === id && !("method" in message) && ("result" in message || "error" in message)) return message;
  }
  return null;
}

/** The JSON payloads of a `text/event-stream` body's `message` events. A payload that is not JSON is skipped. */
export function sseJsonMessages(body: string): unknown[] {
  const messages: unknown[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ?? "message";
    if (event !== "message") continue;
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      continue;
    }
  }
  return messages;
}

export const jsonRpcError = (id: JsonRpcId | null, code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } });

export interface McpServerDraftFields {
  name: string;
  url: string;
  headerName: string;
  headerValue: string;
  /** Tool names separated by commas, spaces or line breaks. Empty allows every tool. */
  tools: string;
}

export type McpServerDraftResult =
  | { kind: "ok"; draft: { name: McpServerName; url: string; header: McpAuthHeader | null; allowedTools: McpAllowedTools } }
  | { kind: "refused"; reason: string };

const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "invalid";

/** What the owner typed, checked into a server the gateway can forward to. A header needs both its name and its value. */
export function parseMcpServerDraft(fields: McpServerDraftFields, allowLoopbackHttp: boolean): McpServerDraftResult {
  const refused = (reason: string) => ({ kind: "refused", reason }) as const;
  const name = McpServerName.safeParse(fields.name.trim());
  if (!name.success) return refused(`Name: ${firstIssue(name.error)}.`);
  const url = fields.url.trim();
  const urlIssue = mcpUrlIssue(url, allowLoopbackHttp);
  if (urlIssue) return refused(`URL: ${urlIssue}.`);
  const headerName = fields.headerName.trim();
  const headerValue = fields.headerValue.trim();
  if ((headerName === "") !== (headerValue === "")) return refused("A credential needs both the header name and its value. Leave both empty for a server that takes none.");
  const header = headerName === "" ? null : McpAuthHeader.safeParse({ name: headerName, value: headerValue });
  if (header && !header.success) return refused(`Credential header: ${firstIssue(header.error)}.`);
  const names = [...new Set(fields.tools.split(/[\s,]+/).filter(Boolean))];
  const allowedTools = McpAllowedTools.safeParse(names.length ? names : null);
  if (!allowedTools.success) return refused(`Allowed tools: ${firstIssue(allowedTools.error)}.`);
  return { kind: "ok", draft: { name: name.data, url, header: header ? header.data : null, allowedTools: allowedTools.data } };
}
