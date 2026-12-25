DROP INDEX CONCURRENTLY IF EXISTS "events_clock_next";--> statement-breakpoint
CREATE INDEX CONCURRENTLY "events_clock_next" ON "events" USING btree ("created_at") WHERE "events"."type" in ('sandbox.reserved', 'sandbox.attached', 'turn.started', 'turn.ended', 'command.started', 'command.ended', 'checks.started', 'checks.finished', 'sandbox.released');--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "events_clock";--> statement-breakpoint
ALTER INDEX "events_clock_next" RENAME TO "events_clock";
