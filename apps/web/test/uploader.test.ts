/**
 * UNIT tests: the upload engine against a fake server, with failures on purpose.
 * The fake keeps real part contents, so we can check the final bytes.
 */
import { describe, expect, it } from "vitest";
import { PermanentError, StorageRefusedError, TemporaryError } from "../src/http.js";
import { type NewUpload, type UploadApi } from "../src/upload/api.js";
import { Uploader, backoffMs, type Snapshot } from "../src/upload/uploader.js";

const PART = 10;
const CONTENT = "abcdefghijKLMNOPQRSTuvwxyzABCD01234"; // 35 bytes → 4 parts (10+10+10+5)
const file = new Blob([CONTENT]);
const details: NewUpload = {
  title: "t",
  filename: "f.mp4",
  contentType: "video/mp4",
  sizeBytes: file.size,
};

class FakeServer implements UploadApi {
  status = "uploading";
  parts = new Map<number, string>();
  puts: number[] = [];
  starts = 0;
  completes = 0;
  inFlight = 0;
  maxInFlight = 0;
  /** Runs before each call; throw to simulate a failure. */
  before: (call: string, partNumber?: number) => void | Promise<void> = () => {};

  async start() {
    await this.before("start");
    this.starts++;
    return { videoId: "v1", partSizeBytes: PART, totalParts: 4 };
  }
  async progress() {
    await this.before("progress");
    return {
      videoId: "v1",
      partSizeBytes: PART,
      totalParts: 4,
      status: this.status,
      uploadedParts: [...this.parts.keys()],
    };
  }
  async signPart(_id: string, partNumber: number) {
    await this.before("sign", partNumber);
    return { partNumber, sizeBytes: 0, url: String(partNumber) };
  }
  async putPart(url: string, body: Blob, onProgress: (n: number) => void, signal: AbortSignal) {
    const n = Number(url);
    this.puts.push(n);
    this.maxInFlight = Math.max(this.maxInFlight, ++this.inFlight);
    try {
      onProgress(body.size / 2);
      await new Promise((r) => setTimeout(r, 1));
      await this.before("put", n);
      signal.throwIfAborted();
      this.parts.set(n, await body.text());
    } finally {
      this.inFlight--;
    }
  }
  async complete() {
    await this.before("complete");
    this.completes++;
    if (this.parts.size < 4) throw new PermanentError("parts_missing");
    this.status = "uploaded";
  }
  get result() {
    return [1, 2, 3, 4].map((n) => this.parts.get(n)).join("");
  }
}

function setup(overrides: Partial<ConstructorParameters<typeof Uploader>[0]> = {}) {
  const server = new FakeServer();
  const history: Snapshot[] = [];
  const uploader = new Uploader({
    file,
    details,
    api: server,
    onChange: (s) => history.push(s),
    wait: async (_attempt, signal) => signal.throwIfAborted(),
    ...overrides,
  });
  return { server, uploader, history, last: () => history.at(-1)! };
}

describe("uploading", () => {
  it("sends every part once, at most 4 at a time, and the bytes are identical", async () => {
    const { server, uploader, last } = setup();
    await uploader.start();
    expect(last()).toMatchObject({ state: "done", sentBytes: file.size, reconnecting: false });
    expect(server.result).toBe(CONTENT);
    expect(server.puts.toSorted()).toEqual([1, 2, 3, 4]);
    expect(server.maxInFlight).toBeLessThanOrEqual(4);
  });

  it("continues an earlier upload with only the missing parts", async () => {
    const { server, uploader } = setup({ videoId: "v1" });
    server.parts.set(1, CONTENT.slice(0, 10)).set(3, CONTENT.slice(20, 30));
    await uploader.start();
    expect(server.starts).toBe(0);
    expect(server.puts.toSorted()).toEqual([2, 4]);
    expect(server.result).toBe(CONTENT);
  });
});

