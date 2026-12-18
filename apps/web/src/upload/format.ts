/** format.ts: turning numbers and error codes into words. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return "less than a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const TYPES: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  webm: "video/webm",
  avi: "video/x-msvideo",
};

/** Browsers don't know every video type (.mkv is often blank), so fall back to the name. */
export function videoType(file: File): string | undefined {
  if (file.type.startsWith("video/")) return file.type;
  return TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
}

const ERRORS: Record<string, string> = {
  file_too_large: "This file is over the size limit. Export a smaller version and try again.",
  invalid_request: "The server didn't accept these details. Check the title and the file.",
  upload_closed: "This upload expired. Start it again from the beginning.",
  upload_lost: "The uploaded data is no longer in storage. Start again from the beginning.",
  not_found: "The server doesn't know this upload any more. Start again from the beginning.",
  size_mismatch: "The uploaded data didn't match the file, so it was removed. Start again.",
  file_changed: "The file was changed, moved or deleted. Choose it again.",
  storage_refused: "Storage keeps refusing the data. Nothing is lost; try again later.",
};

export const errorText = (code = ""): string =>
  ERRORS[code] ?? "Something went wrong. Nothing is lost; choose the file again to continue.";
