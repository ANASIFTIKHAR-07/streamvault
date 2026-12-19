/** UNIT tests: sorting FFmpeg's errors and reading ffprobe's answer. */
import { describe, expect, it } from "vitest";
import { classify, measureBitrate, parsePlaylist, parseProbe } from "../src/media.js";

describe("classify", () => {
  it.each([
    ["moov atom not found\nx: Invalid data found when processing input", true],
    ["[in] Format not on whitelist 'mov'", true],
    ["Error opening input: Server returned 5XX Server Error reply", false],
    ["Connection reset by peer\nInvalid data found when processing input", false],
    ["av_interleaved_write_frame(): No space left on device", false],
    ["something we have never seen", false],
    ["", false],
  ])("%j → permanent: %s", (stderr, permanent) => {
    expect(classify(stderr).permanent).toBe(permanent);
  });

  it("never repeats a signed URL", () => {
    const message = classify("https://s3/videos/1?X-Amz-Signature=secret: Connection refused").message;
    expect(message).not.toContain("secret");
  });
});

describe("parseProbe", () => {
  const video = { codec_type: "video", width: 1920, height: 1080 };
  const format = { duration: "12.5" };

  it("reads size and duration", () => {
    expect(parseProbe({ format, streams: [video] })).toEqual({ durationMs: 12_500, width: 1920, height: 1080 });
  });
  it("turns a phone video the right way up", () => {
    const streams = [{ ...video, side_data_list: [{ rotation: -90 }] }];
    expect(parseProbe({ format, streams })).toMatchObject({ width: 1080, height: 1920 });
  });
  it("corrects pixels that aren't square", () => {
    const streams = [{ ...video, width: 1440, sample_aspect_ratio: "4:3" }];
    expect(parseProbe({ format, streams })).toMatchObject({ width: 1920, height: 1080 });
  });
  it("accepts an unknown duration", () => {
    expect(parseProbe({ format: {}, streams: [video] }).durationMs).toBeNull();
  });
  it("refuses music with cover art", () => {
    const streams = [{ codec_type: "audio" }, { ...video, disposition: { attached_pic: 1 } }];
    expect(() => parseProbe({ format, streams })).toThrow("contains no video");
  });
});

describe("playlists", () => {
  it("reads the segments", () => {
    const text = "#EXTM3U\r\n#EXT-X-TARGETDURATION:6\r\n#EXTINF:6.000000,\r\nseg_00000.ts\r\n#EXTINF:1.5,\r\nseg_00001.ts\r\n#EXT-X-ENDLIST\r\n";
    expect(parsePlaylist(text)).toEqual([{ name: "seg_00000.ts", seconds: 6 }, { name: "seg_00001.ts", seconds: 1.5 }]);
  });
  it("finds the peak, ignoring a tiny last segment", () => {
    const segments = [{ seconds: 6, bytes: 600 }, { seconds: 6, bytes: 1200 }, { seconds: 0.1, bytes: 100 }];
    expect(measureBitrate(segments)).toEqual({ averageBps: 1257, peakBps: 1600 });
  });
  it("works for a video shorter than one segment", () => {
    expect(measureBitrate([{ seconds: 2, bytes: 250 }])).toEqual({ averageBps: 1000, peakBps: 1000 });
  });
});
