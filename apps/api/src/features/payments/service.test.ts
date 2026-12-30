/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument */
import { describe, expect, it, vi } from "vitest";
import { createPurchase, getPriceInfo } from "./service.ts";

function mockStripe({ priceActive = true, productActive = true } = {}) {
  return {
    prices: {
      retrieve: vi.fn().mockResolvedValue({
        id: "price_1",
        active: priceActive,
        unit_amount: 800,
        custom_unit_amount: null,
        product: { name: "Net session", active: productActive, metadata: {} },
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
        createPurchase({} as any, stripe as any)({ priceId: "price_1" }),
      ).rejects.toMatchObject({
        statusCode: 400,
        message: "Payments for this item are closed",
      });
      expect(stripe.paymentIntents.create).not.toHaveBeenCalled();
    },
  );
});
