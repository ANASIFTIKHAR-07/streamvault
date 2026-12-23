/**
 * deepgram.ts: speech → words with times, from Deepgram's Nova-3 model.
 *
 * Chosen by a test on real Urdu-English speech (ADR 0006): in Urdu mode it writes Urdu in
 * Urdu letters, keeps English words in English letters, and missed nothing. Its
 * "multilingual" mode turned the same speech into Hindi letters.
 */
import { AiError, errorFrom, fetchWithin, type SpokenLanguage } from "@streamvault/shared";
import { config } from "./config.js";
import type { Word } from "./shapes.js";

type DeepgramAnswer = {
  results?: {
    channels?: { alternatives?: { words?: { word: string; punctuated_word?: string; start: number; end: number }[] }[] }[];
  };
};

export const speechProvider = () => `deepgram/${config.deepgram.model}`;

export async function transcribe(
  audio: Buffer,
  language: SpokenLanguage,
  signal: AbortSignal,
): Promise<{ words: Word[]; raw: unknown }> {
  if (!config.deepgram.apiKey) throw new AiError("DEEPGRAM_API_KEY is not set", "permanent");
  const query = new URLSearchParams({
    model: config.deepgram.model,
    language,
    smart_format: "true",
    punctuate: "true",
    // Don't let Deepgram use our customers' audio to train its models
    mip_opt_out: "true",
  });
  const response = await fetchWithin(
    "Deepgram",
    `https://api.deepgram.com/v1/listen?${query}`,
    {
      method: "POST",
      headers: { authorization: `Token ${config.deepgram.apiKey}`, "content-type": "audio/ogg" },
      body: new Uint8Array(audio),
      signal,
    },
    10 * 60_000,
  );
  if (!response.ok) throw await errorFrom("Deepgram", response);
  const raw = (await response.json()) as DeepgramAnswer;
  const words = raw.results?.channels?.[0]?.alternatives?.[0]?.words;
  if (!words) throw new AiError("Deepgram's answer has no words list", "temporary");
  return {
    raw,
    words: words.map((w) => ({
      text: w.punctuated_word ?? w.word,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
    })),
  };
}
