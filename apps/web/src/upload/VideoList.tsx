/** VideoList.tsx: the newest videos, each with a link to watch it. */
import { useEffect, useState } from "react";
import { listVideos, type VideoSummary } from "./api.js";

const STATUS: Record<string, string> = {
  uploading: "Uploading",
  uploaded: "Waiting",
  processing: "Processing",
  ready: "Ready",
  failed: "Failed",
};

export function VideoList() {
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    listVideos(stop.signal).then(setVideos, () => {}); // the page is useful without the list
    return () => stop.abort();
  }, []);
  if (videos.length === 0) return null;
  return (
    <section className="videos">
      <h2>Videos</h2>
      <ul>
        {videos.map((v) => (
          <li key={v.videoId}>
            {v.status === "uploading" ? (
              <span className="name">{v.title}</span>
            ) : (
              <a className="name" href={`/watch/${v.videoId}`}>{v.title}</a>
            )}
            <span className="quiet">{v.role === "viewer" ? "Shared with you" : (STATUS[v.status] ?? v.status)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