describe("a lost connection", () => {
  it("retries every kind of request until it's back, then finishes", async () => {
    const { server, uploader, history, last } = setup();
    const failures = new Map<string, number>();
    server.before = (call, part) => {
      const key = `${call}${part ?? ""}`;
      const count = failures.get(key) ?? 0;
      failures.set(key, count + 1);
      if (count < 3) throw new TemporaryError("offline");
    };
    await uploader.start();
    expect(history.some((s) => s.reconnecting)).toBe(true);
    expect(last()).toMatchObject({ state: "done", reconnecting: false });
    expect(server.result).toBe(CONTENT);
  });

  it("treats a lost answer to 'complete' as success after resuming", async () => {
    const { server, uploader, last } = setup({ videoId: "v1" });
    server.status = "uploaded"; // the server finished; we never heard
    await uploader.start();
    expect(server.puts).toEqual([]);
    expect(last()).toMatchObject({ state: "done", sentBytes: file.size });
  });

  it("fills the gaps when the server says parts are missing", async () => {
    const { server, uploader, last } = setup();
    let lost = false;
    server.before = (call) => {
      if (call === "complete" && !lost) {
        lost = true;
        server.parts.delete(2);
      }
    };
    await uploader.start();
    expect(server.puts.toSorted()).toEqual([1, 2, 2, 3, 4]);
    expect(last().state).toBe("done");
    expect(server.result).toBe(CONTENT);
  });
});

describe("pause and resume", () => {
  it("pausing stops the sending; resuming asks the server and finishes", async () => {
    const { server, uploader, last } = setup();
    server.before = (call, part) => {
      if (call === "put" && part === 2) uploader.pause();
    };
    await uploader.start();
    expect(last().state).toBe("paused");
    expect(last().activeParts.size).toBe(0);
    expect(server.completes).toBe(0);
    const storedAtPause = [...server.parts.keys()];

    server.before = () => {};
    server.puts = [];
    await uploader.start();
    expect(last().state).toBe("done");
    expect(server.starts).toBe(1); // still the same upload
    for (const n of storedAtPause) expect(server.puts).not.toContain(n);
    expect(server.result).toBe(CONTENT);
  });

  it("pausing and resuming at once doesn't let the old run report a failure", async () => {
    const { server, uploader, history } = setup();
    let second: Promise<void> | undefined;
    server.before = (call, part) => {
      if (call === "put" && part === 2 && !second) {
        uploader.pause();
        second = uploader.start();
      }
    };
    await uploader.start();
    await second;
    expect(history.at(-1)!.state).toBe("done");
    expect(history.some((s) => s.state === "failed")).toBe(false);
    expect(server.completes).toBe(1);
  });

  it("can pause while waiting for the connection", async () => {
    const { server, uploader, last } = setup();
    let tries = 0;
    server.before = (call) => {
      if (call !== "put") return;
      if (++tries === 10) uploader.pause();
      throw new TemporaryError("offline");
    };
    await uploader.start();
    expect(last()).toMatchObject({ state: "paused", reconnecting: false });
  });
});

describe("failures that retrying can't fix", () => {
  it("stops when the server refuses the file", async () => {
    const { server, uploader, last } = setup();
    server.before = () => {
      throw new PermanentError("file_too_large");
    };
    await uploader.start();
    expect(last()).toMatchObject({ state: "failed", errorCode: "file_too_large" });
  });

  it("stops when the upload expired", async () => {
    const { server, uploader, last } = setup({ videoId: "v1" });
    server.status = "expired";
    await uploader.start();
    expect(last()).toMatchObject({ state: "failed", errorCode: "upload_closed" });
  });

  it("gives a refused part a few new URLs, then stops", async () => {
    const { server, uploader, last } = setup();
    server.before = (call, part) => {
      if (call === "put" && part === 3) throw new StorageRefusedError("403");
    };
    await uploader.start();
    expect(server.puts.filter((n) => n === 3)).toHaveLength(5);
    expect(last()).toMatchObject({ state: "failed", errorCode: "storage_refused" });
  });

  it("stops when the file was changed or removed, instead of retrying forever", async () => {
    const gone = {
      size: 35,
      slice: () => ({ size: 10, slice: () => ({ arrayBuffer: () => Promise.reject(new Error()) }) }),
    } as unknown as Blob;
    const { uploader, last } = setup({ file: gone });
    await uploader.start();
    expect(last()).toMatchObject({ state: "failed", errorCode: "file_changed" });
  });
});

it("backoff doubles, stays under 30 seconds and is spread out", () => {
  expect([1, 2, 3, 10].map((n) => backoffMs(n, 1))).toEqual([1000, 2000, 4000, 30_000]);
  expect(backoffMs(3, 0)).toBe(2000);
});
