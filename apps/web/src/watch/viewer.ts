/**
 * viewer.ts: who is watching? A random id kept in this browser.
 * It's not a login: clearing the browser's data makes you a new viewer. Module 5 replaces it.
 */
const KEY = "streamvault.viewer-id";
let fallback: string | undefined;

export function viewerId(): string {
  try {
    let id = localStorage.getItem(KEY);
    if (!id) localStorage.setItem(KEY, (id = crypto.randomUUID()));
    return id;
  } catch {
    return (fallback ??= crypto.randomUUID()); // storage blocked: remembered until the tab closes
  }
}
