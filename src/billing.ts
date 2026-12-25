import { eq } from "drizzle-orm";
import { db } from "./db/index.js";
import { userBilling } from "./db/schema.js";

export type BillingStatus = "unpaid" | "active";

export const paymentLink = () =>
  process.env.XFLOW_PAYMENT_LINK || "https://dashboard.xflowpay.com/account-details";

export const paymentMessage = () =>
  [
    "To continue using the assistant, please complete payment.",
    "",
    `Pay here: ${paymentLink()}`,
    "",
    "After payment is confirmed, send me a message again.",
  ].join("\n");

export const getBilling = (userId: string) =>
  db.query.userBilling.findFirst({ where: eq(userBilling.userId, userId) });

export const hasActivePayment = async (userId: string) => {
  const row = await getBilling(userId);
  return row?.status === "active";
};

export const markPaymentActive = async ({
  userId,
  reference,
}: {
  userId: string;
  reference?: string;
}) => {
  await db
    .insert(userBilling)
    .values({ userId, status: "active", provider: "xflow", reference: reference ?? null, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userBilling.userId,
      set: { status: "active", provider: "xflow", reference: reference ?? null, updatedAt: new Date() },
    });
};

export const markPaymentUnpaid = async (userId: string) => {
  await db
    .insert(userBilling)
    .values({ userId, status: "unpaid", provider: "xflow", updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userBilling.userId,
      set: { status: "unpaid", provider: "xflow", updatedAt: new Date() },
    });
};