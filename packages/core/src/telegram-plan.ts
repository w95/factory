import { planSlack, type SlackMessageRow, type SlackNotice, type SlackOp } from "./slack-plan";

/** A Telegram message is planned like a Slack one: `ts` holds the message id, and a Telegram message has no pending press. */
export type TelegramNotice = SlackNotice;
export type TelegramMessageRow = SlackMessageRow;
export type TelegramOp = SlackOp;

export const planTelegram = planSlack;
