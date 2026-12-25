import { MCP_LIMITS } from "@factory/core";
import { listMcpServers } from "@factory/db";
import { SettingsHeader, SettingsSection } from "@/components/kit/settings";
import { McpServerForm } from "@/components/mcp/mcp-server-form";
import { McpServerRow } from "@/components/mcp/mcp-server-row";
import { settingsSection } from "@/components/settings/sections";
import { pageTitle } from "@/lib/page-title";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";
import { noticeOf } from "./result";

export const metadata = pageTitle("MCP servers", "Settings");

export const dynamic = "force-dynamic";

export default async function McpPage({ searchParams }: { searchParams: Promise<{ result?: string | string[]; server?: string | string[] }> }) {
  await requireCan("change_settings");
  const { result, server } = await searchParams;
  const notice = noticeOf(result, server);
  const servers = await listMcpServers(db().db);
  const { label, description } = settingsSection("/settings/mcp");
  return (
    <>
      <SettingsHeader title={label} description={description} />
      {notice ? (
        <p role="status" className="rounded-xl border bg-card px-4 py-3 text-sm">
          {notice}
        </p>
      ) : null}
      <SettingsSection title="Servers" description="Every job gets the servers that are on when its turn starts, unless the New job form leaves one out. Only tool calls are forwarded.">
        {servers.length ? (
          <ul aria-label="MCP servers" className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5">
            {servers.map((row) => (
              <McpServerRow key={row.name} server={row} />
            ))}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed px-4 py-6 text-center text-muted-foreground text-sm">No MCP server yet. Add one below.</p>
        )}
      </SettingsSection>
      <SettingsSection
        title="Add a server"
        description={`A remote server that speaks MCP over HTTPS. Saving a name that exists replaces that server. At most ${MCP_LIMITS.servers} servers.`}
      >
        <McpServerForm full={servers.length >= MCP_LIMITS.servers} />
      </SettingsSection>
    </>
  );
}
