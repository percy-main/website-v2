import type { DB } from "@percy-main/db";
import { membershipSchema, type StripeConfig } from "@percy-main/shared";
import type { Kysely } from "kysely";
import type Stripe from "stripe";
import type { PurchaseInput, SubscribeInput } from "./schemas.ts";

/**
 * Find or create a Stripe customer by email.
 * Updates the member record with the Stripe customer ID if one exists.
 */
export function resolveStripeCustomer(db: Kysely<DB>, stripe: Stripe) {
  return async (email: string): Promise<string> => {
    // Check if customer already exists in Stripe
    const existing = await stripe.customers.list({ email, limit: 1 });
    if (existing.data.length > 0) {
      const customerId = existing.data[0].id;

      // Sync to member record if exists
      await db
        .updateTable("member")
        .set({ stripe_customer_id: customerId })
        .where("email", "=", email)
        .where("deleted_at", "is", null)
        .execute();

      return customerId;
    }

    // Create new Stripe customer
    const customer = await stripe.customers.create({ email });

    // Sync to member record if exists
    await db
      .updateTable("member")
      .set({ stripe_customer_id: customer.id })
      .where("email", "=", email)
      .where("deleted_at", "is", null)
      .execute();

    return customer.id;
  };
}

/**
 * Whether a price has been archived in Stripe, directly or via its product.
 *
 * We charge with a PaymentIntent for a computed amount, so Stripe never sees
 * the price and won't reject an archived one itself. The product matters
 * because Stripe doesn't allow a product's default price to be archived:
 * archiving the product is the only way to close those.
 */
function isArchived(price: Stripe.Price, product: Stripe.Product) {
  return !price.active || !product.active;
}

/**
 * Fetch price info from Stripe for the purchase page UI.
 * Returns product name, unit amount, and custom amount config if applicable.
 */
export function getPriceInfo(stripe: Stripe) {
  return async (priceId: string) => {
    const price = await stripe.prices.retrieve(priceId, {
      expand: ["product"],
    });

    const product = price.product as import("stripe").Stripe.Product;

    return {
      productName: product.name,
      closed: isArchived(price, product),
      unitAmount: price.unit_amount ?? 0,
      formattedPrice: price.unit_amount
        ? `£${(price.unit_amount / 100).toFixed(2)}`
        : "",
      customAmount: price.custom_unit_amount
        ? {
            min: price.custom_unit_amount.minimum ?? 0,
            max: price.custom_unit_amount.maximum ?? undefined,
            preset: price.custom_unit_amount.preset ?? undefined,
          }
        : undefined,
      qtyAdjustable: product.metadata.adjustable !== "false",
      maxQty: product.metadata.max_qty
        ? Number(product.metadata.max_qty)
        : undefined,
    };
  };
}

type Membership = SubscribeInput["membership"];
type MembershipProducts = StripeConfig["product"];

/**
 * Check that a price belongs to the membership it claims to buy. The webhook
 * grants whatever membership the payment's metadata names, and that metadata
 * starts in the browser, so without this a cheap price buys any membership.
 */
function assertMembershipPrice(
  products: MembershipProducts,
  membership: Membership,
  productId: string,
) {
  const expected: Record<Membership, string> = {
    senior_player: products.subs_player,
    social: products.subs_social,
    concessionary: products.subs_concessionary,
    senior_women_player: products.subs_women_player,
  };
  if (productId !== expected[membership]) {
    throw Object.assign(new Error("Price does not match the membership"), {
      statusCode: 400,
    });
  }
}

/**
 * Validate the metadata sent with a purchase. `type` decides what the webhook
 * does once the payment succeeds, so membership is the only one a browser may
 * send. Sponsorships and charges set theirs on the server, in their own routes.
 */
function assertPurchaseMetadata(
  products: MembershipProducts,
  metadata: PurchaseInput["metadata"],
  productId: string,
) {
  if (metadata?.type === undefined) return;

  const parsed = membershipSchema.safeParse(metadata);
  if (!parsed.success) {
    throw Object.assign(new Error("Invalid purchase metadata"), {
      statusCode: 400,
    });
  }
  assertMembershipPrice(products, parsed.data.membership, productId);
}

/**
 * Create a one-off purchase via Stripe PaymentIntent.
 */
