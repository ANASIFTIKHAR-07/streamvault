/**
 * saved.ts: remember unfinished uploads in the browser, so a refresh or a crash
 * doesn't lose them.
 *
 * Only the id and a "fingerprint" of the file are saved. A web page may not reopen a
 * file by itself, so the user picks it again and we recognise it by name, size and
 * last-modified time. (Not a hash: reading 8 GB just to recognise it takes minutes.)
 */
export type SavedUpload = { videoId: string; name: string; size: number; lastModified: number };

type FileIdentity = Pick<File, "name" | "size" | "lastModified">;

const KEY = "streamvault.unfinished-uploads";

export function listSaved(): SavedUpload[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? (value as SavedUpload[]) : [];
  } catch {
    return []; // storage blocked or damaged: resuming after a refresh won't work, uploading will
  }
}

function write(uploads: SavedUpload[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(uploads));
  } catch {
    // Same as above: not worth stopping an upload for.
  }
}

export function saveUpload(videoId: string, file: FileIdentity): void {
  const { name, size, lastModified } = file;
  write([...listSaved(), { videoId, name, size, lastModified }]);
}

export function forgetUpload(videoId: string): void {
  write(listSaved().filter((u) => u.videoId !== videoId));
}

export function findSaved(file: FileIdentity): SavedUpload | undefined {
  return listSaved().find(
    (u) => u.name === file.name && u.size === file.size && u.lastModified === file.lastModified,
  );
}
