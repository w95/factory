"use server";

import { saveTelegramConnection } from "@factory/db";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCan } from "../../../../principal";
import { db, sealingKey } from "../../../../services";

export type TelegramField = "botToken" | "chatId";
export type TelegramFormState = { kind: "idle" } | { kind: "saved" } | { kind: "error"; message: string; field?: TelegramField };

const Credentials = z.object({
  botToken: z.string().trim().regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, "The bot token is what @BotFather gave you, like 123456789:AAE…, with a colon in the middle."),
  chatId: z.string().trim().regex(/^(-?\d{4,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/, "The chat ID is a number, like -1001234567890 for a group, or @name for a public channel."),
});

export async function saveTelegram(_previous: TelegramFormState, form: FormData): Promise<TelegramFormState> {
  const me = await requireCan("change_settings");
  const parsed = Credentials.safeParse({ botToken: String(form.get("botToken") ?? ""), chatId: String(form.get("chatId") ?? "") });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { kind: "error", message: issue?.message ?? "Those values are not valid.", field: issue?.path[0] as TelegramField | undefined };
  }
  await saveTelegramConnection(db().db, sealingKey(), parsed.data, me.actor, new Date());
  revalidatePath("/setup/telegram");
  revalidatePath("/settings/integrations");
  return { kind: "saved" };
}
