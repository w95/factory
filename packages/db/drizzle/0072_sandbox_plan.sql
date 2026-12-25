ALTER TABLE "repos" ADD COLUMN "sandbox_plan" text;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "sandbox_plan" text DEFAULT '2c-4g' NOT NULL;--> statement-breakpoint
ALTER TABLE "repos" ADD CONSTRAINT "repos_sandbox_plan" CHECK ("repos"."sandbox_plan" in ('1c-2g', '2c-4g', '4c-8g', '8c-16g', '16c-32g', '32c-64g', '32c-128g'));--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_sandbox_plan" CHECK ("settings"."sandbox_plan" in ('1c-2g', '2c-4g', '4c-8g', '8c-16g', '16c-32g', '32c-64g', '32c-128g'));