import { McpServerName } from "@factory/core";

export const MCP_PATH = "/settings/mcp";

export type McpFormState = { error: string | null };

const RESULTS: Record<string, (name: string) => string> = {
  saved: (name) => `${name} saved. Turns that start from now on can call it.`,
  removed: (name) => `${name} removed. Its credential is deleted.`,
  turned_on: (name) => `${name} is on. Turns that start from now on can call it.`,
  turned_off: (name) => `${name} is off. A running turn loses it at once.`,
  not_found: (name) => `There is no server named ${name}, so nothing changed.`,
};

export function noticeOf(result: unknown, server: unknown): string | null {
  const notice = typeof result === "string" ? RESULTS[result] : undefined;
  const name = McpServerName.safeParse(server);
  return notice && name.success ? notice(name.data) : null;
}
