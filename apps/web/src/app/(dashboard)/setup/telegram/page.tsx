import { SLACK_SYNC } from "@factory/core";
import { type TelegramConnectionInfo, telegramConnectionInfo, telegramDeliveryHealth } from "@factory/db";
import type { ReactNode } from "react";
import { ConnectionCard, ConnectionHeader, type ConnectionTone } from "@/components/kit/connection";
import { LiveRefresh } from "@/components/kit/live-refresh";
import { LocalTime } from "@/components/local-time";
import { TelegramForm } from "@/components/setup/telegram-form";
import { Page } from "@/components/shell/page";
import { Badge } from "@/components/ui/badge";
import { pageTitle } from "@/lib/page-title";
import { requireCan } from "../../../../principal";
import { db } from "../../../../services";

export const metadata = pageTitle("Telegram", "Setup");

export const dynamic = "force-dynamic";

const STATE: Record<TelegramConnectionInfo["state"] | "none", { label: string; variant: "success" | "outline" | "error"; tone: ConnectionTone }> = {
  none: { label: "Not connected", variant: "outline", tone: "off" },
  connecting: { label: "Checking", variant: "outline", tone: "partial" },
  connected: { label: "Connected", variant: "success", tone: "on" },
  failed: { label: "Failed", variant: "error", tone: "failed" },
};

const link = "underline underline-offset-4 hover:text-foreground";

export default async function TelegramSetup() {
  await requireCan("change_settings");
  const database = db().db;
  const connection = await telegramConnectionInfo(database);
  const health = connection?.state === "connected" ? await telegramDeliveryHealth(database) : null;
  const state = STATE[connection?.state ?? "none"];
  const status = connection === null ? "Not connected." : connection.state === "connecting" ? "Checking the token with Telegram." : connection.state === "failed" ? (connection.detail ?? "Telegram refused the credentials.") : `Notifications go to chat ${connection.chatId}`;
  const notes = [
    health && health.stuck > 0 ? (
      <p key="stuck" data-telegram-stuck className="text-destructive-foreground text-sm">
        {health.stuck === 1 ? "1 notification" : `${health.stuck} notifications`} stopped after {SLACK_SYNC.maxFailures} failed tries. Save and check again to retry.
      </p>
    ) : null,
    health?.lastError ? (
      <p key="error" data-telegram-last-error className="text-muted-foreground text-sm">
        Last delivery error, <LocalTime iso={health.lastError.at.toISOString()} />: {health.lastError.error}
      </p>
    ) : null,
  ].filter(Boolean);
  return (
    <Page
      parent={{ href: "/setup", label: "Setup" }}
      width="2xl"
      crumb="Telegram"
      actions={
        <Badge variant={state.variant} data-telegram-badge={connection?.state ?? "none"}>
          {state.label}
        </Badge>
      }
    >
      <h1 className="sr-only">Telegram</h1>
      <LiveRefresh active={connection?.state === "connecting"} />
      <p className="text-pretty text-muted-foreground text-sm">
        Get questions, reviews and failures as Telegram messages. A message is edited when its item changes and marked resolved when it leaves the Inbox. To act, open the job from its message.
      </p>
      {connection ? (
        <ConnectionCard data-telegram-state={connection.state} header={<ConnectionHeader heading="h2" label="Telegram" mark="Telegram" tone={state.tone} status={status} />}>
          {notes.length > 0 ? notes : null}
        </ConnectionCard>
      ) : null}
      <Step
        n={1}
        title="Create the bot"
        description={
          <>
            Message{" "}
            <a className={link} href="https://t.me/BotFather">
              @BotFather
            </a>
            , send <code className="font-mono">/newbot</code> and copy the token it gives you.
          </>
        }
      />
      <Step n={2} title="Pick the chat" description="Add the bot to a group or channel, or send your bot a message. Then find the chat's numeric ID, for example by opening getUpdates for your bot and reading chat.id." />
      <Step n={3} title="Paste the token and chat ID" description="The token is encrypted at rest. Saving checks it within a minute." flush>
        <TelegramForm connected={connection !== null} chatId={connection?.chatId ?? ""} />
      </Step>
    </Page>
  );
}

function Step({ n, title, description, flush = false, children }: { n: number; title: string; description?: ReactNode; flush?: boolean; children?: ReactNode }) {
  const explanation = description ? <p className="text-pretty text-muted-foreground text-sm">{description}</p> : null;
  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-xs/5">
      <header className="flex items-center gap-3 p-4">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] text-muted-foreground tabular-nums">{n}</span>
        <h2 className="min-w-0 font-medium text-sm">{title}</h2>
      </header>
      {flush ? (
        <div className="border-t">
          {explanation ? <div className="px-4 pt-4">{explanation}</div> : null}
          {children}
        </div>
      ) : explanation ? (
        <div className="border-t p-4">{explanation}</div>
      ) : null}
    </section>
  );
}
