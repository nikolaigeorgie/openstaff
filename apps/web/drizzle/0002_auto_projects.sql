ALTER TABLE "orgs" ADD COLUMN "ignored_repos" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "auto" boolean DEFAULT false NOT NULL;