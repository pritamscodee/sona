import { createHmac, timingSafeEqual } from "node:crypto";
import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { markPaymentActive, markPaymentUnpaid } from "./billing.js";
import { log } from "./log.js";

const WEBHOOK_ID_HEADER = "webhook-id";
const WEBHOOK_TIMESTAMP_HEADER = "webhook-timestamp";
const WEBHOOK_SIGNATURE_HEADER = "webhook-signature";

const parseSecret = (secret: string) => {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  // Standard Webhooks secrets are base64; fall back to raw bytes if not base64.
  try {
    const buf = Buffer.from(raw, "base64");
    if (buf.length > 0) return buf;
  } catch {}
  return Buffer.from(raw, "utf8");
};

const verifyStandardWebhook = (rawBody: string, headers: Record<string, string | undefined>, secret: string) => {
  const msgId = headers[WEBHOOK_ID_HEADER];
  const msgTimestamp = headers[WEBHOOK_TIMESTAMP_HEADER];
  const msgSignature = headers[WEBHOOK_SIGNATURE_HEADER];
  if (!msgId || !msgTimestamp || !msgSignature) return false;

  const now = Math.floor(Date.now() / 1000);
  const ts = Number(msgTimestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 5 * 60) return false;

  const signed = `${msgId}.${msgTimestamp}.${rawBody}`;
  const expected = createHmac("sha256", parseSecret(secret)).update(signed).digest("base64");
  const candidates = msgSignature
    .split(" ")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.includes(",") ? p.split(",")[1] : p))
    .filter((p): p is string => Boolean(p));

  return candidates.some((sig) => {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
};

const extractUserId = (body: any): string | null => {
  const data = body?.data ?? {};
  return (
    data?.metadata?.user_id ??
    data?.metadata?.userId ??
    data?.metadata?.reference_id ??
    data?.customer?.external_id ??
    data?.customer_metadata?.user_id ??
    data?.subscription?.metadata?.user_id ??
    data?.order?.metadata?.user_id ??
    data?.checkout?.metadata?.user_id ??
    body?.metadata?.user_id ??
    null
  );
};

const isActiveEvent = (type: string) => {
  return [
    "order.paid",
    "checkout.updated",
    "subscription.active",
    "subscription.uncanceled",
    "subscription.updated",
  ].includes(type);
};

const isInactiveEvent = (type: string) => {
  return ["subscription.canceled", "subscription.revoked"].includes(type);
};

export const polarWebhook = new Hono().post("/", async (c) => {
  const rawBody = await c.req.text();
  const secret = process.env.POLAR_WEBHOOK_SECRET;

  if (!secret) {
    log.warn("Polar webhook rejected: missing secret", { "channel.platform": "polar" });
    return c.text("Unauthorized", 401);
  }

  const headers = {
    [WEBHOOK_ID_HEADER]: c.req.header(WEBHOOK_ID_HEADER),
    [WEBHOOK_TIMESTAMP_HEADER]: c.req.header(WEBHOOK_TIMESTAMP_HEADER),
    [WEBHOOK_SIGNATURE_HEADER]: c.req.header(WEBHOOK_SIGNATURE_HEADER),
  };

  if (!verifyStandardWebhook(rawBody, headers, secret)) {
    log.warn("Polar webhook rejected: invalid signature", { "channel.platform": "polar" });
    return c.text("Unauthorized", 401);
  }

  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return c.text("Invalid JSON", 400);
  }

  const type = String(body?.type ?? "");
  const userId = extractUserId(body);
  if (!userId) {
    // Acknowledge events we can't map to a user to avoid retries.
    log.warn("Polar webhook missing user_id mapping", { "channel.platform": "polar", "billing.event": type });
    return c.json({ ok: true, ignored: true });
  }

  try {
    if (isActiveEvent(type)) {
      // For checkout.updated, only activate on succeeded.
      if (type === "checkout.updated" && body?.data?.status !== "succeeded") {
        return c.json({ ok: true, ignored: true });
      }
      await markPaymentActive({ userId, reference: body?.data?.id ?? body?.id });
      log.info("Billing status updated", { "channel.platform": "polar", "billing.status": "active", "billing.event": type });
    } else if (isInactiveEvent(type)) {
      await markPaymentUnpaid(userId);
      log.info("Billing status updated", { "channel.platform": "polar", "billing.status": "unpaid", "billing.event": type });
    }
    return c.json({ ok: true });
  } catch (error) {
    Sentry.captureException(error);
    log.error("Polar webhook failed", { "channel.platform": "polar", "billing.event": type });
    return c.text("Internal error", 500);
  }
});