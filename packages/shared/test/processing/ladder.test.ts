import { describe, expect, it } from "vitest";
import { planRenditions } from "../../src/modules/processing/ladder.js";

const sizes = (w: number, h: number) =>
  planRenditions(w, h).map((r) => `${r.quality} ${r.width}x${r.height}${r.essential ? " *" : ""}`);

describe("which qualities we make (* = essential)", () => {
  it("makes all four from 1080p and from 4K", () => {
    const all = ["240p 426x240", "480p 854x480 *", "720p 1280x720 *", "1080p 1920x1080"];
    expect(sizes(1920, 1080)).toEqual(all);
    expect(sizes(3840, 2160)).toEqual(all);
  });
  it("never upscales", () => {
    expect(sizes(1280, 720)).toEqual(["240p 426x240", "480p 854x480 *", "720p 1280x720 *"]);
  });
  it("keeps portrait videos portrait", () => {
    expect(sizes(1080, 1920).at(-1)).toBe("1080p 1080x1920");
  });
  it("keeps the shape of a cinema video", () => {
    expect(sizes(1920, 800)).toEqual(["240p 426x178", "480p 854x356 *", "720p 1280x534 *", "1080p 1920x800"]);
  });
  it("makes one essential version of tiny videos, with even sizes", () => {
    expect(sizes(161, 121)).toEqual(["240p 162x122 *"]);
    expect(sizes(426, 240)).toEqual(["240p 426x240 *"]);
  });
});
