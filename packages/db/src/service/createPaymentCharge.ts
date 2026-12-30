import { randomUUID } from "crypto";
import type { Kysely } from "kysely";
import type { DB } from "../__generated__/db.ts";

export type ChargeType =
  | "manual"
  | "donation"
  | "membership"
  | "sponsorship"
  | "junior_membership"
  | "purchase";

export type ChargeSource =
  "admin" | "webhook" | "self_service" | "historical_import";

interface CreatePaymentChargeParams {
  memberEmail: string | null;
  /**
   * Record the charge even when no member matches `memberEmail`. For
   * purchases, which can be made without signing in.
   */
  allowNoMember?: boolean;
  description: string;
  amountPence: number;
  chargeDate: Date;
  type: ChargeType;
  source: ChargeSource;
  stripePaymentIntentId?: string;
}

export type CreatePaymentChargeResult =
  { created: true } | { created: false; reason: "no_member" | "duplicate" };

export function createPaymentCharge(db: Kysely<DB>) {
  return async ({
    memberEmail,
    allowNoMember = false,
    description,
    amountPence,
    chargeDate,
    type,
    source,
    stripePaymentIntentId,
  }: CreatePaymentChargeParams): Promise<CreatePaymentChargeResult> => {
    const member = memberEmail
      ? await db
          .selectFrom("member")
          .where("email", "=", memberEmail)
          .select(["id"])
          .executeTakeFirst()
      : undefined;

    if (!member && !allowNoMember) {
      return { created: false, reason: "no_member" };
    }

    if (stripePaymentIntentId) {
      let existingQuery = db
        .selectFrom("charge")
        .where("stripe_payment_intent_id", "=", stripePaymentIntentId)
        .where("type", "=", type);
      // A purchase is one charge per payment whoever it belongs to: the payer
      // may have gained a member record between webhook deliveries.
      if (member && !allowNoMember) {
        existingQuery = existingQuery.where("member_id", "=", member.id);
      }
      const existing = await existingQuery.select(["id"]).executeTakeFirst();

      if (existing) {
        return { created: false, reason: "duplicate" };
      }
    }

    if (!stripePaymentIntentId) {
      console.warn(
        "createPaymentCharge: inserting charge without stripePaymentIntentId — no dedup protection",
        { memberEmail, type, description },
      );
    }

    await db
      .insertInto("charge")
      .values({
        id: randomUUID(),
        member_id: member?.id ?? null,
        description,
        amount_pence: amountPence,
        charge_date: chargeDate.toISOString().split("T")[0],
        created_by: "system",
        paid_at: chargeDate.toISOString(),
        stripe_payment_intent_id: stripePaymentIntentId ?? null,
        type,
        source,
      })
      .execute();

    return { created: true };
  };
}
