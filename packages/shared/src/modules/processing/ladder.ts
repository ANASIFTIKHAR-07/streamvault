/**
 * ladder.ts: which qualities do we make from a given original? Pure, no I/O.
 *
 *   1920x1080 → 240p 480p 720p 1080p        1280x720 → 240p 480p 720p
 *
 * NEVER UPSCALE: stretching 720p to 1080p adds size and work, but no detail.
 */
export type PlannedRendition = {
  quality: string;
  width: number;
  height: number;
  bitrateKbps: number;
  essential: boolean;
};

/** `long` and `short` side, so portrait phone videos work the same way. */
const LADDER = [
  { quality: "240p", long: 426, short: 240, bitrateKbps: 400, essential: false },
  { quality: "480p", long: 854, short: 480, bitrateKbps: 1200, essential: true },
  { quality: "720p", long: 1280, short: 720, bitrateKbps: 2800, essential: true },
  { quality: "1080p", long: 1920, short: 1080, bitrateKbps: 5000, essential: false },
] as const;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2); // H.264 needs even sizes

export function planRenditions(width: number, height: number): PlannedRendition[] {
  const long = Math.max(width, height);
  const short = Math.min(width, height);

  // A quality fits if the original fills its box in at least one direction. A cinema
  // video (1920x800) is 1080p material although it's only 800 high. The 2% allows for
  // sizes like 1916x1076.
  const fits = LADDER.filter((r) => long >= r.long * 0.98 || short >= r.short * 0.98);
  const chosen = fits.length > 0 ? fits : [LADDER[0]]; // tiny videos still get one version
  const hasEssential = chosen.some((r) => r.essential);

  return chosen.map((r) => {
    const scale = Math.min(r.long / long, r.short / short, 1);
    return {
      quality: r.quality,
      width: even(width * scale),
      height: even(height * scale),
      bitrateKbps: r.bitrateKbps,
      essential: hasEssential ? r.essential : true,
    };
  });
}
