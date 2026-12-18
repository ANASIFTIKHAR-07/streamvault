/**
 * media.ts: everything that runs FFmpeg or ffprobe. No database, no queue.
 *
 * SECURITY: the input comes from strangers. Some "videos" are really playlists that
 * tell FFmpeg to open other URLs, including ones inside our network. So we allow only
 * real container formats, and only the protocols we need.
 */
import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

const INPUT_FORMATS = "mov,matroska,avi,mpegts,mpeg,flv"; // mov = mp4/m4v, matroska = mkv/webm
const MAX_SIDE = 8192;

/** `permanent`: trying again can't help, because the file itself is the problem. */
export class MediaError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
  }
}

// ── Sorting errors ──────────────────────────────────────────────────────────────

// Checked first: a broken connection can ALSO cause "invalid data" messages.
const TEMPORARY =
  /connection|timed out|timeout|i\/o error|input\/output error|end of file|network|server returned|http error|no space left|cannot allocate memory|resource temporarily/i;
const PERMANENT =
  /invalid data found|moov atom not found|format not on whitelist|format not in whitelist|not whitelisted|whitelist|could not find codec|unsupported codec|decoder .* not found|does not contain any stream|matches no streams/i;

/** Turn FFmpeg's output into: retry, or give up? Unknown errors retry (with a limit). */
export function classify(stderr: string): MediaError {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!TEMPORARY.test(stderr) && PERMANENT.test(stderr)) {
    return new MediaError("This file is damaged or isn't a supported video.", true);
  }
  // Signed URLs are passwords: they must never end up in the database or the logs.
  const last = (lines.at(-1) ?? "unknown error").replace(/https?:\/\/\S+/g, "<storage>");
  return new MediaError(`FFmpeg: ${last.slice(0, 300)}`, false);
}

// ── Running a program ───────────────────────────────────────────────────────────

type RunOptions = {
  signal: AbortSignal;
  /** Stop if nothing is reported for this long: a stuck process never exits by itself. */
  silenceMs: number;
  onStdout: (text: string, stillAlive: () => void) => void;
};

function run(program: string, args: string[], options: RunOptions): Promise<void> {
  const { signal, silenceMs, onStdout } = options;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let stuck = false;
    const kill = () => child.kill("SIGKILL");
    const onSilence = () => {
      stuck = true;
      kill();
    };
    let timer = setTimeout(onSilence, silenceMs);
    const stillAlive = () => {
      clearTimeout(timer);
      timer = setTimeout(onSilence, silenceMs);
    };
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
    };

    signal.addEventListener("abort", kill);
    child.stdout.setEncoding("utf8").on("data", (t: string) => onStdout(t, stillAlive));
    // Keep only the end: a damaged file can print an error for every single frame.
    child.stderr.setEncoding("utf8").on("data", (t: string) => (stderr = (stderr + t).slice(-8_000)));
    child.on("error", (err) => (done(), reject(err))); // e.g. FFmpeg isn't installed
    child.on("close", (code) => {
      done();
      if (signal.aborted) reject(signal.reason);
      else if (stuck) reject(new MediaError(`${program} got stuck`, false));
      else if (code !== 0) reject(classify(stderr));
      else resolve();
    });
  });
}

// ── ffprobe: what is this file? ─────────────────────────────────────────────────

export type MediaInfo = { durationMs: number | null; width: number; height: number };

type ProbeOutput = {
  format?: { duration?: string };
  streams?: {
    codec_type?: string;
    width?: number;
    height?: number;
    sample_aspect_ratio?: string;
    disposition?: { attached_pic?: number };
    side_data_list?: { rotation?: number }[];
  }[];
};

/** Reads only the headers, so it takes about a second even for an 8 GB file. */
export async function probe(input: string, signal: AbortSignal): Promise<MediaInfo> {
  let json = "";
  await run(
    "ffprobe",
    ["-v", "error", "-of", "json", "-show_format", "-show_streams", ...inputRules(input), "-i", input],
    { signal, silenceMs: 60_000, onStdout: (text) => (json += text) },
  );
  return parseProbe(JSON.parse(json) as ProbeOutput);
}

