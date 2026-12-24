/**
 * routes.ts: what is said in a video (Module 6). HTTP only. Behind requireLogin.
 *
 *   GET  /videos/:videoId/transcript      status and chapters          (anyone who may watch)
 *   GET  /videos/:videoId/subtitles.vtt   subtitles for the <video>    (anyone who may watch)
 *   POST /videos/:videoId/transcript      do it again { language }     (owner)
 *   GET  /search?q=...&videoId=...        where is it said?            (only videos you may watch)
 *   POST /videos/:videoId/ask             { question } → answer + times (anyone who may watch)
 *   GET  /videos/:videoId/viewer-report   unusual viewing              (owner)
 *
 * The AI routes cost money per call, so they're rate limited per person.
 */
import {
  AiError,
  SPOKEN_LANGUAGES,
  access,
  auth,
  gemini,
  logger,
  questions,
  search,
  transcripts,
  viewerReport,
} from "@streamvault/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { tooMany } from "../../rate-limit.js";
import { ownedVideo } from "../access/routes.js";
import { toVtt } from "./vtt.js";

type Params = { Params: { videoId: string } };
const RestartBody = z.object({ language: z.enum(SPOKEN_LANGUAGES) });
const AskBody = z.object({ question: z.string().trim().min(3).max(500) });
const SearchQuery = z.object({ q: z.string().trim().min(2).max(200), videoId: z.uuid().optional() });

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  app.get<Params>("/videos/:videoId/transcript", async (request, reply) => {
    const found = await visible(request, reply);
    if (!found) return reply;
    const row = await transcripts.find(found.video.id);
    const chapters = row ? await transcripts.listChapters(found.video.id) : [];
    return {
      status: row?.status ?? "none",
      stage: row?.stage ?? null,
      language: row?.language ?? found.video.spokenLanguage,
      wordCount: row?.wordCount ?? null,
      // Internal error texts only for the owner, who can act on them.
      error: found.role === "owner" ? (row?.error ?? null) : null,
      chapters: chapters.map(({ chapterNo, startMs, endMs, title, summary, topics }) => ({
        chapterNo,
        startMs,
        endMs,
        title,
        summary,
        topics,
      })),
    };
  });

  app.get<Params>("/videos/:videoId/subtitles.vtt", async (request, reply) => {
    const found = await visible(request, reply);
    if (!found) return reply;
    const lines = await transcripts.listLines(found.video.id);
    return reply
      .type("text/vtt; charset=utf-8")
      .header("cache-control", "private, max-age=60")
      .send(toVtt(lines));
  });

  app.post<Params>("/videos/:videoId/transcript", async (request, reply) => {
    const videoId = await ownedVideo(request, reply);
    if (!videoId) return reply;
    const body = RestartBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_language" });
    const result = await transcripts.restart(videoId, body.data.language);
    if (result === "busy") return reply.code(409).send({ error: "busy" });
    if (result === "not_found") return reply.code(409).send({ error: "not_processed_yet" });
    return reply.code(202).send({ status: "pending" });
  });

  app.get("/search", async (request, reply) => {
    const query = SearchQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid_query" });
    const userId = request.login.user.id;
    if (await tooMany(reply, "search", userId)) return reply;
    const { q, videoId } = query.data;
    // Without the AI, word search still works: slower to find meaning, never down.
    const embedding = gemini.configured()
      ? await gemini.embed([q]).then(
          ([v]) => v ?? null,
          (err: unknown) => (logger.warn({ err }, "search: query not embedded"), null),
        )
      : null;
    const hits = await search.searchChunks({ userId, query: q, embedding, videoId, limit: 10 });
    return {
      results: await Promise.all(
        hits.map(async (hit) => {
          const best = await bestLine(hit, q);
          return {
            videoId: hit.videoId,
            videoTitle: hit.videoTitle,
            startMs: best?.startMs ?? hit.startMs,
            text: best?.text ?? hit.text.slice(0, 200),
            matchedWords: hit.matchedWords,
          };
        }),
      ),
    };
  });

  app.post<Params>("/videos/:videoId/ask", async (request, reply) => {
    const found = await visible(request, reply);
    if (!found) return reply;
    const body = AskBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_question" });
    const { id: userId, guest } = request.login.user;
    if (await tooMany(reply, guest ? "askGuest" : "ask", userId)) return reply;
    if (await tooMany(reply, "askAll", "site")) return reply;
    try {
      return await questions.ask(userId, found.video.id, body.data.question);
    } catch (err) {
      return aiProblem(reply, err);
    }
  });

  app.get<Params>("/videos/:videoId/viewer-report", async (request, reply) => {
    const videoId = await ownedVideo(request, reply);
    if (!videoId) return reply;
    if (await tooMany(reply, "report", request.login.user.id)) return reply;
    const found = await access.getVideoFor(request.login.user.id, videoId);
    try {
      const report = await viewerReport.buildReport(videoId, found!.video.durationMs);
      // The AI only saw labels. The owner invited these people, so they see the emails.
      const accounts = await auth.listAccounts(report.flagged.map((f) => f.viewerId));
      const emailOf = new Map(accounts.map((a) => [a.id, a.email]));
      return {
        days: report.days,
        viewersChecked: report.viewersChecked,
        summary: report.summary,
        flagged: report.flagged.map(({ label, viewerId, reasons }) => ({
          label,
          email: emailOf.get(viewerId) ?? "(deleted account)",
          reasons,
        })),
      };
    } catch (err) {
      return aiProblem(reply, err);
    }
  });
}

async function visible(request: FastifyRequest<Params>, reply: FastifyReply) {
  const found = await access.getVideoFor(request.login.user.id, request.params.videoId);
  if (!found) void reply.code(404).send({ error: "not_found" });
  return found;
}

/** For a word match, the line that contains a searched word: a more exact moment. */
async function bestLine(hit: search.SearchHit, q: string) {
  if (!hit.matchedWords) return undefined;
  const terms = questions.normal(q).split(" ").filter((t) => t.length > 1);
  const lines = await transcripts.linesBetween(hit.videoId, hit.firstLine, hit.lastLine);
  return lines.find((l) => terms.some((t) => questions.normal(l.text).includes(t)));
}

function aiProblem(reply: FastifyReply, err: unknown) {
  if (!(err instanceof AiError)) throw err;
  reply.log.warn({ err: err.message, kind: err.kind }, "AI service problem");
  return reply.code(503).send({ error: err.kind === "busy" ? "ai_busy" : "ai_unavailable" });
}
