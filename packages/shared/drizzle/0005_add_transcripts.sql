-- pgvector: the "vector" column type and its distance operators. Included in our
-- Postgres image (pgvector/pgvector:pg17); this switches it on for this database.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "chapters" (
	"video_id" uuid NOT NULL,
	"chapter_no" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"topics" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "chapters_video_id_chapter_no_pk" PRIMARY KEY("video_id","chapter_no"),
	CONSTRAINT "chapters_times" CHECK ("chapters"."start_ms" >= 0 AND "chapters"."end_ms" >= "chapters"."start_ms")
);
--> statement-breakpoint
CREATE TABLE "transcript_chunks" (
	"video_id" uuid NOT NULL,
	"chunk_no" integer NOT NULL,
	"first_line" integer NOT NULL,
	"last_line" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"language" text NOT NULL,
	"text" text NOT NULL,
	"search_words" "tsvector" GENERATED ALWAYS AS (to_tsvector(CASE WHEN "transcript_chunks"."language" = 'en' THEN 'english'::regconfig ELSE 'simple'::regconfig END, "transcript_chunks"."text")) STORED,
	"embedding" vector(768) NOT NULL,
	CONSTRAINT "transcript_chunks_video_id_chunk_no_pk" PRIMARY KEY("video_id","chunk_no"),
	CONSTRAINT "transcript_chunks_lines" CHECK ("transcript_chunks"."last_line" >= "transcript_chunks"."first_line")
);
--> statement-breakpoint
CREATE TABLE "transcript_lines" (
	"video_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "transcript_lines_video_id_line_no_pk" PRIMARY KEY("video_id","line_no"),
	CONSTRAINT "transcript_lines_times" CHECK ("transcript_lines"."start_ms" >= 0 AND "transcript_lines"."end_ms" >= "transcript_lines"."start_ms")
);
--> statement-breakpoint
CREATE TABLE "transcripts" (
	"video_id" uuid PRIMARY KEY NOT NULL,
	"language" text NOT NULL,
	"status" "rendition_status" DEFAULT 'pending' NOT NULL,
	"stage" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claim_id" uuid,
	"heartbeat_at" timestamp with time zone,
	"provider" text,
	"word_count" integer,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "transcripts_language" CHECK ("transcripts"."language" IN ('ur', 'en')),
	CONSTRAINT "transcripts_claimed_while_processing" CHECK (("transcripts"."status" = 'processing') = ("transcripts"."claim_id" IS NOT NULL AND "transcripts"."heartbeat_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "videos" ADD COLUMN "spoken_language" text DEFAULT 'ur' NOT NULL;--> statement-breakpoint
ALTER TABLE "chapters" ADD CONSTRAINT "chapters_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_chunks" ADD CONSTRAINT "transcript_chunks_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_lines" ADD CONSTRAINT "transcript_lines_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transcript_chunks_words_idx" ON "transcript_chunks" USING gin ("search_words");--> statement-breakpoint
CREATE INDEX "transcript_chunks_embedding_idx" ON "transcript_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "transcripts_heartbeat_idx" ON "transcripts" USING btree ("heartbeat_at") WHERE "transcripts"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "transcripts_pending_idx" ON "transcripts" USING btree ("created_at") WHERE "transcripts"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_spoken_language" CHECK ("videos"."spoken_language" IN ('ur', 'en'));--> statement-breakpoint
-- Added by hand: videos that are already there get their speech turned into text too.
-- The worker's recovery loop finds these waiting rows and asks for them.
INSERT INTO "transcripts" ("video_id", "language")
SELECT "id", "spoken_language" FROM "videos"
WHERE "status" IN ('processing', 'ready') AND "deleted_at" IS NULL;
