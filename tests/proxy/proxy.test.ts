/**
 * nginx in front of everything: the page, the API copies, and the only public door to
 * storage. These tests go through the real proxy, so they prove what unit tests can't:
 * signatures survive the trip, the door refuses what it should, and the cache shares
 * exactly what's safe to share. Config: tests/proxy/vitest.config.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AbortMultipartUploadCommand, ListMultipartUploadsCommand, S3Client } from "@aws-sdk/client-s3";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP, BUCKET, Browser, STORAGE, compose, segmentsOf, sleep } from "./client.js";

const dir = mkdtempSync(join(tmpdir(), "svi-proxy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** About 12 MB, so it needs two upload parts (10 MiB each); no sound, so no speech credit. */
function makeVideo(): Buffer {
  const file = join(dir, "test.mp4");
  execFileSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=14",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "-pix_fmt", "yuv420p", "-an", file,
  ]);
  return readFileSync(file);
}

// ── The page and the API ─────────────────────────────────────────────────────

describe("the page and the API", () => {
  it("the page comes with its security headers, and no version number", async () => {
    const res = await fetch(`${APP}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("server")).toBe("nginx");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain(`connect-src 'self' ${new URL(STORAGE).origin}`);
  });

  it("any page address gets the page; built files are kept a year", async () => {
    const page = await fetch(`${APP}/watch/anything`);
    expect([page.status, page.headers.get("content-type")]).toEqual([200, "text/html"]);
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(await page.text())?.[1];
    const asset = await fetch(`${APP}${script}`);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("API answers carry a request id and are never kept by anyone in between", async () => {
    const res = await fetch(`${APP}/api/health/live`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f]{32}$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a visitor can't escape the per-address limits by faking X-Forwarded-For", async () => {
    const prefix = process.env.QUEUE_PREFIX ?? "svi";
    const redis = new Redis({ host: "127.0.0.1", port: Number(process.env.REDIS_PORT ?? 6379), lazyConnect: true });
    await redis.connect();
    const clear = async () => {
      const keys = await redis.keys(`${prefix}:limit:guest:*`);
      if (keys.length) await redis.del(...keys);
    };
    try {
      await clear();
      const statuses = [];
      for (let i = 1; i <= 6; i++) {
        const res = await fetch(`${APP}/api/auth/guest`, { method: "POST", headers: { "x-forwarded-for": `9.9.9.${i}` } });
        statuses.push(res.status);
      }
      expect(statuses).toEqual([201, 201, 201, 201, 201, 429]); // 5 an hour, whatever was claimed
      const keys = await redis.keys(`${prefix}:limit:guest:*`);
      expect(keys).toHaveLength(1);
      expect(keys[0]).not.toContain("9.9.9.");
      // ...and it is the visitor's address, not nginx's: the API trusts nginx's header
      expect(keys[0]!.endsWith(`:${process.env.PROXY_NGINX_ADDRESS ?? "172.30.0.2"}`)).toBe(false);
    } finally {
      await clear(); // don't leave this computer unable to try the demo for an hour
      redis.disconnect();
    }
  });
});

// ── The storage door ─────────────────────────────────────────────────────────

describe("the public door to storage refuses everything but segments and signed parts", () => {
  const someVideo = `${STORAGE}/${BUCKET}/videos/00000000-0000-0000-0000-000000000000`;
  it.each([
    ["GET", `${STORAGE}/${BUCKET}`, "list the bucket"],
    ["GET", `${STORAGE}/${BUCKET}?list-type=2`, "list the bucket (v2)"],
    ["GET", `${STORAGE}/`, "list all buckets"],
    ["GET", `${someVideo}/original`, "read an original"],
    ["GET", `${someVideo}/hls/240p/x/index.m3u8`, "read a playlist"],
    ["GET", `${someVideo}/thumbnail.jpg`, "read a thumbnail"],
    ["PUT", `${someVideo}/original`, "upload without a signature"],
    ["POST", `${someVideo}/original?uploads`, "start a multipart upload"],
    ["POST", `${someVideo}/original?uploadId=x`, "complete a multipart upload"],
    ["DELETE", `${someVideo}/original?uploadId=x`, "abort a multipart upload"],
    ["DELETE", `${someVideo}/hls/240p/x/seg_00000.ts`, "delete a segment"],
    ["PUT", `${someVideo}/hls/240p/x/seg_00000.ts`, "overwrite a segment"],
  ])("%s %s (%s) → 403", async (method, url) => {
    expect((await fetch(url, { method, body: method === "PUT" ? "x" : undefined })).status).toBe(403);
  });
});

// ── Uploads (Signature V4) and the cache, with a real video ──────────────────

describe("with a real upload", () => {
  const owner = new Browser();
  let video: Buffer;
  let videoId: string;

  const startUpload = async () => {
    const res = await owner.post("/uploads", {
      title: "Proxy test",
      filename: "proxy-test.mp4",
      contentType: "video/mp4",
      sizeBytes: video.length,
      spokenLanguage: "en",
    });
    expect(res.status).toBe(201);
    const upload = (await res.json()) as { videoId: string; partSizeBytes: number; totalParts: number };
    const signed = await owner.post(`/uploads/${upload.videoId}/part-urls`, {
      partNumbers: Array.from({ length: upload.totalParts }, (_, i) => i + 1),
    });
    const { parts } = (await signed.json()) as { parts: { partNumber: number; url: string }[] };
    return { ...upload, parts };
  };
  const bodyOf = (n: number, partSize: number) => video.subarray((n - 1) * partSize, n * partSize);

  beforeAll(async () => {
    video = makeVideo();
    const email = `proxy-test-${Date.now()}@streamvault.test`;
    const res = await owner.post("/auth/signup", { email, password: `proxy test ${Math.random()}` });
    expect(res.status).toBe(201);
  });

  describe("uploads keep their signatures through nginx", () => {
    let upload: Awaited<ReturnType<typeof startUpload>>;
    beforeAll(async () => {
      upload = await startUpload();
      videoId = upload.videoId;
      expect(upload.totalParts).toBeGreaterThanOrEqual(2);
      expect(new URL(upload.parts[0]!.url).origin).toBe(new URL(STORAGE).origin);
    });

    it("the browser's permission check (CORS preflight) passes for our page", async () => {
      const res = await fetch(upload.parts[0]!.url, {
        method: "OPTIONS",
        headers: { origin: APP, "access-control-request-method": "PUT" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(APP);
    });

    it("a changed signature or host name is refused by storage", async () => {
      const { url } = upload.parts[0]!;
      // Small on purpose: storage refuses before reading the body. With 10 MB, Windows' WSL
      // port forwarding holds an early answer until the whole body is sent (a laptop quirk).
      const body = "x".repeat(1024);
      const forged = url.replace(/X-Amz-Signature=([0-9a-f])/, (_, c) => `X-Amz-Signature=${c === "0" ? "1" : "0"}`);
      expect((await fetch(forged, { method: "PUT", body })).status).toBe(403);
      // The host is signed: the same address under another name must not work
      const local = new URL(url);
      if (local.hostname === "localhost") {
        local.hostname = "127.0.0.1";
        expect((await fetch(local, { method: "PUT", body })).status).toBe(403);
      }
    });

    it("every part goes through, then the API joins them", async () => {
      for (const part of upload.parts) {
        const res = await fetch(part.url, { method: "PUT", body: bodyOf(part.partNumber, upload.partSizeBytes) });
        expect(res.status).toBe(200);
      }
      const done = await owner.post(`/uploads/${videoId}/complete`);
      expect(done.status).toBe(200);
      expect(((await done.json()) as { status: string }).status).toBe("uploaded");
    });

    it("after an abort (done by the server, inside), its signed addresses are dead", async () => {
      const other = await startUpload();
      // Abort is never public: the API's cleanup does it over the internal network.
      const s3 = new S3Client({
        endpoint: process.env.S3_ENDPOINT,
        region: process.env.S3_REGION ?? "us-east-1",
        credentials: { accessKeyId: process.env.S3_ACCESS_KEY!, secretAccessKey: process.env.S3_SECRET_KEY! },
        forcePathStyle: true,
      });
      const Key = `videos/${other.videoId}/original`;
      const { Uploads = [] } = await s3.send(new ListMultipartUploadsCommand({ Bucket: BUCKET, Prefix: Key }));
      expect(Uploads).toHaveLength(1);
      await s3.send(new AbortMultipartUploadCommand({ Bucket: BUCKET, Key, UploadId: Uploads[0]!.UploadId }));
      const res = await fetch(other.parts[0]!.url, { method: "PUT", body: "x".repeat(1024) }); // small: see above
      expect([403, 404]).toContain(res.status); // RustFS says 403; AWS says 404 NoSuchUpload
      s3.destroy();
    });
  });

  describe("the segment cache", () => {
    const viewer = owner;
    const media: Record<string, string[]> = {};
    let low = "", next = ""; // the two lowest qualities

    beforeAll(async () => {
      // Wait for the worker: 4 qualities of a 14-second video
      for (let waited = 0; ; waited += 3_000) {
        const { status } = (await (await owner.call(`/videos/${videoId}`)).json()) as { status: string };
        if (status === "ready") break;
        if (status === "failed" || waited > 280_000) throw new Error(`video ${status} after ${waited / 1000}s`);
        await sleep(3_000);
      }
      expect((await viewer.post(`/videos/${videoId}/play`)).status).toBe(204);
      const master = await (await viewer.call(`/videos/${videoId}/play/master.m3u8`)).text();
      const qualities = master.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("/")[0]!);
      [low, next] = qualities.toSorted((a, b) => parseInt(a) - parseInt(b));
      for (const quality of [low, next]) {
        const res = await viewer.call(`/videos/${videoId}/play/${quality}/index.m3u8`);
        media[quality] = segmentsOf(await res.text());
      }
    });

    it("first request goes to storage (MISS), the next ones don't (HIT)", async () => {
      const url = media[low]![0]!;
      const first = await fetch(url);
      const second = await fetch(url);
      expect([first.status, first.headers.get("x-cache-status")]).toEqual([200, "MISS"]);
      expect([second.status, second.headers.get("x-cache-status")]).toEqual([200, "HIT"]);
      expect(Buffer.from(await second.arrayBuffer())).toEqual(Buffer.from(await first.arrayBuffer()));
      expect(second.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(second.headers.get("access-control-allow-origin")).toBe("*");
    });

    it("40 viewers asking for the same new segment at once: storage is asked ONCE", async () => {
      const url = media[low]![1]!;
      const answers = await Promise.all(Array.from({ length: 40 }, () => fetch(url)));
      const statuses = answers.map((r) => r.headers.get("x-cache-status"));
      expect(answers.every((r) => r.status === 200)).toBe(true);
      expect(statuses.filter((s) => s === "MISS")).toHaveLength(1);
      expect(statuses.filter((s) => s === "HIT")).toHaveLength(39);
    });

    it("every output version has its own cache entry", async () => {
      // Same file name, other folder: must not be served from the first one's entry
      const a = media[low]![0]!;
      const b = media[next]![0]!;
      expect(a.split("/").at(-1)).toBe(b.split("/").at(-1));
      const res = await fetch(b);
      expect(res.headers.get("x-cache-status")).toBe("MISS");
      const [x, y] = await Promise.all([fetch(a).then((r) => r.arrayBuffer()), res.arrayBuffer()]);
      expect(Buffer.from(x).equals(Buffer.from(y))).toBe(false);
    });

    it("a byte range is answered from the cached copy", async () => {
      const res = await fetch(media[low]![0]!, { headers: { range: "bytes=0-187" } });
      expect([res.status, res.headers.get("content-length"), res.headers.get("x-cache-status")]).toEqual([206, "188", "HIT"]);
    });

    it("keys and playlists are personal: never cached, never shared", async () => {
      for (const path of [
        `/videos/${videoId}/play/master.m3u8`,
        `/videos/${videoId}/play/${low}/index.m3u8`, // not "240p": optional qualities may finish later
        `/videos/${videoId}/play/keys/0`,
      ]) {
        const res = await viewer.call(path);
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(res.headers.get("x-cache-status")).toBeNull();
      }
    });

    // ── Breaking things on purpose: only when asked, it stops containers ──
    describe.runIf(process.env.PROXY_DOCKER_TESTS === "1")("when a part of the system stops", () => {
      it("one API copy stops during playback: no viewer request fails", { timeout: 120_000 }, async () => {
        const failures: number[] = [];
        let requests = 0;
        let running = true;
        // A busy viewer, under both limits: nginx's 20 requests a second, the API's 40 keys a minute
        const watch = (async () => {
          for (let i = 0; running; i++) {
            const paths = [`/videos/${videoId}/play/${low}/index.m3u8`, `/videos/${videoId}`];
            if (i % 20 === 0) paths.push(`/videos/${videoId}/play/keys/0`);
            for (const path of paths) {
              const res = await viewer.call(path);
              requests++;
              if (res.status !== 200) failures.push(res.status);
            }
            await sleep(250); // about 10 requests a second: under nginx's 20 per address
          }
        })();
        await sleep(2_000);
        compose("stop api-a");
        await sleep(8_000);
        compose("start api-a");
        await sleep(15_000); // until it's healthy and nginx sends it traffic again
        running = false;
        await watch;
        expect(requests).toBeGreaterThan(80);
        expect(failures).toEqual([]);
      });

      it("storage stops: cached segments still play; uncached ones fail cleanly", { timeout: 120_000 }, async () => {
        const cached = media[low]![0]!;
        const uncached = media[next]!.at(-1)!;
        compose("stop storage");
        try {
          const hit = await fetch(cached);
          expect([hit.status, hit.headers.get("x-cache-status")]).toEqual([200, "HIT"]);
          expect([502, 504]).toContain((await fetch(uncached)).status);
        } finally {
          compose("start storage");
          await sleep(10_000);
        }
      });
    });
  });
});
