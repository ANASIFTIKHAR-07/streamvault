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

/**
 * The words of one piece of audio, as the speech service returned them (Module 6).
 * Kept so the lines and chunks can be rebuilt, or a failed job resumed, WITHOUT paying
 * for transcription again. The piece's times are in the name: other piece sizes, other files.
 */
export const transcriptPieceKey = (videoId: string, language: string, fromMs: number, toMs: number) =>
  `videos/${videoId}/transcript/${language}/${fromMs}-${toMs}.json`;

/** One still frame for the library's cards. Private: only the API hands it out. */
export const thumbnailKey = (videoId: string) => `videos/${videoId}/thumbnail.jpg`;
