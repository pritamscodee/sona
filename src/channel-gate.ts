import { timingSafeEqual } from "node:crypto";
import * as Sentry from "@sentry/node";
import { idempotencyKeys, tasks } from "@trigger.dev/sdk";
import { checkAndConsumeAccess, paymentMessage } from "./billing.js";
import { findChannelLink, linkIdempotencyKey } from "./db/channel-links.js";
import type { Platform } from "./db/schema.js";
import { log } from "./log.js";
import type { linkChannelAccount } from "./trigger/link-account.js";

// What every channel webhook does once it has verified and parsed a platform's message: only
// messages from users linked to a Better Auth (Neon Auth) account reach the agent.
// New linked users get free credits; once credits run out (and no active payment), they get a Polar payment link.
// Unlinked users are sent a sign-in link.

export const secretMatches = (received: string | undefined, expected: string | undefined) => {
  if (!received || !expected) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

export type GateResult =
  // An account-linking run is (or already was) messaging the user a sign-in link
  | { status: "linking" }
  // Linked, but free credits are exhausted and no active payment: the webhook replies with the payment link
  | { status: "payment_required"; userId: string }
  | { status: "allowed"; userId: string };

export const gateInbound = async ({
  platform,
  externalUserId,
  chatId,
}: {
  platform: Platform;
  externalUserId: string;
  chatId: string;
}): Promise<GateResult> => {
  const link = await findChannelLink(platform, externalUserId);

  if (!link) {
    await tasks.trigger<typeof linkChannelAccount>(
      "link-channel-account",
      { platform, externalUserId, chatId },
      {
        idempotencyKey: await idempotencyKeys.create(linkIdempotencyKey(platform, externalUserId), {
          scope: "global",
        }),
        // Matches the link token's lifetime; the run also clears the key as soon as it ends
        idempotencyKeyTTL: "15m",
        tags: [`${platform}-user:${externalUserId}`],
      }
    );
    return { status: "linking" };
  }

  // Opaque auth user id only: attributes this request's logs, errors and spans to the user
  Sentry.setUser({ id: link.userId });
  const access = await checkAndConsumeAccess(link.userId);
  return access.allowed
    ? { status: "allowed", userId: link.userId }
    : { status: "payment_required", userId: link.userId };
};

export { paymentMessage };

// Hands an allowed message to the channel's Trigger.dev webhook endpoint, with the auth user id
// attached. Returns false on failure so the webhook answers non-2xx and the platform redelivers;
// the Trigger endpoint dedupes redeliveries on the platform's own event id
export const forwardToTrigger = async ({
  platform,
  url,
  secretHeader,
  secret,
  body,
}: {
  platform: Platform;
  url: string;
  secretHeader: string;
  secret: string;
  body: Record<string, unknown> & { userId: string };
}) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", [secretHeader]: secret },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    // The URL and response body aren't logged: the endpoint URL is credential-like, and the body can
    // echo the request back. The status says whether it's auth (401/403), routing (404) or an outage
    log.error("Forwarding to Trigger.dev failed", {
      "channel.platform": platform,
      "http.response.status_code": res.status,
    });
  }
  return res.ok;
};
