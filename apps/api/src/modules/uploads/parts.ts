/**
 * parts.ts: the arithmetic of splitting a file into parts. Pure, no I/O.
 *
 *   25 MB file, 10 MB parts  →  [10 MB] [10 MB] [5 MB]     (part numbers start at 1)
 */
export type StoredPart = { partNumber: number; sizeBytes: number; etag: string };

export function countParts(fileBytes: number, partBytes: number): number {
  return Math.ceil(fileBytes / partBytes);
}

/** Exact size part `partNumber` must have. Only the last one may be smaller. */
export function expectedPartSize(fileBytes: number, partBytes: number, partNumber: number): number {
  return Math.min(partBytes, fileBytes - (partNumber - 1) * partBytes);
}

/**
 * Compare what storage really holds with what the declared size requires.
 *
 *   missing:   not arrived yet. Normal; the client can still send them.
 *   wrongSize: should be impossible (URLs are locked to a size), so if it happens
 *              the upload can't be trusted.
 */
export function checkParts(
  stored: StoredPart[],
  fileBytes: number,
  partBytes: number,
): { missing: number[]; wrongSize: number[] } {
  const total = countParts(fileBytes, partBytes);
  const arrived = new Set(stored.map((p) => p.partNumber));
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !arrived.has(n));
  const wrongSize = stored
    .filter(
      (p) =>
        p.partNumber > total ||
        p.sizeBytes !== expectedPartSize(fileBytes, partBytes, p.partNumber),
    )
    .map((p) => p.partNumber);
  return { missing, wrongSize };
}
