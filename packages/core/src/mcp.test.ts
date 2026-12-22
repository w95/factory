import { expect, test } from "bun:test";
import { classifyMcpMessage, filterToolsList, JSON_RPC, McpAuthHeader, McpServerName, mcpUrlIssue, parseMcpServerDraft, responseTo, sseJsonMessages, toolAllowed } from "./mcp";

test("a server name is a short lowercase slug, and never the report server's name", () => {
  expect(McpServerName.safeParse("linear").success).toBe(true);
  expect(McpServerName.safeParse("docs-2").success).toBe(true);
  for (const bad of ["", "Linear", "2fast", "a b", "factory", "a".repeat(32), "a/b"]) expect(McpServerName.safeParse(bad).success).toBe(false);
});

test("only https passes, and plain http only to loopback when the caller allows it", () => {
  expect(mcpUrlIssue("https://mcp.example.com/mcp", false)).toBeNull();
  expect(mcpUrlIssue("http://mcp.example.com/mcp", true)).toBe("expected an https URL");
  expect(mcpUrlIssue("http://127.0.0.1:9000/mcp", false)).toBe("expected an https URL");
  expect(mcpUrlIssue("http://127.0.0.1:9000/mcp", true)).toBeNull();
  expect(mcpUrlIssue("https://user:pw@mcp.example.com/", false)).toBe("put the credential in the header, not in the URL");
  expect(mcpUrlIssue("mcp.example.com", false)).toBe("expected an absolute URL");
  expect(mcpUrlIssue("file:///etc/passwd", true)).toBe("expected an https URL");
});

test("the credential header cannot replace a header the gateway sets", () => {
  expect(McpAuthHeader.safeParse({ name: "Authorization", value: "Bearer abc" }).success).toBe(true);
  expect(McpAuthHeader.safeParse({ name: "X-Api-Key", value: "abc" }).success).toBe(true);
  for (const name of ["Host", "content-length", "Mcp-Session-Id", "bad name"]) expect(McpAuthHeader.safeParse({ name, value: "x" }).success).toBe(false);
  expect(McpAuthHeader.safeParse({ name: "Authorization", value: "a\r\nX-Injected: 1" }).success).toBe(false);
});

test("the four tool methods and two notifications pass, and nothing else", () => {
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).toEqual({ kind: "request", id: 1, method: "initialize" });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: "a", method: "tools/list" })).toEqual({ kind: "request", id: "a", method: "tools/list" });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search", arguments: {} } })).toEqual({ kind: "request", id: 2, method: "tools/call", tool: "search" });
  expect(classifyMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({ kind: "notification", method: "notifications/initialized" });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: 3, method: "resources/read", params: {} })).toMatchObject({ kind: "refused", id: 3, code: JSON_RPC.methodNotFound });
  expect(classifyMcpMessage({ jsonrpc: "2.0", method: "notifications/roots/list_changed" })).toMatchObject({ kind: "refused", id: null, code: JSON_RPC.methodNotFound });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {} })).toMatchObject({ kind: "refused", id: 4, code: JSON_RPC.invalidParams });
  expect(classifyMcpMessage([{ jsonrpc: "2.0", id: 1, method: "ping" }])).toMatchObject({ kind: "refused", code: JSON_RPC.invalidRequest });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: 1, result: {} })).toMatchObject({ kind: "refused", code: JSON_RPC.invalidRequest });
  expect(classifyMcpMessage({ jsonrpc: "2.0", id: null, method: "ping" })).toMatchObject({ kind: "refused", code: JSON_RPC.invalidRequest });
});

test("a tools/list response keeps only the allowed tools", () => {
  const response = { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "search" }, { name: "delete_all" }, "junk"], nextCursor: "c" } };
  expect(filterToolsList(response, ["search"])).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "search" }], nextCursor: "c" } });
  expect(filterToolsList(response, null)).toBe(response);
  const failure = { jsonrpc: "2.0", id: 1, error: { code: -1, message: "no" } };
  expect(filterToolsList(failure, ["search"])).toBe(failure);
  expect(toolAllowed(null, "anything")).toBe(true);
  expect(toolAllowed(["search"], "delete_all")).toBe(false);
});

test("the response is found among the messages of an event stream", () => {
  const body = ['event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}', 'data: {"jsonrpc":"2.0","id":7,\ndata: "result":{"ok":true}}', "event: ping\ndata: {}", "data: not json", ""].join("\n\n");
  const messages = sseJsonMessages(body);
  expect(messages).toHaveLength(2);
  expect(responseTo(messages, 7)).toEqual({ jsonrpc: "2.0", id: 7, result: { ok: true } });
  expect(responseTo(messages, 8)).toBeNull();
  expect(responseTo([{ jsonrpc: "2.0", id: 7, method: "sampling/createMessage" }], 7)).toBeNull();
});

test("the owner's form becomes a draft, and a half-filled credential is refused", () => {
  const fields = { name: " linear ", url: " https://mcp.linear.app/mcp ", headerName: "Authorization", headerValue: " Bearer abc ", tools: "search_issues, get_issue\nsearch_issues" };
  expect(parseMcpServerDraft(fields, false)).toEqual({
    kind: "ok",
    draft: { name: McpServerName.parse("linear"), url: "https://mcp.linear.app/mcp", header: { name: "Authorization", value: "Bearer abc" }, allowedTools: ["search_issues", "get_issue"] },
  });
  expect(parseMcpServerDraft({ ...fields, headerName: "", headerValue: "", tools: " " }, false)).toMatchObject({ kind: "ok", draft: { header: null, allowedTools: null } });
  expect(parseMcpServerDraft({ ...fields, headerValue: "" }, false)).toMatchObject({ kind: "refused" });
  expect(parseMcpServerDraft({ ...fields, name: "factory" }, false)).toEqual({ kind: "refused", reason: "Name: this name is taken by the factory's own server." });
  expect(parseMcpServerDraft({ ...fields, url: "http://mcp.linear.app" }, false)).toEqual({ kind: "refused", reason: "URL: expected an https URL." });
  expect(parseMcpServerDraft({ ...fields, tools: "bad tool!" }, false)).toMatchObject({ kind: "refused" });
});
