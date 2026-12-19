/**
 * Watermark.tsx: the viewer's identity over the picture, so a leaked recording shows who
 * made it. It jumps around, because a fixed one could simply be cropped away.
 *
 * Honest limit: this is drawn by the browser, so someone who knows developer tools can
 * remove it. Only burning it into every viewer's own copy would prevent that, at the
 * price of encoding each video once per viewer. See the threat model.
 */
import { useEffect, useState } from "react";

const MOVE_MS = 12_000;
/** In percent of the picture. Not in the corners, where it's easiest to crop. */
const somewhere = () => ({ left: `${5 + Math.random() * 55}%`, top: `${10 + Math.random() * 70}%` });

export function Watermark({ text }: { text: string }) {
  const [place, setPlace] = useState(somewhere);
  useEffect(() => {
    const timer = setInterval(() => setPlace(somewhere()), MOVE_MS);
    return () => clearInterval(timer);
  }, []);
  return <span className="watermark" style={place} aria-hidden="true">{text}</span>;
}
