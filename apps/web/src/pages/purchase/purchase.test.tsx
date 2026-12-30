import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression cover: an expired member clicking "Renew Membership" landed on
 * the purchase page for a monthly (subscription) price with no ?email=. The
 * page refused to create a subscription without one, so the member saw a
 * generic "Something went wrong" error. It must fall back to the signed-in
 * user's email, and ask anonymous visitors to sign in.
 */

const session: {
  current: { user: { id: string; email: string } } | null;
  isPending: boolean;
} = { current: null, isPending: false };
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: session.current, isPending: session.isPending }),
  authClient: {},
}));

import { getPriceId } from "@/lib/stripe-env";
import { Component as Purchase } from "./purchase.js";

const PRICE_ID = "price_monthly_senior";
const SUBSCRIPTION_URL = `/purchase/${PRICE_ID}?metadata=${encodeURIComponent(
  JSON.stringify({ type: "membership", membership: "senior_player" }),
)}&type=subscription`;

function renderPurchase(
  url: string,
  { closed = false, priceId = PRICE_ID } = {},
) {
  const client = new QueryClient();
  client.setQueryData(["price", priceId], {
    productName: "Senior Player (Monthly)",
    closed,
    unitAmount: 1000,
    formattedPrice: "£10.00",
    qtyAdjustable: false,
    maxQty: 1,
    customAmount: null,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/purchase/:priceId" element={<Purchase />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const DISABLED_BUTTON = /<button[^>]*\sdisabled=""/;

describe("purchase page: subscription email", () => {
  beforeEach(() => {
    session.current = null;
    session.isPending = false;
  });

  it("asks an anonymous visitor to sign in and disables Pay", () => {
    const html = renderPurchase(SUBSCRIPTION_URL);
    expect(html).toContain("Senior Player (Monthly)");
    expect(html).toContain(
      `/auth/login?returnTo=${encodeURIComponent(SUBSCRIPTION_URL)}`.replaceAll(
        "&",
        "&amp;",
      ),
    );
    expect(html).toMatch(DISABLED_BUTTON);
  });

  it("falls back to the signed-in user's email when the URL has none", () => {
    session.current = { user: { id: "u1", email: "member@example.com" } };
    const html = renderPurchase(SUBSCRIPTION_URL);
    expect(html).not.toContain("/auth/login");
    expect(html).not.toMatch(DISABLED_BUTTON);
  });

  it("treats an empty ?email= as absent and uses the session email", () => {
    session.current = { user: { id: "u1", email: "member@example.com" } };
    const html = renderPurchase(`${SUBSCRIPTION_URL}&email=`);
    expect(html).not.toContain("/auth/login");
    expect(html).not.toMatch(DISABLED_BUTTON);
  });

  it("accepts an email from the URL without a session", () => {
    const html = renderPurchase(
      `${SUBSCRIPTION_URL}&email=${encodeURIComponent("member@example.com")}`,
    );
    expect(html).not.toContain("/auth/login");
    expect(html).not.toMatch(DISABLED_BUTTON);
  });

  it("does not flash the sign-in prompt while the session is loading", () => {
    session.isPending = true;
    const html = renderPurchase(SUBSCRIPTION_URL);
    expect(html).not.toContain("/auth/login");
  });

  it("leaves one-off purchases alone for anonymous visitors", () => {
    const html = renderPurchase(`/purchase/${PRICE_ID}`);
    expect(html).not.toContain("/auth/login");
    expect(html).not.toMatch(DISABLED_BUTTON);
  });
});

describe("purchase page: one-off payer email", () => {
  const priceId = getPriceId("southNorthNets");

  beforeEach(() => {
    session.current = null;
    session.isPending = false;
  });

  it("disables Pay while the session is loading", () => {
    session.isPending = true;
    const html = renderPurchase(`/purchase/${PRICE_ID}`);
    expect(html).toMatch(DISABLED_BUTTON);
  });

  it("asks anonymous visitors to sign in for the South North nets", () => {
    const html = renderPurchase(`/purchase/${priceId}`, { priceId });
    expect(html).toContain("/auth/login?returnTo=");
    expect(html).toContain("to pay for this.");
    expect(html).toMatch(DISABLED_BUTTON);
  });

  it("lets signed-in visitors pay for the South North nets", () => {
    session.current = { user: { id: "u1", email: "member@example.com" } };
    const html = renderPurchase(`/purchase/${priceId}`, { priceId });
    expect(html).not.toContain("/auth/login");
    expect(html).not.toMatch(DISABLED_BUTTON);
  });
});

describe("purchase page: archived price", () => {
  it("shows a closed message and no Pay button", () => {
    const html = renderPurchase(`/purchase/${PRICE_ID}`, { closed: true });
    expect(html).toContain("Payments for this are now closed.");
    expect(html).not.toContain("<button");
  });
});
