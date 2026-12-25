import * as Sentry from "@sentry/node";
import { Hono } from "hono";
import { markPaymentActive, markPaymentUnpaid } from "./billing.js";
import { secretMatches } from "./channel-gate.js";
import { log } from "./log.js";

const SECRET_HEADER = "x-xflow-webhook-secret";

// Minimal Xflow payment webhook.
// - Auth: shared secret header (XFLOW_WEBHOOK_SECRET). Rejected when secret is not configured.
// - Payload: either { userId, status: "active"|"unpaid" } for manual/internal calls,
//   or an Xflow event object containing metadata.user_id / data.metadata.user_id.
export const xflowWebhook = new Hono().post("/", async (c) => {
  if (!secretMatches(c.req.header(SECRET_HEADER), process.env.XFLOW_WEBHOOK_SECRET)) {
    log.warn("Webhook rejected: secret mismatch", { "channel.platform": "xflow" });
    return c.text("Unauthorized", 401);
  }

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.text("Invalid JSON", 400);
  }

  const userId =
    body?.userId ??
    body?.metadata?.user_id ??
    body?.data?.metadata?.user_id ??
    body?.data?.object?.metadata?.user_id;

  const statusRaw =
    body?.status ??
    (typeof body?.type === "string" && body.type.includes("failed") ? "unpaid" : undefined) ??
    (typeof body?.type === "string" && body.type.includes("succeeded") ? "active" : undefined) ??
    (typeof body?.type === "string" && body.type.includes("completed") ? "active" : undefined);

  if (!userId || typeof userId !== "string") {
    log.warn("Xflow webhook missing userId", { "channel.platform": "xflow" });
    return c.text("Missing userId", 400);
  }

  const status = statusRaw === "active" ? "active" : statusRaw === "unpaid" ? "unpaid" : "active";
  try {
    if (status === "active") await markPaymentActive({ userId, reference: body?.data?.id ?? body?.id });
    else await markPaymentUnpaid(userId);
    log.info("Billing status updated", { "channel.platform": "xflow", "billing.status": status });
    return c.json({ ok: true });
  } catch (error) {
    Sentry.captureException(error);
    log.error("Xflow webhook failed", { "channel.platform": "xflow" });
    return c.text("Internal error", 500);
  }
});