"use client";

import { useId, useRef } from "react";
import { FieldMessage, refusalProps, useFocusRefused } from "@/components/kit/field-refusal";
import { kindError, useFormAction } from "@/components/kit/use-form-action";
import { rowError, SaveRow } from "@/components/setup/save-row";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { saveTelegram, type TelegramFormState } from "../../app/(dashboard)/setup/telegram/actions";

export function TelegramForm({ connected, chatId }: { connected: boolean; chatId: string }) {
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const { state, pending, form } = useFormAction(saveTelegram, { kind: "idle" } as TelegramFormState, kindError);
  useFocusRefused(formRef, state);
  const errorId = `${id}-error`;
  return (
    <form ref={formRef} {...form} aria-label="Telegram bot" className="flex flex-col">
      <div className="flex flex-col gap-5 p-4">
        <Field>
          <FieldLabel htmlFor="botToken">Bot token</FieldLabel>
          <Input id="botToken" name="botToken" type="password" required autoComplete="off" spellCheck={false} placeholder="123456789:AA…" {...refusalProps(state, "botToken", errorId)} />
          <FieldMessage state={state} field="botToken" messageId={errorId} />
        </Field>
        <Field>
          <FieldLabel htmlFor="chatId">Chat ID</FieldLabel>
          <Input id="chatId" name="chatId" required autoComplete="off" spellCheck={false} placeholder="-1001234567890" defaultValue={chatId} className="font-mono" {...refusalProps(state, "chatId", errorId)} />
          <FieldMessage state={state} field="chatId" messageId={errorId} />
          <FieldDescription>A group, a channel the bot administers, or your own chat with the bot.</FieldDescription>
        </Field>
      </div>
      <SaveRow pending={pending} errorId={errorId} error={rowError(state)} status={state.kind === "saved" ? "Saved. The token is checked within a minute." : null} label={connected ? "Save and check again" : "Connect Telegram"} />
    </form>
  );
}
