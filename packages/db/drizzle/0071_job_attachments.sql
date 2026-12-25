CREATE TABLE "job_attachments" (
	"job" text NOT NULL,
	"sha256" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_attachments_job_sha256_pk" PRIMARY KEY("job","sha256")
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;