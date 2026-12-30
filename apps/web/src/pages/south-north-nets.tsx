import { getPriceId } from "@/lib/stripe-env";
import { Navigate } from "react-router";

/**
 * Unlisted short link for the one-off net session at South North CC.
 *
 * Goes via login so that every payment carries the payer's email: the
 * purchase page only knows who is paying when they are signed in. The login
 * page sends anyone already signed in straight on to `returnTo`.
 */
export function Component() {
  const returnTo = `/purchase/${getPriceId("southNorthNets")}`;
  return (
    <Navigate
      to={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
      replace
    />
  );
}
