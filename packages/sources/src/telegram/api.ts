import { z } from "zod";
import type { TelegramMessage } from "./notice";

export const TELEGRAM_API_URL = "https://api.telegram.org/";

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
  ) {
    super(`Telegram ${method} failed: ${status} ${description}`);
  }
}

export class TelegramRateLimited extends Error {
  constructor(readonly until: number) {
    super(`Telegram is rate limiting the factory until ${new Date(until).toISOString()}`);
  }
}

/** 401: Telegram does not know the token. */
export const isTokenRefused = (error: unknown) => error instanceof TelegramApiError && error.status === 401;
/** 400 or 403 about the chat: the bot is not in it, was blocked or kicked, or the id is wrong. */
export const isChatRefused = (error: unknown) => error instanceof TelegramApiError && (error.status === 403 || (error.status === 400 && /chat not found|PEER_ID_INVALID|have no rights|not enough rights/i.test(error.description)));
/** The message to edit is gone, or Telegram will not let the bot edit it. */
export const isMessageGone = (error: unknown) => error instanceof TelegramApiError && error.status === 400 && /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i.test(error.description);
const isNotModified = (error: unknown) => error instanceof TelegramApiError && error.status === 400 && /message is not modified/i.test(error.description);

export type TelegramFetch = (url: URL, init: RequestInit) => Promise<Response>;

const Envelope = z.object({ ok: z.boolean(), result: z.unknown().optional(), error_code: z.number().optional(), description: z.string().optional(), parameters: z.object({ retry_after: z.number().optional() }).optional() });

const bodyOf = (chatId: string, message: TelegramMessage) => ({
  chat_id: chatId,
  text: message.html,
  parse_mode: "HTML",
  link_preview_options: { is_disabled: true },
  reply_markup: { inline_keyboard: message.buttons.length > 0 ? [message.buttons.map((button) => ({ text: button.text, url: button.url }))] : [] },
});

export interface TelegramApiOptions {
  token: string;
  fetch?: TelegramFetch;
  now?: () => number;
}

export function telegramApi({ token, fetch: send = fetch, now = Date.now }: TelegramApiOptions) {
  let pausedUntil = 0;

  async function call(method: string, body: unknown): Promise<unknown> {
    if (now() < pausedUntil) throw new TelegramRateLimited(pausedUntil);
    const response = await send(new URL(`${TELEGRAM_API_URL}bot${token}/${method}`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const parsed = Envelope.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new TelegramApiError(method, response.status, "an answer that is not Telegram's JSON");
    if (parsed.data.ok) return parsed.data.result;
    const status = parsed.data.error_code ?? response.status;
    if (status === 429) {
      pausedUntil = now() + (parsed.data.parameters?.retry_after ?? 30) * 1_000;
      throw new TelegramRateLimited(pausedUntil);
    }
    throw new TelegramApiError(method, status, parsed.data.description ?? "");
  }

  return {
    async getMe(): Promise<void> {
      await call("getMe", {});
    },
    async send(chatId: string, message: TelegramMessage): Promise<string> {
      return String(z.object({ message_id: z.number() }).parse(await call("sendMessage", bodyOf(chatId, message))).message_id);
    },
    async edit(chatId: string, messageId: string, message: TelegramMessage): Promise<void> {
      try {
        await call("editMessageText", { ...bodyOf(chatId, message), message_id: Number(messageId) });
      } catch (error) {
        if (!isNotModified(error)) throw error;
      }
    },
    async delete(chatId: string, messageId: string): Promise<void> {
      await call("deleteMessage", { chat_id: chatId, message_id: Number(messageId) });
    },
  };
}

export type TelegramApi = ReturnType<typeof telegramApi>;
