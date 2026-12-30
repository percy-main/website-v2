# Decision 064: Record every Stripe purchase as a charge, with or without a member

**Date:** 2026-12-30
**Status:** Accepted

## Decision

Every successful one-off Stripe payment is recorded in `charge`, including
products with no dedicated webhook handler (nets, one-off sessions, donations,
Stripe Payment Links). `charge.member_id` is nullable: a payment from someone
who isn't signed in, or whose email matches no member, is recorded with no
member. Pay-what-you-like prices get type `donation`, everything else gets the
new type `purchase`.

## Problem

The webhook only recorded memberships, sponsorships and junior or other club
charges. Anything else sold through `/purchase` existed only in Stripe, so it
was missing from the payer's Payments tab and from the treasurer's income.
`charge.member_id` was `NOT NULL`, but `/purchase` doesn't require sign-in, so
recording only member purchases would have left the treasurer's totals quietly
short.

## Options considered

1. **Nullable `charge.member_id` (chosen).**
2. **A separate `purchase` table.** Keeps `charge` strictly per-member.
3. **Require sign-in for every purchase.** Every payment then has a member.
4. **Record member purchases only**, and leave the rest in Stripe.

## Rationale

The Payments tab, the treasurer's income and the admin charge list already read
`charge`, so one nullable column puts purchases in all three. Per-member
features (outstanding balances, chasing, financial relief) join `member` or
filter by member ID, so rows without one don't reach them.

## Rejected alternatives

- **Separate table:** each of those three readers would need to union two
  tables. Worth revisiting if purchases need their own data, such as attendee
  names or stock.
- **Require sign-in:** puts an account between a supporter and a donation. It
  is still used for individual products where we need to know who paid.
- **Member purchases only:** the treasurer's figures would be wrong with
  nothing to show it.
