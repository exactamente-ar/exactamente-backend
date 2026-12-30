CREATE TABLE "plan_prerequisites" (
	"plan_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"required_subject_id" text NOT NULL,
	"applies_to" varchar(10) NOT NULL,
	"kind" varchar(10) NOT NULL,
	CONSTRAINT "plan_prerequisites_pk" PRIMARY KEY("plan_id","subject_id","required_subject_id","applies_to")
);
--> statement-breakpoint
CREATE TABLE "plan_roadmap_settings" (
	"plan_id" text PRIMARY KEY NOT NULL,
	"completeness" varchar(10) NOT NULL,
	"block_rules" jsonb NOT NULL,
	"rendir_confirmed" boolean NOT NULL
);
--> statement-breakpoint
ALTER TABLE "plan_prerequisites" ADD CONSTRAINT "plan_prerequisites_plan_id_career_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."career_plans"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "plan_prerequisites" ADD CONSTRAINT "plan_prerequisites_subject_id_subjects_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "plan_prerequisites" ADD CONSTRAINT "plan_prerequisites_required_subject_id_subjects_id_fk" FOREIGN KEY ("required_subject_id") REFERENCES "public"."subjects"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "plan_roadmap_settings" ADD CONSTRAINT "plan_roadmap_settings_plan_id_career_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."career_plans"("id") ON DELETE cascade ON UPDATE no action;
