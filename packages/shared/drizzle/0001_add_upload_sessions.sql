ALTER TYPE "public"."video_status" ADD VALUE 'expired';--> statement-breakpoint
CREATE TABLE "upload_sessions" (
	"video_id" uuid PRIMARY KEY NOT NULL,
	"s3_upload_id" text,
	"part_size_bytes" bigint NOT NULL,
	"total_parts" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"aborted_at" timestamp with time zone,
	"purged_at" timestamp with time zone,
	CONSTRAINT "upload_sessions_parts_range" CHECK ("upload_sessions"."total_parts" BETWEEN 1 AND 10000),
	CONSTRAINT "upload_sessions_part_size_positive" CHECK ("upload_sessions"."part_size_bytes" > 0),
	CONSTRAINT "upload_sessions_one_ending" CHECK ("upload_sessions"."completed_at" IS NULL OR "upload_sessions"."aborted_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "upload_sessions_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "upload_sessions_unfinished_idx" ON "upload_sessions" USING btree ("expires_at") WHERE "upload_sessions"."completed_at" IS NULL AND "upload_sessions"."purged_at" IS NULL;