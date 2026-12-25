import { Hono } from "hono";
import * as Sentry from "@sentry/node";
import { consumeLinkToken, createChannelLink, findChannelLink } from "./db/channel-links.js";
import { sendChannelText } from "./trigger/channel-messengers.js";
import { log } from "./log.js";

const html = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<style>
 body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0f14;color:#e8eef5;margin:0;min-height:100vh;display:grid;place-items:center}
 .card{width:min(420px,calc(100vw - 32px));background:#141a22;border:1px solid #263041;border-radius:16px;padding:28px;box-shadow:0 10px 30px rgba(0,0,0,.25)}
 h1{font-size:22px;margin:0 0 8px} p{color:#aab6c5;line-height:1.5}
 label{display:block;font-size:14px;margin:14px 0 6px;color:#c9d5e3}
 input{width:100%;padding:12px 14px;border-radius:10px;border:1px solid #334155;background:#0f141b;color:#e8eef5;box-sizing:border-box}
 button{width:100%;margin-top:18px;padding:12px 14px;border-radius:10px;border:0;background:#6ee7b7;color:#06281d;font-weight:700;font-size:15px;cursor:pointer}
 button:hover{filter:brightness(.96)}
 .muted{font-size:13px;color:#93a3b5;margin-top:14px}
 .error{background:#3a1616;border:1px solid #7f2d2d;color:#fecaca;padding:10px 12px;border-radius:10px;margin-bottom:12px;font-size:14px}
 .ok{background:#102a1d;border:1px solid #1f6a45;color:#bbf7d0;padding:10px 12px;border-radius:10px;margin-bottom:12px}
 a{color:#93c5fd}
 .row{display:flex;gap:10px;margin-top:10px}
 .row button{margin-top:0;background:#1f2937;color:#e8eef5;border:1px solid #334155}
</style></head><body><div class="card">${body}</div></body></html>`;

const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

type AuthUser = { id: string; email?: string; name?: string };

const authBase = () => process.env.NEON_AUTH_BASE_URL?.replace(/\/$/, "");

async function neonAuthPost(path: string, body: Record<string, string>) {
  const base = authBase();
  if (!base) throw new Error("NEON_AUTH_BASE_URL is not configured");
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: process.env.APP_URL ?? "http://localhost:3000" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as any;
  return { ok: res.ok, status: res.status, data };
}

function formBody(token: string, error?: string, values?: { email?: string; name?: string; mode?: string }) {
  const mode = values?.mode === "signup" ? "signup" : "signin";
  const email = escapeHtml(values?.email ?? "");
  const name = escapeHtml(values?.name ?? "");
  return `
    <h1>Connect your account</h1>
    <p>Sign in to link this chat to your account. Your messages will stay private to you.</p>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    <form method="post" action="/link/${encodeURIComponent(token)}">
      <input type="hidden" name="mode" value="${mode}" id="modeInput"/>
      ${mode === "signup" ? `<label for="name">Name</label><input id="name" name="name" type="text" autocomplete="name" value="${name}" required/>` : ""}
      <label for="email">Email</label>
      <input id="email" name="email" type="email" autocomplete="email" value="${email}" required/>
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="${mode === "signup" ? "new-password" : "current-password"}" required minlength="8"/>
      <button type="submit">${mode === "signup" ? "Create account & connect" : "Sign in & connect"}</button>
    </form>
    <form method="get" action="/link/${encodeURIComponent(token)}" class="row">
      <input type="hidden" name="mode" value="${mode === "signup" ? "signin" : "signup"}"/>
      <button type="submit">${mode === "signup" ? "Have an account? Sign in" : "Need an account? Sign up"}</button>
    </form>
    <p class="muted">Powered by Neon Auth.</p>`;
}

export const linkPage = new Hono();

linkPage.get("/:token", async (c) => {
  const token = c.req.param("token");
  const mode = c.req.query("mode") === "signup" ? "signup" : "signin";
  return c.html(html("Connect your account", formBody(token, undefined, { mode })));
});

linkPage.post("/:token", async (c) => {
  const token = c.req.param("token");
  const body = await c.req.parseBody();
  const mode = String(body.mode || "signin");
  const email = String(body.email || "").trim();
  const password = String(body.password || "");
  const name = String(body.name || "").trim() || email.split("@")[0] || "User";

  if (!email || !password) {
    return c.html(html("Connect your account", formBody(token, "Email and password are required.", { email, name, mode })), 400);
  }

  try {
    const authRes = mode === "signup"
      ? await neonAuthPost("/sign-up/email", { email, password, name })
      : await neonAuthPost("/sign-in/email", { email, password });

    if (!authRes.ok) {
      const msg = authRes.data?.message || authRes.data?.error?.message || "Sign-in failed. Check your details and try again.";
      return c.html(html("Connect your account", formBody(token, msg, { email, name, mode })), 401);
    }

    const user = (authRes.data?.user ?? authRes.data) as AuthUser | undefined;
    const userId = user?.id;
    if (!userId) {
      return c.html(html("Connect your account", formBody(token, "Could not read your account. Please try again.", { email, name, mode })), 500);
    }

    const pending = await consumeLinkToken(token);
    if (!pending) {
      return c.html(html("Link expired", `<h1>Link expired</h1><p>This sign-in link is invalid or expired. Go back to the chat and send any message to get a new one.</p>`), 410);
    }

    const link = await createChannelLink({ platform: pending.platform, externalUserId: pending.externalUserId, userId });
    // Opaque user id only in logs
    Sentry.setUser({ id: userId });
    log.info("Account linked", { "channel.platform": pending.platform, "account.link_new": link?.userId === userId });

    try {
      const label = user?.email ? ` as ${user.email}` : "";
      await sendChannelText[pending.platform](pending.chatId, `You're connected${label}. Send me a message to get started.`);
    } catch (err) {
      // Link is already saved; messaging failure shouldn't block the user
      Sentry.captureException(err);
      log.warn("Link confirmation message failed", { "channel.platform": pending.platform });
    }

    return c.html(html("Connected", `<div class="ok">Connected${user?.email ? ` as ${escapeHtml(user.email)}` : ""}.</div><h1>You're all set</h1><p>You can close this page and go back to the chat.</p>`));
  } catch (err) {
    Sentry.captureException(err);
    log.error("Link page error", { "link.mode": mode });
    return c.html(html("Connect your account", formBody(token, "Something went wrong. Please try again.", { email, name, mode })), 500);
  }
});