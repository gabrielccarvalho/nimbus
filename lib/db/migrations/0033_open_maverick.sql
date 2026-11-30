CREATE TABLE "ai_research" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"queries" jsonb NOT NULL,
	"outliers" jsonb NOT NULL,
	"angles" jsonb NOT NULL,
	"chosen_angle" integer,
	"runs" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_research_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "ai_scripts" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"version" integer NOT NULL,
	"angle_index" integer NOT NULL,
	"origin" text NOT NULL,
	"scenes" jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"usage_event_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_research" ADD CONSTRAINT "ai_research_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_scripts" ADD CONSTRAINT "ai_scripts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_scripts_version_idx" ON "ai_scripts" USING btree ("project_id","version");