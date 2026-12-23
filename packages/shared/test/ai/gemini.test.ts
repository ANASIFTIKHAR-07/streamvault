/** UNIT tests for the Gemini client, with fetch replaced: no network, no key used. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiError, gemini } from "../../src/index.js";
import { z } from "zod";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const ok = reply(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"x":1}' }] } }] });
const request = { instructions: "i", content: "c", jsonSchema: {}, parse: z.object({ x: z.number() }) };

afterEach(() => vi.restoreAllMocks());

describe("gemini.writeJson", () => {
  it("a short overload (503) is asked again, and the viewer never notices", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply(503, { error: "high demand" })).mockResolvedValueOnce(ok);
    const pending = gemini.writeJson(request);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ x: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('"too many requests" (429) goes straight back as busy, with the wait it asked for', async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(429, { error: "quota" }, { "retry-after": "17" }));
    const err = await gemini.writeJson(request).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ kind: "busy", retryAfterMs: 17_000 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("a reply in the wrong shape is a temporary error, never passed on", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(200, { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"x":"one"}' }] } }] }));
    await expect(gemini.writeJson(request)).rejects.toMatchObject({ kind: "temporary" });
  });

  it("a wrong key is permanent, and the key never appears in the message", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(reply(400, { error: "API key not valid" }));
    const err = (await gemini.writeJson(request).catch((e: unknown) => e)) as AiError;
    expect(err.kind).toBe("permanent");
    expect(err.message).not.toContain(process.env.GEMINI_API_KEY ?? "no-key-set");
  });
});
