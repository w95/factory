import { type SetupStep, type SetupStepId, setupRemaining } from "@factory/core";
import { telegramConnectionInfo } from "@factory/db";
import { ChevronRightIcon, ListChecksIcon } from "lucide-react";
import Link from "next/link";
import { ConnectionHeader, type ConnectionTone } from "@/components/kit/connection";
import { SettingsHeader, SettingsSection } from "@/components/kit/settings";
import { settingsSection } from "@/components/settings/sections";
import { Button } from "@/components/ui/button";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";
import { setupSteps } from "../../../../setup-steps";
import { pageTitle } from "@/lib/page-title";

export const metadata = pageTitle("Integrations", "Settings");

export const dynamic = "force-dynamic";

const INTEGRATIONS: readonly { id: string; label: string; summary: string; href: string; steps: readonly SetupStepId[] }[] = [
  { id: "github-app", label: "GitHub App", summary: "Reads repositories, pushes branches and opens PRs.", href: "/setup/github-app", steps: ["github_app", "install_app"] },
  { id: "linear", label: "Linear", summary: "The factory label on an unstarted issue files a job.", href: "/setup/linear", steps: ["linear"] },
  { id: "slack", label: "Slack", summary: "File jobs and answer questions from Slack.", href: "/setup/slack", steps: ["slack"] },
];

type Status = "connected" | "partial" | "checking" | "failed" | "none";

/** `action` names what the row's button does: a saved connection is fixed or finished, not set up from scratch. */
const TONE: Record<Status, { tone: ConnectionTone; label: string; action: string }> = {
  connected: { tone: "on", label: "Connected", action: "Manage" },
  partial: { tone: "partial", label: "Incomplete", action: "Finish" },
  checking: { tone: "partial", label: "Checking", action: "Open" },
  failed: { tone: "failed", label: "Failed", action: "Fix" },
  none: { tone: "off", label: "Not connected", action: "Set up" },
};

/** Reads the same setup steps as /setup, so the two pages never disagree about a connection. */
function progressOf(steps: readonly SetupStep[], ids: readonly SetupStepId[]): { status: Status; open: SetupStep | null } {
  const owned = steps.filter((step) => ids.includes(step.id));
  const open = owned.find((step) => step.state === "todo") ?? null;
  if (open === null) return { status: "connected", open };
  return { status: open.phase ?? (owned.some((step) => step.state === "done") ? "partial" : "none"), open };
}

export default async function IntegrationsPage() {
  await requireCan("change_settings");
  const steps = await setupSteps();
  const remaining = setupRemaining(steps);
  const telegram = await telegramConnectionInfo(db().db);
  const telegramStatus: Status = telegram === null ? "none" : telegram.state === "connecting" ? "checking" : telegram.state;
  const { label, description } = settingsSection("/settings/integrations");
  return (
    <>
      <SettingsHeader title={label} description={description} />
      <SettingsSection title="Connections" description="Each one opens its own setup page.">
        <ul aria-label="Integrations" className="divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5">
          {INTEGRATIONS.map((integration) => {
            const { status, open } = progressOf(steps, integration.steps);
            return (
              <li key={integration.id} data-integration={integration.id} data-state={status}>
                <ConnectionHeader
                  label={integration.label}
                  tone={TONE[status].tone}
                  status={
                    <>
                      <span className="text-foreground">{TONE[status].label}</span> · {open?.phase ? open.detail : integration.summary}
                    </>
                  }
                >
                  <Button variant="outline" size="sm" render={<Link href={integration.href} aria-label={`Open ${integration.label} setup`} />}>
                    {TONE[status].action}
                  </Button>
                </ConnectionHeader>
              </li>
            );
          })}
          <li data-integration="telegram" data-state={telegramStatus}>
            <ConnectionHeader
              label="Telegram"
              tone={TONE[telegramStatus].tone}
              status={
                <>
                  <span className="text-foreground">{TONE[telegramStatus].label}</span> · {telegram?.state === "failed" && telegram.detail ? telegram.detail : "Questions, reviews and failures as Telegram messages."}
                </>
              }
            >
              <Button variant="outline" size="sm" render={<Link href="/setup/telegram" aria-label="Open Telegram setup" />}>
                {TONE[telegramStatus].action}
              </Button>
            </ConnectionHeader>
          </li>
        </ul>
      </SettingsSection>
      <SettingsSection title="Setup checklist">
        <Link
          href="/setup"
          className="press flex items-center gap-3 rounded-xl border bg-card px-4 py-3.5 outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ListChecksIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium text-sm">Open the setup checklist</span>
            <span className="text-muted-foreground text-xs tabular-nums">{remaining === 0 ? "Every required step is done." : `${remaining} required ${remaining === 1 ? "step is" : "steps are"} left.`}</span>
          </span>
          <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </Link>
      </SettingsSection>
    </>
  );
}
