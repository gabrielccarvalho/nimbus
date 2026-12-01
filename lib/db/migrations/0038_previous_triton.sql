CREATE TABLE "ai_shots" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"script_id" text NOT NULL,
	"scene_id" text NOT NULL,
	"slot" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"chosen" jsonb NOT NULL,
	"alternatives" jsonb NOT NULL,
	"youtube_pending" boolean DEFAULT false NOT NULL,
	"edited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_shots" ADD CONSTRAINT "ai_shots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_shots" ADD CONSTRAINT "ai_shots_script_id_ai_scripts_id_fk" FOREIGN KEY ("script_id") REFERENCES "public"."ai_scripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_shots_slot_idx" ON "ai_shots" USING btree ("project_id","scene_id","slot");--> statement-breakpoint
CREATE INDEX "ai_shots_script_idx" ON "ai_shots" USING btree ("script_id");