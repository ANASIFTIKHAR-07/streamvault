CREATE TABLE "active_devices" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"login_id" uuid NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "login_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_email_lowercase" CHECK ("users"."email" = lower("users"."email"))
);
--> statement-breakpoint
CREATE TABLE "video_access" (
	"user_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_access_user_id_video_id_pk" PRIMARY KEY("user_id","video_id")
);
--> statement-breakpoint
CREATE TABLE "video_keys" (
	"video_id" uuid NOT NULL,
	"key_number" integer NOT NULL,
	"encrypted_key" "bytea" NOT NULL,
	CONSTRAINT "video_keys_video_id_key_number_pk" PRIMARY KEY("video_id","key_number"),
	CONSTRAINT "video_keys_is_encrypted" CHECK (octet_length("video_keys"."encrypted_key") = 44)
);
--> statement-breakpoint
-- Completed by hand. Existing videos have no owner, so adding a NOT NULL column at once
-- would fail. The usual three steps: add it empty, fill it, then make it required.
ALTER TABLE "videos" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
-- An account nobody can sign in to ("none" is not a valid hash)
INSERT INTO "users" ("email", "password_hash") SELECT 'nobody@streamvault.invalid', 'none' WHERE EXISTS (SELECT 1 FROM "videos");--> statement-breakpoint
UPDATE "videos" SET "owner_id" = (SELECT "id" FROM "users" WHERE "email" = 'nobody@streamvault.invalid');--> statement-breakpoint
ALTER TABLE "videos" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
-- Positions of the old random viewer ids belong to no account
DELETE FROM "watch_progress";--> statement-breakpoint
-- Segments made before this module are not encrypted: make them again. The worker deletes
-- the old, readable files after each quality is done.
UPDATE "renditions" SET "status" = 'pending', "attempts" = 0, "progress_percent" = 0, "size_bytes" = NULL, "output_id" = NULL, "finished_at" = NULL WHERE "status" = 'ready';--> statement-breakpoint
ALTER TABLE "active_devices" ADD CONSTRAINT "active_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "active_devices" ADD CONSTRAINT "active_devices_login_id_login_sessions_id_fk" FOREIGN KEY ("login_id") REFERENCES "public"."login_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_sessions" ADD CONSTRAINT "login_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_access" ADD CONSTRAINT "video_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_access" ADD CONSTRAINT "video_access_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_keys" ADD CONSTRAINT "video_keys_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "active_devices_login_idx" ON "active_devices" USING btree ("login_id");--> statement-breakpoint
CREATE INDEX "login_sessions_user_idx" ON "login_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "login_sessions_expires_idx" ON "login_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "video_access_video_idx" ON "video_access" USING btree ("video_id");--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watch_progress" ADD CONSTRAINT "watch_progress_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "videos_owner_idx" ON "videos" USING btree ("owner_id","created_at");