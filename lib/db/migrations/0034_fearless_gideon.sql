CREATE TABLE "ai_voiceovers" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"script_id" text NOT NULL,
	"asset_id" text NOT NULL,
	"voice" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"characters" integer NOT NULL,
	"scenes" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_voiceovers_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
ALTER TABLE "ai_voiceovers" ADD CONSTRAINT "ai_voiceovers_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_voiceovers" ADD CONSTRAINT "ai_voiceovers_script_id_ai_scripts_id_fk" FOREIGN KEY ("script_id") REFERENCES "public"."ai_scripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_voiceovers" ADD CONSTRAINT "ai_voiceovers_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;