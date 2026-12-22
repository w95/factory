import { afterAll, beforeAll, expect, test } from "bun:test";
import { type DriverRoot, driverRoot } from "../bin/fixtures/root";
import { MCP_TOKEN_ENV, MCP_URL_ENV } from "../mcp-env";

const TOKEN = `smt1.dHVybg.${"A".repeat(43)}`;

interface Seen {
  path: string;
  authorization: string | null;
  session: string | null;
  version: string | null;
  body: Record<string, unknown>;
}

let root: DriverRoot;
let gateway: ReturnType<typeof Bun.serve>;
let seen: Seen[] = [];

beforeAll(async () => {
  root = await driverRoot();
  gateway = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      seen.push({ path: new URL(request.url).pathname, authorization: request.headers.get("authorization"), session: request.headers.get("mcp-session-id"), version: request.headers.get("mcp-protocol-version"), body });
      if (!("id" in body)) return new Response(null, { status: 202 });
      if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } }, { headers: { "mcp-session-id": "sess-7" } });
      if (body.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search" }] } });
      if (body.method === "tools/call") return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32002, message: "this token's turn is not running" } }, { status: 403 });
      return new Response("<html>bad gateway</html>", { status: 502 });
    },
  });
});
afterAll(() => {
  void gateway?.stop(true);
  root?.dispose();
});

async function bridge(frames: object[], env: Record<string, string>): Promise<Record<string, unknown>[]> {
  const child = Bun.spawn(["node", root.bundle.mcpBridge], { env: { PATH: process.env.PATH ?? "", ...env }, stdin: "pipe", stdout: "pipe" });
  const replies: Record<string, unknown>[] = [];
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  for (const frame of frames) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
    await child.stdin.flush();
    if (!("id" in frame)) continue;
    while (replies.length < frames.slice(0, frames.indexOf(frame) + 1).filter((f) => "id" in f).length) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      replies.push(...lines.filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>));
    }
  }
  child.kill();
  return replies;
}

test("each message goes to the gateway with the turn's token, and the session and protocol version it learned", async () => {
  seen = [];
  const url = `http://127.0.0.1:${gateway.port}/api/mcp/linear`;
  const [init, list, call, other] = await bridge(
    [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list" },
      { id: "c", method: "tools/call", params: { name: "search", arguments: {} } },
      { id: 4, method: "ping" },
    ],
    { [MCP_URL_ENV]: url, [MCP_TOKEN_ENV]: TOKEN },
  );
  expect(init).toEqual({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
  expect(list).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "search" }] } });
  expect(call, "a gateway refusal with no id is answered under the request's id").toEqual({ jsonrpc: "2.0", id: "c", error: { code: -32002, message: "this token's turn is not running" } });
  expect(other, "an answer that is not JSON-RPC becomes an error, never the body").toEqual({ jsonrpc: "2.0", id: 4, error: { code: -32004, message: "The factory's MCP gateway answered 502." } });
  expect(seen.map((s) => s.body.method)).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call", "ping"]);
  expect(new Set(seen.map((s) => s.path))).toEqual(new Set(["/api/mcp/linear"]));
  expect(new Set(seen.map((s) => s.authorization))).toEqual(new Set([`Bearer ${TOKEN}`]));
  expect(seen.map((s) => s.session)).toEqual([null, "sess-7", "sess-7", "sess-7", "sess-7"]);
  expect(seen.map((s) => s.version)).toEqual([null, "2025-06-18", "2025-06-18", "2025-06-18", "2025-06-18"]);
});

test("without a gateway to reach, a request is answered with an error and nothing hangs", async () => {
  expect(await bridge([{ id: 1, method: "tools/list" }], {})).toEqual([{ jsonrpc: "2.0", id: 1, error: { code: -32004, message: "The factory's MCP gateway is not configured for this turn." } }]);
  expect(await bridge([{ id: 1, method: "tools/list" }], { [MCP_URL_ENV]: "http://127.0.0.1:1/api/mcp/x", [MCP_TOKEN_ENV]: TOKEN })).toEqual([
    { jsonrpc: "2.0", id: 1, error: { code: -32004, message: "The factory's MCP gateway could not be reached." } },
  ]);
});
