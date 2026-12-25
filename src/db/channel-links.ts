import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "./index.js";
import { channelIdentifiers, linkTokens, type Platform } from "./schema.js";

export const findChannelLink = (platform: Platform, externalUserId: string) =>
  db.query.channelIdentifiers.findFirst({
    where: and(
      eq(channelIdentifiers.platform, platform),
      eq(channelIdentifiers.externalUserId, externalUserId)
    ),
  });

// One account-linking run per unlinked platform user at a time, so repeated messages while a code
// is still valid don't each start a new flow
export const linkIdempotencyKey = (platform: Platform, externalUserId: string) =>
  `${platform}-link-${externalUserId}`;

export const createLinkToken = async ({
  platform,
  externalUserId,
  chatId,
  ttlMinutes = 15,
}: {
  platform: Platform;
  externalUserId: string;
  chatId: string;
  ttlMinutes?: number;
}) => {
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
  await db.insert(linkTokens).values({ token, platform, externalUserId, chatId, expiresAt });
  return { token, expiresAt };
};

export const consumeLinkToken = async (token: string) => {
  const row = await db.query.linkTokens.findFirst({
    where: and(eq(linkTokens.token, token), isNull(linkTokens.usedAt), gt(linkTokens.expiresAt, new Date())),
  });
  if (!row) return null;
  await db.update(linkTokens).set({ usedAt: new Date() }).where(eq(linkTokens.token, token));
  return row;
};

export const createChannelLink = async ({
  platform,
  externalUserId,
  userId,
}: {
  platform: Platform;
  externalUserId: string;
  userId: string;
}) => {
  await db
    .insert(channelIdentifiers)
    .values({ platform, externalUserId, userId })
    .onConflictDoNothing();
  return findChannelLink(platform, externalUserId);
};
