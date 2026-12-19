/** storage-keys.ts: where files live. Calculated from ids, never stored (data-model.md, 1). */
export const originalKey = (videoId: string) => `videos/${videoId}/original`;

/** All outputs of one quality, also those of attempts that failed. */
export const hlsFolder = (videoId: string, quality: string) => `videos/${videoId}/hls/${quality}/`;

/**
 * Every attempt writes to its OWN folder, so a file at a given address never changes.
 * That's what makes it safe to tell browsers and CDNs "keep this for a year".
 */
export const hlsOutputFolder = (videoId: string, quality: string, outputId: string) =>
  `${hlsFolder(videoId, quality)}${outputId}/`;
