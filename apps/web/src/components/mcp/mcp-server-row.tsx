import type { McpServerInfo } from "@factory/db";
import { ConnectionHeader } from "@/components/kit/connection";
import { Button } from "@/components/ui/button";
import { setServerEnabled } from "../../app/(dashboard)/settings/mcp/actions";
import { RemoveServerButton } from "./remove-server-button";

const toolsOf = (allowed: McpServerInfo["allowedTools"]) => (allowed === null ? "every tool" : allowed.length === 1 ? "1 tool" : `${allowed.length} tools`);

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function McpServerRow({ server }: { server: McpServerInfo }) {
  return (
    <li data-mcp-server={server.name} data-state={server.enabled ? "on" : "off"}>
      <ConnectionHeader
        label={<span className="font-mono">{server.name}</span>}
        mark={server.name}
        tone={server.enabled ? "on" : "off"}
        status={
          <>
            <span className="text-foreground">{server.enabled ? "On" : "Off"}</span> · {hostOf(server.url)} · {toolsOf(server.allowedTools)} ·{" "}
            {server.headerName ? `credential in ${server.headerName}` : "no credential"}
          </>
        }
      >
        <form action={setServerEnabled}>
          <input type="hidden" name="server" value={server.name} />
          <input type="hidden" name="enabled" value={String(!server.enabled)} />
          <Button type="submit" variant="outline" size="sm" aria-label={`Turn ${server.name} ${server.enabled ? "off" : "on"}`}>
            {server.enabled ? "Turn off" : "Turn on"}
          </Button>
        </form>
        <RemoveServerButton server={server.name} />
      </ConnectionHeader>
      {server.allowedTools ? (
        <p className="border-t px-4 py-2.5 font-mono text-muted-foreground text-xs" aria-label={`Tools allowed on ${server.name}`}>
          {server.allowedTools.join(" · ")}
        </p>
      ) : null}
    </li>
  );
}
