CREATE TYPE "public"."rendition_status" AS ENUM('pending', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "renditions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"quality" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bitrate_kbps" integer NOT NULL,
	"essential" boolean NOT NULL,
	"status" "rendition_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claim_id" uuid,
	"heartbeat_at" timestamp with time zone,
	"progress_percent" integer DEFAULT 0 NOT NULL,
	"size_bytes" bigint,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "renditions_video_quality_unique" UNIQUE("video_id","quality"),
	CONSTRAINT "renditions_claimed_while_processing" CHECK (("renditions"."status" = 'processing') = ("renditions"."claim_id" IS NOT NULL AND "renditions"."heartbeat_at" IS NOT NULL)),
	CONSTRAINT "renditions_progress_range" CHECK ("renditions"."progress_percent" BETWEEN 0 AND 100)
);
--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "duration_ms" integer;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "width" integer;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "height" integer;--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "prepare_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events" USING btree ("available_at") WHERE "outbox_events"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_events_subject_idx" ON "outbox_events" USING btree ("subject_id","topic");--> statement-breakpoint
CREATE INDEX "renditions_heartbeat_idx" ON "renditions" USING btree ("heartbeat_at") WHERE "renditions"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "renditions_pending_idx" ON "renditions" USING btree ("created_at") WHERE "renditions"."status" = 'pending';