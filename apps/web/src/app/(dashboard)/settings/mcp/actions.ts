"use server";

import { actorOf, MCP_LIMITS, McpServerName, parseMcpServerDraft } from "@factory/core";
import { deleteMcpServer, saveMcpServer, setMcpServerEnabled } from "@factory/db";
import { redirect } from "next/navigation";
import { requireCan } from "../../../../principal";
import { db, loopbackMcpAllowed, sealingKey } from "../../../../services";
import { MCP_PATH, type McpFormState } from "./result";

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** Adds a server, or replaces the one of that name whole: a saved credential is never read back, so an edit types it again. */
export async function saveServer(_previous: McpFormState, form: FormData): Promise<McpFormState> {
  const owner = await requireCan("change_settings");
  const parsed = parseMcpServerDraft(
    { name: field(form, "name"), url: field(form, "url"), headerName: field(form, "headerName"), headerValue: field(form, "headerValue"), tools: field(form, "tools") },
    loopbackMcpAllowed(),
  );
  if (parsed.kind === "refused") return { error: parsed.reason };
  const saved = await saveMcpServer(db().db, sealingKey(), parsed.draft, actorOf(owner.id));
  if (saved.kind === "too_many") return { error: `The factory keeps at most ${MCP_LIMITS.servers} MCP servers. Remove one first.` };
  redirect(`${MCP_PATH}?result=saved&server=${parsed.draft.name}`);
}

export async function setServerEnabled(form: FormData): Promise<void> {
  const owner = await requireCan("change_settings");
  const name = McpServerName.safeParse(form.get("server"));
  if (!name.success) redirect(MCP_PATH);
  const enabled = form.get("enabled") === "true";
  const changed = await setMcpServerEnabled(db().db, name.data, enabled, actorOf(owner.id));
  redirect(`${MCP_PATH}?result=${changed ? (enabled ? "turned_on" : "turned_off") : "not_found"}&server=${name.data}`);
}

export async function removeServer(form: FormData): Promise<void> {
  await requireCan("change_settings");
  const name = McpServerName.safeParse(form.get("server"));
  if (!name.success) redirect(MCP_PATH);
  const removed = await deleteMcpServer(db().db, name.data);
  redirect(`${MCP_PATH}?result=${removed ? "removed" : "not_found"}&server=${name.data}`);
}
