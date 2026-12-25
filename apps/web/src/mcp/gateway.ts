import { classifyMcpMessage, filterToolsList, JSON_RPC, type JsonRpcId, jsonRpcError, MCP_LIMITS, McpServerName, mcpUrlIssue, responseTo, sseJsonMessages, toolAllowed } from "@factory/core";
import { admitMcpCall, type Db, type McpCallEnd, type McpRefusal, type McpUpstream, openMcpUpstream, type SealingKeys, settleMcpCall, turnOfMcpToken } from "@factory/db";
import { readCapped } from "../llm/proxy";

export const MCP_MOUNT = "/api/mcp";

export interface McpGatewayLimits {
  bodyBytes: number;
  responseBytes: number;
  callsPerTurn: number;
  openCallsPerTurn: number;
  callTimeoutMs: number;
  bodyTimeoutMs: number;
  bodyIdleTimeoutMs: number;
}

export const MCP_GATEWAY_LIMITS: McpGatewayLimits = {
  bodyBytes: MCP_LIMITS.bodyBytes,
  responseBytes: MCP_LIMITS.responseBytes,
  callsPerTurn: MCP_LIMITS.callsPerTurn,
  openCallsPerTurn: MCP_LIMITS.openCallsPerTurn,
  callTimeoutMs: MCP_LIMITS.callTimeoutMs,
  bodyTimeoutMs: 30_000,
  bodyIdleTimeoutMs: 15_000,
};

