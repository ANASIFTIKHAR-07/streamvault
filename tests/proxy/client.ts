/** A tiny browser: remembers cookies, talks to the app through nginx. */
import { execSync } from "node:child_process";

export const APP = (process.env.PROXY_APP_URL ?? "http://localhost:8080").replace(/\/$/, "");
export const STORAGE = (process.env.PROXY_STORAGE_URL ?? "http://localhost:8081").replace(/\/$/, "");
export const BUCKET = process.env.S3_BUCKET ?? "streamvault";

export class Browser {
  private cookies = new Map<string, string>();

  async call(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    const res = await fetch(`${APP}/api${path}`, { ...init, headers, body });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return res;
  }

  post = (path: string, json: unknown = {}, headers?: HeadersInit) => this.call(path, { method: "POST", json, headers });
}

/** Docker on this machine: "wsl docker compose" on Windows, "docker compose" elsewhere. */
export function compose(args: string): void {
  const base = process.env.PROXY_DOCKER ?? (process.platform === "win32" ? "wsl docker compose" : "docker compose");
  execSync(`${base} ${args}`, { stdio: "ignore", cwd: new URL("../..", import.meta.url) });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The segment addresses in a media playlist (lines that aren't tags). */
export const segmentsOf = (playlist: string) => playlist.split("\n").filter((l) => l.startsWith("http"));
