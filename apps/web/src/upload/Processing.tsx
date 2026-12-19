/** Processing.tsx: after the upload, show how far each quality is. */
import { useEffect, useState } from "react";
import { PermanentError } from "../http.js";
import { getVideoStatus, type VideoStatus } from "./api.js";

const POLL_MS = 2_000;

/** Ask every 2 seconds until nothing can change any more. Undefined: no answer yet. */
export function useVideoStatus(videoId: string): VideoStatus | "missing" | undefined {
  const [video, setVideo] = useState<VideoStatus | "missing">();
  useEffect(() => {
    const stop = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await getVideoStatus(videoId, stop.signal);
        setVideo(next);
        const busy = next.renditions.some((r) => r.status === "pending" || r.status === "processing");
        if (next.status === "failed" || (next.status === "ready" && !busy)) return;
      } catch (err) {
        if (stop.signal.aborted) return;
        if (err instanceof PermanentError) return setVideo("missing");
        // otherwise a hiccup: just ask again
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [videoId]);
  return video;
}

function summary(video: VideoStatus | undefined): string {
  switch (video?.status) {
    case "processing":
      return "Preparing your video. You can close this page; it continues without you.";
    case "ready":
      return video.renditions.some((r) => r.status === "pending" || r.status === "processing")
        ? "Ready to watch. The remaining qualities are still being made."
        : "Ready to watch.";
    case "failed":
      return `This video can't be processed. ${video.failureReason ?? ""}`;
    default:
      return "Waiting to be checked…";
  }
}

const LABEL = { pending: "Waiting", processing: "", ready: "Ready", failed: "Failed" } as const;

/** After an upload: look up the video by its id. */
export function ProcessingOf({ videoId }: { videoId: string }) {
  const video = useVideoStatus(videoId);
  return <Processing video={video === "missing" ? undefined : video} />;
}

export function Processing({ video }: { video: VideoStatus | undefined }) {
  return (
    <section className="processing" aria-label="Processing">
      <h2>Processing</h2>
      <p role={video?.status === "failed" ? "alert" : "status"} className={video?.status === "failed" ? "problem" : ""}>
        {summary(video)}
      </p>
      {video?.status === "ready" && (
        <p>
          <a className="button primary" href={`/watch/${video.videoId}`}>Watch it</a>
        </p>
      )}
      <ul>
        {video?.renditions.map((r) => (
          <li key={r.quality}>
            <span className="name">{r.quality}</span>
            <span className="bar">
              <span style={{ width: `${r.progressPercent}%` }} />
            </span>
            <span className="quiet">{LABEL[r.status] || `${r.progressPercent}%`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
