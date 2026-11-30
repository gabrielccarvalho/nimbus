ALTER TABLE "projects" ADD COLUMN "kind" text DEFAULT 'stream' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "brief" jsonb;