/**
 * guard.ts: who is calling? Runs before every route that needs an account.
 *
 * The login is in a cookie, never in localStorage:
 *   HttpOnly   JavaScript can't read it, so a malicious script on the page can't steal it
 *   SameSite   other websites can't make the browser send it along with a POST
 *   Secure     only over HTTPS (switched off for http://localhost)
 */
import { auth } from "@streamvault/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../../config.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireLogin. Only use it in routes behind that guard. */
    login: auth.Login;
  }
}

export const cookieRules = {
  httpOnly: true,
  sameSite: "lax", // a normal link to a video still works; a hidden form elsewhere doesn't
  secure: config.cookies.secure,
  path: "/",
} as const;

// "__Host-" makes browsers refuse this cookie unless it's Secure and for exactly our host,
// so a hacked blog.example.com can't plant one for app.example.com.
export const LOGIN_COOKIE = config.cookies.secure ? "__Host-sv_login" : "sv_login";

export function setLoginCookie(reply: FastifyReply, token: string, maxAge = auth.LOGIN_DAYS * 86_400): void {
  void reply.setCookie(LOGIN_COOKIE, token, { ...cookieRules, maxAge });
}

export async function requireLogin(request: FastifyRequest, reply: FastifyReply) {
  const token = request.cookies[LOGIN_COOKIE];
  const login = token ? await auth.findLogin(token) : undefined;
  if (!login) return reply.code(401).send({ error: "not_signed_in" });
  request.login = login;
}

/**
 * Second protection against CSRF (another website acting in your name): browsers say
 * which site a POST comes from, and scripts can't change that header.
 */
export async function refuseOtherSites(request: FastifyRequest, reply: FastifyReply) {
  const { origin } = request.headers;
  if (request.method === "GET" || request.method === "HEAD" || !origin) return;
  if (!config.web.origins.includes(origin)) return reply.code(403).send({ error: "wrong_origin" });
}
