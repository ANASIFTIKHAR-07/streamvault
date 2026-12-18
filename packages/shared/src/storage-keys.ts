/** storage-keys.ts: where files live. Calculated from ids, never stored (data-model.md, 1). */
export const originalKey = (videoId: string) => `videos/${videoId}/original`;
export const renditionKey = (videoId: string, quality: string) =>
  `videos/${videoId}/renditions/${quality}.mp4`;
