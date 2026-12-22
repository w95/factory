CREATE TABLE "mcp_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"turn_id" text NOT NULL,
	"server" text NOT NULL,
	"method" text NOT NULL,
	"tool" text,
	"end_reason" text,
	"upstream_status" integer,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "mcp_calls_ended_iff_end" CHECK (("mcp_calls"."ended_at" is null) = ("mcp_calls"."end_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"name" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"header_name" text,
	"sealed" text,
	"allowed_tools" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_servers_header_with_value" CHECK (("mcp_servers"."header_name" is null) = ("mcp_servers"."sealed" is null))
);
--> statement-breakpoint
CREATE INDEX "mcp_calls_turn" ON "mcp_calls" USING btree ("turn_id");