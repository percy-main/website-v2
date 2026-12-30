/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument */
import { describe, expect, it, vi } from "vitest";
import { createPurchase, createSubscription, getPriceInfo } from "./service.ts";

const PRODUCTS = {
  subs_player: "prod_player",
  subs_social: "prod_social",
  subs_concessionary: "prod_concessionary",
  subs_women_player: "prod_women",
};

function mockStripe({
  priceActive = true,
  productActive = true,
  productId = "prod_nets",
} = {}) {
  return {
    prices: {
      retrieve: vi.fn().mockResolvedValue({
        id: "price_1",
        active: priceActive,
        unit_amount: 800,
        custom_unit_amount: null,
        product: {
          id: productId,
          name: "Net session",
          active: productActive,
          metadata: {},
        },
      }),
    },
    paymentIntents: {
      create: vi.fn().mockResolvedValue({ client_secret: "secret_1" }),
    },
  };
}

const ARCHIVED = [
  ["price", { priceActive: false }],
  ["product", { productActive: false }],
] as const;

describe("getPriceInfo", () => {
  it("reports an active price as open", async () => {
    const info = await getPriceInfo(mockStripe() as any)("price_1");
    expect(info).toMatchObject({ closed: false, unitAmount: 800 });
  });

  it.each(ARCHIVED)("reports an archived %s as closed", async (_, state) => {
    const info = await getPriceInfo(mockStripe(state) as any)("price_1");
    expect(info.closed).toBe(true);
  });
});

describe("createPurchase", () => {
  it("creates a payment intent for an active price", async () => {
    const stripe = mockStripe();
    const result = await createPurchase(
      {} as any,
      stripe as any,
      PRODUCTS,
    )({ priceId: "price_1", quantity: 2 });

    expect(result).toEqual({
      clientSecret: "secret_1",
      amount: 1600,
      productName: "Net session",
    });
    expect(stripe.paymentIntents.create).toHaveBeenCalledOnce();
  });

  it.each(ARCHIVED)(
    "rejects an archived %s without creating a payment intent",
    async (_, state) => {
      const stripe = mockStripe(state);
      await expect(
        createPurchase(
          {} as any,
          stripe as any,
          PRODUCTS,
        )({ priceId: "price_1" }),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: "Payments for this item are closed",
      });
      expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
    },
  );
});

describe("purchase metadata", () => {
  const buy = (
    stripe: ReturnType<typeof mockStripe>,
    metadata: Record<string, string>,
  ) =>
    createPurchase(
      {} as any,
      stripe as any,
      PRODUCTS,
    )({ priceId: "price_1", metadata });

  it("accepts a membership bought with its own price", async () => {
    const stripe = mockStripe({ productId: "prod_player" });
    await buy(stripe, { type: "membership", membership: "senior_player" });
    expect(stripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          type: "membership",
          membership: "senior_player",
          priceId: "price_1",
        },
      }),
    );
  });

  it.each([
    [
      "another product's price",
      "prod_nets",
      { type: "membership", membership: "senior_player" },
    ],
    [
      "a cheaper membership's price",
      "prod_concessionary",
      { type: "membership", membership: "senior_player" },
    ],
    [
      "an unknown membership",
      "prod_player",
      { type: "membership", membership: "life" },
    ],
    [
      "a game sponsorship",
      "prod_nets",
      { type: "sponsorGame", gameId: "1", sponsorshipId: "s1" },
    ],
    [
      "a player sponsorship",
      "prod_nets",
      { type: "sponsorPlayer", slug: "sam", sponsorshipId: "s1" },
    ],
    ["charges", "prod_nets", { type: "charges" }],
  ])("rejects %s", async (_, productId, metadata) => {
    const stripe = mockStripe({ productId });
    await expect(buy(stripe, metadata)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
  });
});

describe("createSubscription", () => {
  it("rejects a price from a different membership before touching the customer", async () => {
    const stripe = {
      prices: {
        retrieve: vi.fn().mockResolvedValue({ product: "prod_concessionary" }),
      },
      customers: { list: vi.fn(), create: vi.fn() },
      subscriptions: { create: vi.fn() },
    };
    await expect(
      createSubscription(
        {} as any,
        stripe as any,
        PRODUCTS,
      )({
        priceId: "price_1",
        membership: "senior_player",
        email: "member@example.com",
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(stripe.customers.list).not.toHaveBeenCalled();
    expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  });

  it("creates the subscription when the price matches", async () => {
    const stripe = {
      prices: {
        retrieve: vi.fn().mockResolvedValue({ product: "prod_player" }),
      },
      customers: {
        list: vi.fn().mockResolvedValue({ data: [{ id: "cus_1" }] }),
      },
      subscriptions: {
        create: vi.fn().mockResolvedValue({
          id: "sub_1",
          latest_invoice: { confirmation_secret: { client_secret: "cs_1" } },
        }),
      },
    };
    const db = {
      updateTable: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      execute: vi.fn().mockResolvedValue([]),
    };
    await expect(
      createSubscription(
        db as any,
        stripe as any,
        PRODUCTS,
      )({
        priceId: "price_1",
        membership: "senior_player",
        email: "member@example.com",
      }),
    ).resolves.toEqual({ clientSecret: "cs_1", subscriptionId: "sub_1" });
  });
});
