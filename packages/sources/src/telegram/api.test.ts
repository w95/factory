import { expect, test } from "bun:test";
import { isChatRefused, isMessageGone, isTokenRefused, TelegramRateLimited, telegramApi, type TelegramFetch } from "./api";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const MESSAGE = { html: "<b>hi</b>", buttons: [{ text: "Open", url: "https://factory.example/jobs/j1" }] };

function fake(...answers: Response[]) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const send: TelegramFetch = async (url, init) => {
    calls.push({ url: url.href, body: JSON.parse(String(init.body)) });
    return answers.shift() ?? json({ ok: true, result: {} });
  };
  return { calls, send };
}

test("send posts HTML with a url button to the bot's endpoint and returns the message id as text", async () => {
  const { calls, send } = fake(json({ ok: true, result: { message_id: 42 } }));
  expect(await telegramApi({ token: "1:abc", fetch: send }).send("-100", MESSAGE)).toBe("42");
  expect(calls[0]?.url).toBe("https://api.telegram.org/bot1:abc/sendMessage");
  expect(calls[0]?.body).toMatchObject({ chat_id: "-100", text: "<b>hi</b>", parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "Open", url: "https://factory.example/jobs/j1" }]] } });
});

test("a resolved message edits with an empty keyboard, which removes the buttons", async () => {
  const { calls, send } = fake();
  await telegramApi({ token: "1:abc", fetch: send }).edit("-100", "42", { html: "done", buttons: [] });
  expect(calls[0]?.body).toMatchObject({ message_id: 42, reply_markup: { inline_keyboard: [] } });
});

test("an edit that changes nothing is not an error", async () => {
  const { send } = fake(json({ ok: false, error_code: 400, description: "Bad Request: message is not modified" }, 400));
  await telegramApi({ token: "1:abc", fetch: send }).edit("-100", "42", MESSAGE);
});

test("errors are classified: refused token, refused chat, vanished message", async () => {
  const { send } = fake(json({ ok: false, error_code: 401, description: "Unauthorized" }, 401), json({ ok: false, error_code: 403, description: "Forbidden: bot was kicked" }, 403), json({ ok: false, error_code: 400, description: "Bad Request: message to edit not found" }, 400));
  const api = telegramApi({ token: "1:abc", fetch: send });
  expect(await api.getMe().catch((e: unknown) => isTokenRefused(e))).toBe(true);
  expect(await api.send("1", MESSAGE).catch((e: unknown) => isChatRefused(e))).toBe(true);
  expect(await api.edit("1", "2", MESSAGE).catch((e: unknown) => isMessageGone(e))).toBe(true);
});

test("a 429 pauses the client until retry_after, without calling Telegram again", async () => {
  let now = 1_000_000;
  const { calls, send } = fake(json({ ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 7 } }, 429));
  const api = telegramApi({ token: "1:abc", fetch: send, now: () => now });
  expect(await api.send("1", MESSAGE).catch((e: unknown) => e)).toBeInstanceOf(TelegramRateLimited);
  expect(await api.send("1", MESSAGE).catch((e: unknown) => e)).toMatchObject({ until: 1_007_000 });
  expect(calls).toHaveLength(1);
  now += 8_000;
  expect(await api.getMe()).toBeUndefined();
  expect(calls).toHaveLength(2);
});
