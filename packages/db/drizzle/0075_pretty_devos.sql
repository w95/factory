CREATE TABLE "telegram_connection" (
	"id" text PRIMARY KEY DEFAULT 'telegram' NOT NULL,
	"chat_id" text NOT NULL,
	"bot_token" text NOT NULL,
	"state" text NOT NULL,
	"detail" text,
	"notify_from" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "telegram_connection_singleton" CHECK ("telegram_connection"."id" = 'telegram'),
	CONSTRAINT "telegram_connection_state" CHECK ("telegram_connection"."state" in ('connecting', 'connected', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "telegram_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"item_key" text NOT NULL,
	"job" text NOT NULL,
	"kind" text NOT NULL,
	"chat_id" text NOT NULL,
	"message_id" text,
	"state" text NOT NULL,
	"fingerprint" text NOT NULL,
	"resolution" text,
	"first_claimed_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"claimed_by" text NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "telegram_messages_item_key_unique" UNIQUE("item_key"),
	CONSTRAINT "telegram_messages_state" CHECK ("telegram_messages"."state" in ('posting', 'open', 'resolved'))
);
--> statement-breakpoint
CREATE INDEX "telegram_messages_unresolved" ON "telegram_messages" USING btree ("state") WHERE "telegram_messages"."state" <> 'resolved';--> statement-breakpoint
CREATE INDEX "telegram_messages_job" ON "telegram_messages" USING btree ("job");