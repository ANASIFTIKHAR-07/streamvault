CREATE TABLE "playback_events" (
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"video_id" uuid NOT NULL,
	"viewer_id" uuid NOT NULL,
	"type" text NOT NULL,
	"position_ms" integer NOT NULL,
	"value" integer,
	CONSTRAINT "playback_events_session_id_seq_occurred_at_pk" PRIMARY KEY("session_id","seq","occurred_at")
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
CREATE TABLE "watch_progress" (
	"viewer_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"position_ms" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_progress_viewer_id_video_id_pk" PRIMARY KEY("viewer_id","video_id"),
	CONSTRAINT "watch_progress_position" CHECK ("watch_progress"."position_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "renditions" ADD COLUMN "output_id" uuid;--> statement-breakpoint
ALTER TABLE "renditions" ADD COLUMN "peak_bps" integer;--> statement-breakpoint
ALTER TABLE "renditions" ADD COLUMN "average_bps" integer;--> statement-breakpoint
ALTER TABLE "renditions" ADD COLUMN "codecs" text;--> statement-breakpoint
ALTER TABLE "watch_progress" ADD CONSTRAINT "watch_progress_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "playback_events_video_idx" ON "playback_events" USING btree ("video_id","occurred_at");--> statement-breakpoint
CREATE INDEX "watch_progress_video_idx" ON "watch_progress" USING btree ("video_id");--> statement-breakpoint
-- Added by hand: renditions made before this module are MP4 files without segments.
-- Put them back in line; the worker's recovery loop picks them up and makes them again.
UPDATE "renditions" SET "status" = 'pending', "attempts" = 0, "progress_percent" = 0, "size_bytes" = NULL, "finished_at" = NULL WHERE "status" = 'ready';--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_ready_has_output" CHECK ("renditions"."status" <> 'ready' OR ("renditions"."output_id" IS NOT NULL AND "renditions"."peak_bps" > 0 AND "renditions"."average_bps" > 0 AND "renditions"."codecs" IS NOT NULL));