"use client";

import { useId } from "react";
import { FormError } from "@/components/form-error";
import { fieldError, useFormAction } from "@/components/kit/use-form-action";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { saveServer } from "../../app/(dashboard)/settings/mcp/actions";

function Field({ label, help, children, id }: { label: string; help: string; children: React.ReactNode; id: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      <p id={`${id}-help`} className="text-pretty text-muted-foreground text-xs">
        {help}
      </p>
    </div>
  );
}

/** `full`: the factory holds its limit of servers, so only a save over an existing name goes through. */
export function McpServerForm({ full }: { full: boolean }) {
  const { state, pending, form } = useFormAction(saveServer, { error: null }, fieldError);
  const id = useId();
  const errorId = useId();
  const ids = { name: `${id}-name`, url: `${id}-url`, headerName: `${id}-header-name`, headerValue: `${id}-header-value`, tools: `${id}-tools` };
  const described = (field: string) => `${field}-help`;
  return (
    <form {...form} data-mcp-form aria-describedby={state.error ? errorId : undefined} className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-xs/5">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field id={ids.name} label="Name" help="Lowercase letters, digits and dashes. The agent sees the tools under this name.">
          <Input id={ids.name} name="name" required autoComplete="off" spellCheck={false} placeholder="linear" aria-describedby={described(ids.name)} className="font-mono" />
        </Field>
        <Field id={ids.url} label="URL" help="The server's streamable HTTP endpoint. HTTPS only.">
          <Input id={ids.url} name="url" type="url" required autoComplete="off" spellCheck={false} placeholder="https://mcp.example.com/mcp" aria-describedby={described(ids.url)} className="font-mono" />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field id={ids.headerName} label="Credential header" help="Leave both empty for a server that takes no credential.">
          <Input id={ids.headerName} name="headerName" autoComplete="off" spellCheck={false} placeholder="Authorization" aria-describedby={described(ids.headerName)} className="font-mono" />
        </Field>
        <Field id={ids.headerValue} label="Header value" help="Sealed, never shown again. Sent only to the URL above.">
          <Input id={ids.headerValue} name="headerValue" type="password" autoComplete="off" spellCheck={false} placeholder="Bearer …" aria-describedby={described(ids.headerValue)} className="font-mono" />
        </Field>
      </div>
      <Field id={ids.tools} label="Allowed tools" help="Tool names separated by commas or line breaks. Empty allows every tool the server lists, including ones that write.">
        <Textarea id={ids.tools} name="tools" rows={2} spellCheck={false} placeholder="search_issues, get_issue" aria-describedby={described(ids.tools)} className="font-mono" />
      </Field>
      <div className="flex items-center justify-between gap-3">
        {state.error ? (
          <FormError id={errorId} className="text-xs">
            {state.error}
          </FormError>
        ) : (
          <p className="text-muted-foreground text-xs">{full ? "The factory holds its limit of servers. Saving an existing name still replaces it." : "Turns already running keep the servers they started with."}</p>
        )}
        <Button type="submit" disabled={pending} className="shrink-0">
          {pending ? <Spinner /> : null}
          Save server
        </Button>
      </div>
    </form>
  );
}