export function parseProbe({ format, streams = [] }: ProbeOutput): MediaInfo {
  // An MP3 with cover art also has a "video" stream: the picture.
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new MediaError("This file contains no video.", true);

  // Some cameras store pixels that aren't square; what counts is the displayed shape.
  const [num = 1, den = 1] = (video.sample_aspect_ratio ?? "1:1").split(":").map(Number);
  let width = num > 0 && den > 0 ? Math.round((video.width * num) / den) : video.width;
  let height = video.height;
  // Phones store portrait video lying on its side, plus a note saying "rotate me".
  const rotation = video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  if (Math.max(width, height) > MAX_SIDE) {
    throw new MediaError(`This video is too large: ${width}x${height} pixels.`, true);
  }

  const seconds = Number(format?.duration); // missing in some recordings made by browsers
  return { durationMs: seconds > 0 ? Math.round(seconds * 1000) : null, width, height };
}

/** Read from storage over HTTP, so an 8 GB original never has to fit on our disk. */
function inputRules(input: string): string[] {
  if (!/^https?:/.test(input)) return ["-protocol_whitelist", "file"];
  return [
    ...["-protocol_whitelist", "http,https,tcp,tls", "-format_whitelist", INPUT_FORMATS],
    ...["-rw_timeout", "30000000", "-reconnect", "1", "-reconnect_on_network_error", "1"],
    ...["-reconnect_delay_max", "10"],
  ];
}

// ── FFmpeg: make one rendition ──────────────────────────────────────────────────

export type TranscodeOptions = {
  input: string;
  output: string;
  width: number;
  height: number;
  bitrateKbps: number;
  durationMs: number | null;
  threads: number;
  signal: AbortSignal;
  onProgress: (percent: number) => void;
};

export async function transcode(o: TranscodeOptions): Promise<{ sizeBytes: number }> {
  const threads = ["-threads", String(o.threads)];
  await run(
    "ffmpeg",
    [
      ...["-hide_banner", "-nostdin", "-v", "error", "-nostats", "-progress", "pipe:1"],
      ...threads,
      ...inputRules(o.input),
      ...["-i", o.input],
      // First real video stream (V skips cover art), first audio stream if there is one
      ...["-map", "0:V:0", "-map", "0:a:0?"],
      // Phones write the GPS position into the file. Viewers must not get that.
      ...["-map_metadata", "-1", "-map_chapters", "-1"],
      ...["-vf", `scale=${o.width}:${o.height},setsar=1,format=yuv420p`],
      ...["-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", ...threads],
      // Aim for constant quality, but never above the bitrate this quality may use
      ...["-crf", "23", "-maxrate", `${o.bitrateKbps}k`, "-bufsize", `${o.bitrateKbps * 2}k`],
      // A keyframe exactly every 2 seconds in EVERY quality. Module 4 can then cut all
      // of them at the same points, so the player can switch without re-encoding.
      ...["-force_key_frames", "expr:gte(t,n_forced*2)", "-sc_threshold", "0"],
      ...["-c:a", "aac", "-b:a", "128k", "-ac", "2"],
      ...["-movflags", "+faststart", "-y", o.output], // index at the front: plays at once
    ],
    { signal: o.signal, silenceMs: 120_000, onStdout: progressReader(o) },
  );
  await assertComplete(o);
  return { sizeBytes: (await stat(o.output)).size };
}

/** FFmpeg prints "out_time_us=12340000" as it goes. Only real movement counts as alive. */
function progressReader({ durationMs, onProgress }: TranscodeOptions): RunOptions["onStdout"] {
  let furthest = -1;
  return (text, stillAlive) => {
    for (const [, value] of text.matchAll(/out_time_us=(\d+)/g)) {
      const ms = Number(value) / 1000;
      if (ms <= furthest) continue;
      furthest = ms;
      stillAlive();
      // 99 at most: it's 100 only when the file is safely in storage.
      if (durationMs) onProgress(Math.min(99, Math.floor((ms / durationMs) * 100)));
    }
  };
}

/**
 * FFmpeg can stop early and still report success, when the connection drops or the
 * file is cut off. So compare the length of the result with the original.
 */
async function assertComplete(o: TranscodeOptions): Promise<void> {
  const { durationMs } = await probe(o.output, o.signal);
  if (!o.durationMs) return;
  const missing = o.durationMs - (durationMs ?? 0);
  if (missing > Math.max(2_000, o.durationMs * 0.02)) {
    const seconds = (ms: number) => Math.round(ms / 1000);
    throw new MediaError(
      `Only ${seconds(durationMs ?? 0)} of ${seconds(o.durationMs)} seconds could be read.`,
      false, // might be the connection; if it's the file, the attempt limit ends it
    );
  }
}
