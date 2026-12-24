ALTER TABLE "users" ADD COLUMN "is_guest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "showcase" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "users_guest_expiry_idx" ON "users" USING btree ("expires_at") WHERE "users"."is_guest";--> statement-breakpoint
CREATE INDEX "videos_showcase_idx" ON "videos" USING btree ("created_at") WHERE "videos"."showcase" AND "videos"."deleted_at" IS NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_guest_expires" CHECK ("users"."is_guest" = ("users"."expires_at" IS NOT NULL));