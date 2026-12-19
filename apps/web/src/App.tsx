/** App.tsx: are you signed in? Then show the page for this address. */
import { lazy, Suspense, useEffect, useState } from "react";
import { SignInPage } from "./account/SignInPage.js";
import { signOut, whoAmI, type Account } from "./account/api.js";
import { signedOut } from "./http.js";
import { UploadPage } from "./upload/UploadPage.js";

// The player is loaded only when someone watches, so the other pages stay small.
const WatchPage = lazy(() => import("./watch/WatchPage.js"));

// Two pages: "/" and "/watch/<videoId>". That doesn't need a router library yet.
const videoId = /^\/watch\/([^/]+)$/.exec(location.pathname)?.[1];

export function App() {
  const [account, setAccount] = useState<Account | "nobody" | "offline">();

  useEffect(() => {
    const stop = new AbortController();
    whoAmI(stop.signal).then(
      (me) => setAccount(me ?? "nobody"),
      () => stop.signal.aborted || setAccount("offline"),
    );
    // The login can end while the page is open: signed out elsewhere, or expired.
    const onSignedOut = () => setAccount("nobody");
    signedOut.addEventListener("change", onSignedOut);
    return () => {
      stop.abort();
      signedOut.removeEventListener("change", onSignedOut);
    };
  }, []);

  if (!account) return null;
  if (account === "offline") {
    return (
      <main>
        <p className="problem" role="alert">The server can't be reached.</p>
        <div className="actions"><button onClick={() => location.reload()}>Try again</button></div>
      </main>
    );
  }
  if (account === "nobody") return <SignInPage onSignedIn={setAccount} />;
  return (
    <>
      <nav className="account" aria-label="Account">
        <span className="name">{account.email}</span>
        <button onClick={() => void signOut().finally(() => location.assign("/"))}>Sign out</button>
      </nav>
      <Suspense>{videoId ? <WatchPage videoId={videoId} account={account} /> : <UploadPage />}</Suspense>
    </>
  );
}
