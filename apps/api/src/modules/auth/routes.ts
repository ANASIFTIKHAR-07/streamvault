/**
 * routes.ts: accounts. HTTP only.
 *
 *   POST /auth/signup   new account, signed in at once
 *   POST /auth/guest    "Try the demo": a guest account for 24 hours, signed in at once
 *   POST /auth/login
 *   POST /auth/logout
 *   GET  /auth/me       who am I?
 */
import { auth } from "@streamvault/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addressOf, tooMany } from "../../rate-limit.js";
import { LOGIN_COOKIE, cookieRules, requireLogin, setLoginCookie } from "./guard.js";

const Email = z.string().trim().max(254).pipe(z.email());
const Credentials = z.object({ email: Email, password: z.string().min(1).max(200) });
// Length beats "one capital and one symbol", which only leads to Password1!
const NewCredentials = Credentials.extend({ password: z.string().min(10).max(200) });

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/signup", async (request, reply) => {
    const body = NewCredentials.safeParse(request.body);
    if (!body.success) {
      const field = body.error.issues[0]?.path[0];
      return reply.code(400).send({ error: field === "password" ? "weak_password" : "invalid_email" });
    }
    if (await tooMany(reply, "signup", addressOf(request))) return reply;
    const account = await auth.signUp(body.data.email, body.data.password);
    if (account === "email_taken") return reply.code(409).send({ error: "email_taken" });
    setLoginCookie(reply, await auth.startLogin(account.id));
    return reply.code(201).send(account);
  });

  app.post("/auth/guest", async (request, reply) => {
    if (await tooMany(reply, "guest", addressOf(request))) return reply;
    const account = await auth.createGuest();
    const old = request.cookies[LOGIN_COOKIE];
    if (old) await auth.endLogin(old);
    setLoginCookie(reply, await auth.startLogin(account.id, 1), auth.GUEST_HOURS * 3600);
    return reply.code(201).send(account);
  });

  app.post("/auth/login", async (request, reply) => {
    const body = Credentials.safeParse(request.body);
    if (!body.success) return reply.code(401).send({ error: "wrong_login" });
    const { email, password } = body.data;
    const address = addressOf(request);
    if (await tooMany(reply, "loginAddress", address)) return reply;
    if (await tooMany(reply, "login", `${address}:${email.toLowerCase()}`)) return reply;

    const account = await auth.checkPassword(email, password);
    // Never say WHICH of the two was wrong.
    if (!account) return reply.code(401).send({ error: "wrong_login" });
    const old = request.cookies[LOGIN_COOKIE];
    if (old) await auth.endLogin(old);
    setLoginCookie(reply, await auth.startLogin(account.id));
    return account;
  });

  app.post("/auth/logout", async (request, reply) => {
    const token = request.cookies[LOGIN_COOKIE];
    if (token) await auth.endLogin(token);
    return reply.clearCookie(LOGIN_COOKIE, cookieRules).code(204).send();
  });

  app.get("/auth/me", { preHandler: requireLogin }, async (request) => request.login.user);
}
