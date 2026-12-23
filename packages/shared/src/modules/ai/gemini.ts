/**
 * gemini.ts: the two things we ask Google's Gemini for.
 *
 *   embed     text → 768 numbers that stand for its MEANING. Close numbers = similar
 *             meaning, also across languages: an English question finds Urdu speech.
 *   writeJson instructions + text → an answer in a fixed JSON shape (chapters, answers).
 *
 * Everything goes through the `gemini` object, so tests can replace it with a fake and
 * nothing in the code above has to know which provider it is.
 */
import type { z } from "zod";
import { baseConfig } from "../../config.js";
import { EMBEDDING_DIMENSIONS } from "../../db/schema.js";
import { AiError, errorFrom, fetchWithin } from "./errors.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
const BATCH = 50; // texts per embedding request

function apiKey(): string {
  const key = baseConfig.gemini.apiKey;
  if (!key) throw new AiError("GEMINI_API_KEY is not set", "permanent");
  return key;
}

/**
 * "Overloaded" (503) is usually over within seconds, so we ask again twice before giving
 * up: a viewer shouldn't see an error for a one-second spike. "Too many requests" (429)
 * is different: our own limit, so it goes straight back to the caller to wait properly.
 */
const OVERLOAD_WAITS_MS = [1_000, 2_500];

async function post(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await postOnce(path, body, timeoutMs, signal);
    } catch (err) {
      const wait = OVERLOAD_WAITS_MS[attempt];
      const overloaded = err instanceof AiError && err.kind === "busy" && /answered 503/.test(err.message);
      if (!overloaded || wait === undefined) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
      signal?.throwIfAborted();
    }
  }
}

async function postOnce(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const response = await fetchWithin(
    "Gemini",
    BASE + path,
    {
      method: "POST",
      // In a header, not in the URL: URLs end up in logs.
      headers: { "x-goog-api-key": apiKey(), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    },
    timeoutMs,
  );
  if (!response.ok) throw await errorFrom("Gemini", response);
  return response.json();
}

async function embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
  const model = baseConfig.gemini.embeddingModel;
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const requests = texts.slice(i, i + BATCH).map((text) => ({
      model: `models/${model}`,
      content: { parts: [{ text }] },
      outputDimensionality: EMBEDDING_DIMENSIONS,
    }));
    const answer = (await post(`${model}:batchEmbedContents`, { requests }, 60_000, signal)) as {
      embeddings?: { values?: number[] }[];
    };
    const got = answer.embeddings?.map((e) => e.values ?? []) ?? [];
    if (got.length !== requests.length || got.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
      throw new AiError("Gemini returned embeddings of the wrong number or size", "temporary");
    }
    vectors.push(...got.map(normalize));
  }
  return vectors;
}

/** Length 1, so "cosine distance" compares only the direction (the meaning). */
function normalize(v: number[]): number[] {
  const length = Math.hypot(...v) || 1;
  return v.map((x) => x / length);
}

type JsonRequest<T extends z.ZodType> = {
  /** The rules. Kept apart from the content, which may contain anything. */
  instructions: string;
  content: string;
  /** The shape Gemini must follow, as JSON Schema; `parse` checks it again on our side. */
  jsonSchema: object;
  parse: T;
  timeoutMs?: number;
  signal?: AbortSignal;
};

async function writeJson<T extends z.ZodType>(request: JsonRequest<T>): Promise<z.output<T>> {
  const answer = (await post(
    `${baseConfig.gemini.textModel}:generateContent`,
    {
      systemInstruction: { parts: [{ text: request.instructions }] },
      contents: [{ role: "user", parts: [{ text: request.content }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: request.jsonSchema },
    },
    request.timeoutMs ?? 120_000,
    request.signal,
  )) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] };

  const candidate = answer.candidates?.[0];
  const text = candidate?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  if (candidate?.finishReason && candidate.finishReason !== "STOP") {
    throw new AiError(`Gemini stopped early: ${candidate.finishReason}`, "temporary");
  }
  // The model promised this shape, but we check anyway: never trust outside data.
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AiError("Gemini did not return valid JSON", "temporary");
  }
  const parsed = request.parse.safeParse(json);
  if (!parsed.success) throw new AiError("Gemini's answer has the wrong shape", "temporary");
  return parsed.data;
}

export const gemini = { embed, writeJson, configured: () => Boolean(baseConfig.gemini.apiKey) };
