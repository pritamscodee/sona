import { eq } from "drizzle-orm";
import { db } from "./db/index.js";
import { userBilling } from "./db/schema.js";

export type BillingStatus = "unpaid" | "active";

const POLAR_API = process.env.POLAR_SANDBOX === "true"
  ? "https://sandbox-api.polar.sh/v1"
  : "https://api.polar.sh/v1";

export const getBilling = (userId: string) =>
  db.query.userBilling.findFirst({ where: eq(userBilling.userId, userId) });

export const hasActivePayment = async (userId: string) => {
  const row = await getBilling(userId);
  return row?.status === "active";
};

export const markPaymentActive = async ({ userId, reference }: { userId: string; reference?: string }) => {
  await db
    .insert(userBilling)
    .values({ userId, status: "active", provider: "polar", reference: reference ?? null, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userBilling.userId,
      set: { status: "active", provider: "polar", reference: reference ?? null, updatedAt: new Date() },
    });
};

export const markPaymentUnpaid = async (userId: string) => {
  await db
    .insert(userBilling)
    .values({ userId, status: "unpaid", provider: "polar", updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userBilling.userId,
      set: { status: "unpaid", provider: "polar", updatedAt: new Date() },
    });
};

export const createPaymentLink = async (userId: string) => {
  const token = process.env.POLAR_ACCESS_TOKEN;
  const productId = process.env.POLAR_PRODUCT_ID;

  // Preferred: create a checkout session tied to this user.
  if (token && productId) {
    const res = await fetch(`${POLAR_API}/checkouts/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        products: [productId],
        external_customer_id: userId,
        metadata: { user_id: userId },
        success_url: process.env.POLAR_SUCCESS_URL || undefined,
      }),
    });
    if (!res.ok) {
      throw new Error(`Polar checkout create failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as { url?: string };
    if (data.url) return data.url;
  }

  // Fallback: static checkout link with reference id for reconciliation.
  const link = process.env.POLAR_CHECKOUT_LINK;
  if (link) {
    const url = new URL(link);
    url.searchParams.set("reference_id", userId);
    return url.toString();
  }

  return null;
};

export const paymentMessage = async (userId: string) => {
  const link = await createPaymentLink(userId).catch(() => null);
  if (!link) {
    return [
      "To continue using the assistant, please complete payment.",
      "",
      "Payment link is not configured yet. Please contact support.",
    ].join("\n");
  }
  return [
    "To continue using the assistant, please complete payment.",
    "",
    `Pay here: ${link}`,
    "",
    "After payment is confirmed, send me a message again.",
  ].join("\n");
};