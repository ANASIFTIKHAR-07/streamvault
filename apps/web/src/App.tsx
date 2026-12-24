/**
 * App.tsx: are you signed in? Then show the page for this address.
 *
 *   /                  signed in: your library       signed out: what StreamVault is
 *   /signin            sign in or create an account
 *   /watch/<videoId>   the player (signed out: sign in first, then come back)
 *
 * Few enough pages that a router library isn't needed yet.
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { SignInPage } from "./account/SignInPage.js";
import { whoAmI, type Account } from "./account/api.js";
import { signedOut } from "./http.js";
import { Landing } from "./landing/Landing.js";
import { Library } from "./library/Library.js";
import { Shell } from "./ui/Shell.js";

// The player is loaded only when someone watches, so the other pages stay small.
const WatchPage = lazy(() => import("./watch/WatchPage.js"));

const path = location.pathname;
const videoId = /^\/watch\/([^/]+)$/.exec(path)?.[1];

export function App() {
  const [account, setAccount] = useState<Account | "nobody" | "offline">();

  useEffect(() => {
    const stop = new AbortController();
    whoAmI(stop.signal).then(
      (me) => setAccount(me ?? "nobody"),
      () => stop.signal.aborted || setAccount("offline"),
    );
    // The login can end while the page is open: signed out elsewhere, or a guest expired.
    const onSignedOut = () => setAccount("nobody");
    signedOut.addEventListener("change", onSignedOut);
    return () => {
      stop.abort();
      signedOut.removeEventListener("change", onSignedOut);
    };
  }, []);

  useEffect(() => {
    document.title = videoId ? "StreamVault" : account && typeof account === "object" ? "StreamVault: Library" : "StreamVault";
  }, [account]);

  if (!account) return null;
  if (account === "offline") {
    return (
      <main className="center-message">
        <h1>The server can't be reached</h1>
        <p className="quiet">Check your connection, then try again.</p>
        <div className="actions" style={{ justifyContent: "center" }}>
          <button className="primary" onClick={() => location.reload()}>Try again</button>
        </div>
      </main>
    );
  }
  if (account === "nobody") {
    if (path === "/" ) return <Landing />;
    // After signing in, come back to the video that was asked for.
    return <SignInPage onSignedIn={() => location.assign(videoId ? path : "/")} />;
  }
  if (path === "/signin") {
    location.replace("/");
    return null;
  }
  return (
    <Shell account={account} current={videoId ? undefined : "library"}>
      <Suspense>{videoId ? <WatchPage videoId={videoId} account={account} /> : <Library account={account} />}</Suspense>
    </Shell>
  );
}