export interface McpGatewayDeps {
  db: Db;
  key: SealingKeys;
  fetch: typeof fetch;
  limits: McpGatewayLimits;
  /** Plain http to a loopback upstream, for a local run against a fake. Never on Render. */
  allowLoopbackHttp: boolean;
  clock: () => Date;
  newId: () => string;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

/** JSON-RPC codes of the gateway's own refusals, in the range the spec leaves to implementations. */
const GATEWAY = { noServer: -32001, turnRefused: -32002, limit: -32003, upstream: -32004 } as const;

const answer = (status: number, id: JsonRpcId | null, code: number, message: string, headers?: HeadersInit) => Response.json(jsonRpcError(id, code, message), { status, ...(headers && { headers }) });

/** Measured for the model proxy with the pinned CLI: a 401 is retried for minutes, a 403 stops at once. */
const TURN_REFUSALS: { readonly [R in McpRefusal]: { status: number; code: number; message: string } } = {
  unknown_turn: { status: 403, code: GATEWAY.turnRefused, message: "this token's turn is unknown" },
  not_running: { status: 403, code: GATEWAY.turnRefused, message: "this token's turn is not running" },
  expired: { status: 403, code: GATEWAY.turnRefused, message: "this token's turn is past its deadline" },
  not_picked: { status: 403, code: GATEWAY.turnRefused, message: "this server was not picked for the job" },
  too_many_calls: { status: 429, code: GATEWAY.limit, message: `a turn may send ${MCP_LIMITS.callsPerTurn} MCP messages` },
  too_many_open_calls: { status: 429, code: GATEWAY.limit, message: `a turn may hold ${MCP_LIMITS.openCallsPerTurn} MCP calls open at once` },
};

const SESSION_ID = /^[\x21-\x7e]{1,256}$/;
const PROTOCOL_VERSION = /^\d{4}-\d{2}-\d{2}$/;

const bearerOf = (headers: Headers) => /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? "";

/**
 * The sandbox's only way to an owner's MCP server. One JSON-RPC message in, one JSON answer out: the turn token admits
 * the call, the method and tool are checked against what the owner allowed, and the stored credential is added here,
 * so it never enters a sandbox.
 */
export async function handleMcp(request: Request, deps: McpGatewayDeps): Promise<Response> {
  const path = new URL(request.url).pathname;
  const name = McpServerName.safeParse(path.startsWith(`${MCP_MOUNT}/`) ? path.slice(MCP_MOUNT.length + 1) : "");
  if (!name.success) return answer(404, null, GATEWAY.noServer, "the factory's MCP gateway serves /api/mcp/<server>");
  if (request.method !== "POST") return answer(405, null, JSON_RPC.invalidRequest, "the factory's MCP gateway takes POST only", { allow: "POST" });

  const turn = turnOfMcpToken(deps.key, bearerOf(request.headers));
  if (!turn) return answer(401, null, GATEWAY.turnRefused, "a turn's MCP token is required");

  const received = await readCapped(request.body, deps.limits.bodyBytes, {
    declared: request.headers.get("content-length"),
    within: { totalMs: deps.limits.bodyTimeoutMs, idleMs: deps.limits.bodyIdleTimeoutMs },
  });
  if (received.kind === "timed_out") return answer(408, null, JSON_RPC.invalidRequest, "the request body did not arrive in time");
  if (received.kind === "over") return answer(413, null, JSON_RPC.invalidRequest, `a message is capped at ${deps.limits.bodyBytes} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(received.bytes));
  } catch {
    return answer(400, null, -32700, "the body is not UTF-8 JSON");
  }

  const message = classifyMcpMessage(parsed);
  if (message.kind === "refused") return answer(message.id === null ? 400 : 200, message.id, message.code, message.message);
  const id = message.kind === "request" ? message.id : null;

  const upstream = await openMcpUpstream(deps.db, deps.key, name.data);
  if (!upstream) return answer(404, id, GATEWAY.noServer, `no MCP server named ${name.data} is turned on`);
  const tool = message.kind === "request" && message.method === "tools/call" ? message.tool : null;
  if (tool !== null && !toolAllowed(upstream.allowedTools, tool)) {
    deps.log("tool refused", { turn, server: name.data, tool });
    return answer(200, id, JSON_RPC.invalidParams, `the tool ${tool} is not allowed on ${name.data}`);
  }
  const urlIssue = mcpUrlIssue(upstream.url, deps.allowLoopbackHttp);
  if (urlIssue) return answer(502, id, GATEWAY.upstream, `the MCP server ${name.data} has a URL the gateway will not call: ${urlIssue}`);

  const call = deps.newId();
  const admission = await admitMcpCall(
    deps.db,
    { id: call, turn, server: name.data, method: message.method, tool, now: deps.clock() },
    { callsPerTurn: deps.limits.callsPerTurn, openCallsPerTurn: deps.limits.openCallsPerTurn, openCallStaleMs: deps.limits.callTimeoutMs * 2 },
  );
  if (admission.kind === "refused") {
    const refusal = TURN_REFUSALS[admission.reason];
    deps.log("call refused", { turn, server: name.data, reason: admission.reason });
    return answer(refusal.status, id, refusal.code, refusal.message);
  }

  const outcome = await forward(request, deps, upstream, parsed, id);
  await settleMcpCall(deps.db, call, { end: outcome.end, upstreamStatus: outcome.upstreamStatus, now: deps.clock() });
  deps.log("call", { turn, server: name.data, method: message.method, ...(tool !== null && { tool }), end: outcome.end, upstream_status: outcome.upstreamStatus });
  if (outcome.end !== "answered" || upstream.allowedTools === null || message.method !== "tools/list") return outcome.response;
  return Response.json(filterToolsList(await outcome.response.json(), upstream.allowedTools), { headers: sessionHeader(outcome.response.headers) });
}

interface Outcome {
  end: McpCallEnd;
  upstreamStatus: number | null;
  response: Response;
}

const sessionHeader = (headers: Headers): HeadersInit => {
  const session = headers.get("mcp-session-id");
  return session !== null && SESSION_ID.test(session) ? { "mcp-session-id": session } : {};
};

/** Only the parsed message, serialized again, goes upstream, with the headers named here and no others. A redirect is never followed, so the credential reaches only the URL the owner saved. */
async function forward(request: Request, deps: McpGatewayDeps, upstream: McpUpstream, message: unknown, id: JsonRpcId | null): Promise<Outcome> {
  const headers = new Headers({ "content-type": "application/json", accept: "application/json, text/event-stream" });
  const session = request.headers.get("mcp-session-id");
  if (session !== null && SESSION_ID.test(session)) headers.set("mcp-session-id", session);
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && PROTOCOL_VERSION.test(version)) headers.set("mcp-protocol-version", version);
  if (upstream.header) headers.set(upstream.header.name, upstream.header.value);

  const failed = (end: McpCallEnd, status: number, upstreamStatus: number | null, text: string): Outcome => ({ end, upstreamStatus, response: answer(status, id, GATEWAY.upstream, text) });
  const signal = AbortSignal.timeout(deps.limits.callTimeoutMs);
  let response: Response;
  try {
    response = await deps.fetch(upstream.url, { method: "POST", headers, body: JSON.stringify(message), redirect: "manual", signal });
  } catch (error) {
    return signal.aborted ? failed("timeout", 504, null, "the MCP server did not answer in time") : failed("unreachable", 502, null, `the MCP server could not be reached: ${error instanceof Error ? error.name : "error"}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return failed("upstream_error", 502, response.status, `the MCP server answered ${response.status}`);
  }
  if (id === null) {
    await response.body?.cancel().catch(() => {});
    return { end: "accepted", upstreamStatus: response.status, response: new Response(null, { status: 202 }) };
  }

  const read = await readAnswer(response, id, deps.limits.responseBytes, signal);
  if (read === "timeout") return failed("timeout", 504, response.status, "the MCP server did not answer in time");
  if (read === "too_large") return failed("too_large", 502, response.status, `the MCP server's answer is over ${deps.limits.responseBytes} bytes`);
  if (read === null) return failed("upstream_error", 502, response.status, "the MCP server sent no answer to this request");
  return { end: "answered", upstreamStatus: response.status, response: Response.json(read, { headers: sessionHeader(response.headers) }) };
}

/**
 * The upstream's answer to request `id`, from a JSON body or from an event stream. A stream is read only until the
 * answer arrives, since a server may keep it open; its other messages (progress, logs) are dropped.
 */
async function readAnswer(response: Response, id: JsonRpcId, maxBytes: number, signal: AbortSignal): Promise<Record<string, unknown> | "timeout" | "too_large" | null> {
  const stream = (response.headers.get("content-type") ?? "").toLowerCase().startsWith("text/event-stream");
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  const found = (): Record<string, unknown> | null => {
    if (stream) return responseTo(sseJsonMessages(text.slice(0, Math.max(text.lastIndexOf("\n\n"), text.lastIndexOf("\r\n\r\n")) + 1)), id);
    return null;
  };
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) return "too_large";
      text += decoder.decode(next.value, { stream: true });
      const early = found();
      if (early) return early;
    }
  } catch {
    return signal.aborted ? "timeout" : null;
  } finally {
    await reader.cancel().catch(() => {});
  }
  text += decoder.decode();
  if (stream) return responseTo(sseJsonMessages(text), id);
  try {
    const body: unknown = JSON.parse(text);
    return responseTo(Array.isArray(body) ? body : [body], id);
  } catch {
    return null;
  }
}
