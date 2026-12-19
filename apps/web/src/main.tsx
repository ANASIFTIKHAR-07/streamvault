import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { UploadPage } from "./upload/UploadPage.js";
import "./styles.css";

// The player is loaded only when someone watches, so the upload page stays small.
const WatchPage = lazy(() => import("./watch/WatchPage.js"));

// Two pages: "/" and "/watch/<videoId>". That doesn't need a router library yet.
const videoId = /^\/watch\/([^/]+)$/.exec(location.pathname)?.[1];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense>{videoId ? <WatchPage videoId={videoId} /> : <UploadPage />}</Suspense>
  </StrictMode>,
);
