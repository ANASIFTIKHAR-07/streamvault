/** Sharing.tsx: the owner decides who may watch. */
import { useEffect, useState, type FormEvent } from "react";
import { PermanentError } from "../http.js";
import { addViewer, listViewers, removeViewer, type Viewer } from "./api.js";

const PROBLEMS: Record<string, string> = {
  no_such_account: "Nobody has an account with this email yet. Ask them to create one first.",
  already_owner: "This is your own video, so you can already watch it.",
  invalid_email: "That doesn't look like an email address.",
};

export function Sharing({ videoId }: { videoId: string }) {
  const [viewers, setViewers] = useState<Viewer[]>();
  const [problem, setProblem] = useState<string>();

  useEffect(() => void listViewers(videoId).then(setViewers, () => setViewers([])), [videoId]);

  async function change(action: () => Promise<unknown>) {
    setProblem(undefined);
    try {
      await action();
      setViewers(await listViewers(videoId));
      return true;
    } catch (err) {
      const known = err instanceof PermanentError ? PROBLEMS[err.code] : undefined;
      setProblem(known ?? "That didn't work. Try again in a moment.");
      return false;
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = String(new FormData(form).get("email"));
    if (await change(() => addViewer(videoId, email))) form.reset();
  }

  return (
    <>
      <p className="quiet">Only you and the people below can watch. Having the link isn't enough.</p>
      <form className="inline" onSubmit={invite}>
        <input name="email" type="email" maxLength={254} required placeholder="Their email address" aria-label="Email of the person to give access" />
        <button className="primary">Give access</button>
      </form>
      {problem && <p className="problem" role="alert">{problem}</p>}
      {viewers?.length === 0 && <p className="quiet">You haven't shared this video with anyone yet.</p>}
      {viewers && viewers.length > 0 && (
        <ul className="people">
          {viewers.map((v) => (
            <li key={v.id}>
              <span className="name">{v.email}</span>
              <button className="plain" aria-label={`Remove access for ${v.email}`} onClick={() => void change(() => removeViewer(videoId, v.id))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