export function createPurchase(
  db: Kysely<DB>,
  stripe: Stripe,
  products: MembershipProducts,
) {
  return async (data: PurchaseInput) => {
    const price = await stripe.prices.retrieve(data.priceId, {
      expand: ["product"],
    });

    const product = price.product as Stripe.Product;

    if (isArchived(price, product)) {
      throw Object.assign(new Error("Payments for this item are closed"), {
        statusCode: 400,
      });
    }

    assertPurchaseMetadata(products, data.metadata, product.id);

    let amount: number;
    if (price.custom_unit_amount) {
      if (!data.customAmountPence) {
        throw new Error("Custom amount is required for this price");
      }
      const min = price.custom_unit_amount.minimum ?? 0;
      const max = price.custom_unit_amount.maximum;
      if (
        data.customAmountPence < min ||
        (max && data.customAmountPence > max)
      ) {
        throw new Error(
          `Amount must be between ${min} and ${max ?? "unlimited"}`,
        );
      }
      amount = data.customAmountPence;
    } else if (price.unit_amount) {
      amount = price.unit_amount * (data.quantity ?? 1);
    } else {
      throw new Error("Price has no unit amount");
    }

    const paymentIntentParams: import("stripe").Stripe.PaymentIntentCreateParams =
      {
        amount,
        currency: "gbp",
        metadata: {
          ...data.metadata,
          priceId: data.priceId,
          ...(data.email ? { email: data.email } : {}),
        },
      };

    if (data.email) {
      paymentIntentParams.receipt_email = data.email;
    }

    const paymentIntent =
      await stripe.paymentIntents.create(paymentIntentParams);

    return {
      clientSecret: paymentIntent.client_secret,
      amount,
      productName: product.name,
    };
  };
}

/**
 * Create a subscription with incomplete initial payment.
 * For senior_women_player memberships, sets an automatic cancellation date.
 */
export function createSubscription(
  db: Kysely<DB>,
  stripe: Stripe,
  products: MembershipProducts,
) {
  const resolveCustomer = resolveStripeCustomer(db, stripe);

  return async (data: SubscribeInput) => {
    const price = await stripe.prices.retrieve(data.priceId);
    assertMembershipPrice(
      products,
      data.membership,
      typeof price.product === "string" ? price.product : price.product.id,
    );

    const customerId = await resolveCustomer(data.email);

    const subscriptionParams: import("stripe").Stripe.SubscriptionCreateParams =
      {
        customer: customerId,
        items: [{ price: data.priceId }],
        payment_behavior: "default_incomplete",
        payment_settings: {
          save_default_payment_method: "on_subscription",
        },
        expand: ["latest_invoice.confirmation_secret"],
        // The webhook handler parses this with `membershipSchema`, which
        // requires `type: "membership"` to discriminate from sponsorship
        // metadata. The `source: "direct"` flag tells handleInvoicePayment
        // that this subscription came from /api/subscribe (not Checkout),
        // so its initial subscription_create invoice should be processed
        // here rather than skipped (Checkout's first invoice is handled
        // by checkout.session.completed).
        metadata: {
          type: "membership",
          membership: data.membership,
          email: data.email,
          source: "direct",
        },
      };

    // For senior women players, set cancel_at to the earlier of
    // 6 months from now or September 30th of the current year
    if (data.membership === "senior_women_player") {
      const now = new Date();
      const sixMonths = new Date(now);
      sixMonths.setMonth(sixMonths.getMonth() + 6);

      const year =
        now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
      const sepThirty = new Date(year, 8, 30, 23, 59, 59);

      const cancelAt = sixMonths < sepThirty ? sixMonths : sepThirty;
      subscriptionParams.cancel_at = Math.floor(cancelAt.getTime() / 1000);
    }

    const subscription = await stripe.subscriptions.create(subscriptionParams);

    // In API 2025-03-31.basil onwards, the PaymentIntent's client_secret is
    // surfaced via Invoice.confirmation_secret rather than the (now-removed)
    // Invoice.payment_intent expansion.
    const invoice =
      subscription.latest_invoice as import("stripe").Stripe.Invoice;
    const clientSecret = invoice.confirmation_secret?.client_secret;
    if (!clientSecret) {
      throw new Error(
        `Subscription ${subscription.id} has no confirmation_secret on its latest invoice`,
      );
    }

    return {
      clientSecret,
      subscriptionId: subscription.id,
    };
  };
}
