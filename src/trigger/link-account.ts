import { AbortTaskRunError, idempotencyKeys, schemaTask } from "@trigger.dev/sdk";
import { z } from "zod";
import { createLinkToken, findChannelLink, linkIdempotencyKey } from "../db/channel-links.js";
import { PLATFORMS } from "../db/schema.js";
import { sendChannelText } from "./channel-messengers.js";
import { log } from "./log.js";

export const LINK_ACCOUNT_TASK_ID = "link-channel-account";

// Sends the user a one-time sign-in link. The link opens a small web page on this server where
// they sign in with Neon Auth (Better Auth); the server then records the channel link.
export const linkChannelAccount = schemaTask({
  id: LINK_ACCOUNT_TASK_ID,
  schema: z.object({
    platform: z.enum(PLATFORMS),
    externalUserId: z.string(),
    chatId: z.string(),
  }),
  // A retry would send a second link; let the user start over by messaging again instead
  retry: { maxAttempts: 1 },
  machine: "micro",
  maxDuration: 60,
  run: async ({ platform, externalUserId, chatId }) => {
    const sendMessage = (text: string) => sendChannelText[platform](chatId, text);
    try {
      if (await findChannelLink(platform, externalUserId)) {
        return { status: "already-linked" as const };
      }

      const appUrl = process.env.APP_URL;
      if (!appUrl) {
        throw new AbortTaskRunError("APP_URL is not configured");
      }

      const { token, expiresAt } = await createLinkToken({ platform, externalUserId, chatId, ttlMinutes: 15 });
      const linkUrl = `${appUrl.replace(/\/$/, "")}/link/${token}`;
      const minutes = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 60000));

      log.info("Account linking started", { "channel.platform": platform });
      await sendMessage(
        [
          "Connect your account to start chatting.",
          "",
          `Open this link and sign in: ${linkUrl}`,
          "",
          `This link expires in ${minutes} minutes. If it expires, send me any message to get a new one.`,
        ].join("\n")
      );

      return { status: "link-sent" as const };
    } finally {
      // The flow is over either way, so the user's next message may start a new one right away
      await idempotencyKeys.reset(LINK_ACCOUNT_TASK_ID, linkIdempotencyKey(platform, externalUserId), {
        scope: "global",
      });
    }
  },
});