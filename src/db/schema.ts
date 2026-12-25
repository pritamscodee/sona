import { integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// Every chat platform the assistant is reachable on. `linq` is iMessage through Linq
export const PLATFORMS = ["telegram", "linq"] as const;
export type Platform = (typeof PLATFORMS)[number];

// Links a user's identity on a chat platform to their Better Auth (Neon Auth) user, so inbound
// messages can be scoped to (and rejected for anyone but) a linked account
export const channelIdentifiers = pgTable(
  "channel_identifiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform", { enum: PLATFORMS }).notNull(),
    // The platform's own user id: Telegram's `from.id`, or the iMessage sender handle (an E.164
    // phone number or an Apple ID email) for Linq
    externalUserId: text("external_user_id").notNull(),
    userId: text("user_id").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_identifiers_platform_external_user_id_idx").on(
      table.platform,
      table.externalUserId
    ),
  ]
);

export type ChannelIdentifier = typeof channelIdentifiers.$inferSelect;
export type NewChannelIdentifier = typeof channelIdentifiers.$inferInsert;

// One-time tokens for the chat-to-account linking flow. The bot sends a /link/:token URL; the
// web page signs the user in with Neon Auth and the server records the link.
export const linkTokens = pgTable("link_tokens", {
  token: text("token").primaryKey(),
  platform: text("platform", { enum: PLATFORMS }).notNull(),
  externalUserId: text("external_user_id").notNull(),
  chatId: text("chat_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

// Billing entitlement per auth user. Polar is the payment gateway; status is updated by webhook
// or manual confirmation. New users start with free credits; payment is required once credits run out.
export const userBilling = pgTable("user_billing", {
  userId: text("user_id").primaryKey(),
  status: text("status", { enum: ["unpaid", "active"] }).notNull().default("unpaid"),
  provider: text("provider").notNull().default("polar"),
  reference: text("reference"),
  credits: integer("credits").notNull().default(500),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type UserBilling = typeof userBilling.$inferSelect;