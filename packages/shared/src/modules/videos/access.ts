/**
 * access.ts: who may see which video. Part of the videos module, which owns both
 * `videos` and `video_access`.
 *
 * AUTHORIZATION lives here, in one place. Every route asks `getVideoFor`; none of them
 * decides by itself.
 */
import { and, desc, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import { videoAccess, videos, type Video } from "../../db/schema.js";
import { isUuid } from "./service.js";

export type Role = "owner" | "viewer";
export type VisibleVideo = { video: Video; role: Role };

/** Joins at most one row: the one that gives THIS user access. */
const grantFor = (userId: string) =>
  and(eq(videoAccess.videoId, videos.id), eq(videoAccess.userId, userId));
const mayWatch = (userId: string) =>
  or(eq(videos.ownerId, userId), isNotNull(videoAccess.userId), eq(videos.showcase, true));

/** Undefined if it doesn't exist OR isn't theirs. Callers can't tell, so nobody can probe. */
export async function getVideoFor(
  userId: string,
  videoId: string,
): Promise<VisibleVideo | undefined> {
  if (!isUuid(videoId)) return undefined;
  const [row] = await db
    .select({ video: videos })
    .from(videos)
    .leftJoin(videoAccess, grantFor(userId))
    .where(and(eq(videos.id, videoId), isNull(videos.deletedAt), mayWatch(userId)));
  return row && { video: row.video, role: row.video.ownerId === userId ? "owner" : "viewer" };
}

/** Own and shared videos, newest first. Expired uploads are left out. */
export async function listVideosFor(userId: string, limit: number): Promise<VisibleVideo[]> {
  const rows = await db
    .select({ video: videos })
    .from(videos)
    .leftJoin(videoAccess, grantFor(userId))
    .where(and(mayWatch(userId), isNull(videos.deletedAt), ne(videos.status, "expired")))
    .orderBy(desc(videos.createdAt))
    .limit(limit);
  return rows.map(({ video }) => ({ video, role: video.ownerId === userId ? "owner" : "viewer" }));
}

/** Giving access twice is fine. */
export async function grant(videoId: string, userId: string): Promise<void> {
  await db.insert(videoAccess).values({ videoId, userId }).onConflictDoNothing();
}

/** Works at once: the next key this viewer asks for is refused. */
export async function revoke(videoId: string, userId: string): Promise<void> {
  if (!isUuid(userId)) return;
  await db
    .delete(videoAccess)
    .where(and(eq(videoAccess.videoId, videoId), eq(videoAccess.userId, userId)));
}

export async function listViewerIds(videoId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: videoAccess.userId })
    .from(videoAccess)
    .where(eq(videoAccess.videoId, videoId))
    .orderBy(videoAccess.createdAt);
  return rows.map((r) => r.userId);
}
