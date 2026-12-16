CREATE TABLE "faculty_link_sections" (
	"id" text PRIMARY KEY NOT NULL,
	"faculty_id" text NOT NULL,
	"name" varchar(255) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "faculty_links" (
	"id" text PRIMARY KEY NOT NULL,
	"section_id" text NOT NULL,
	"label" varchar(255) NOT NULL,
	"url" varchar(2048) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "faculty_link_sections" ADD CONSTRAINT "faculty_link_sections_faculty_id_faculties_id_fk" FOREIGN KEY ("faculty_id") REFERENCES "public"."faculties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "faculty_links" ADD CONSTRAINT "faculty_links_section_id_faculty_link_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."faculty_link_sections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "faculty_link_sections_faculty_idx" ON "faculty_link_sections" USING btree ("faculty_id");--> statement-breakpoint
CREATE INDEX "faculty_links_section_idx" ON "faculty_links" USING btree ("section_id");
