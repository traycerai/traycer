import { redirect, type AnyContext } from "@tanstack/react-router";
import { hostedSignIn } from "@/lib/auth/hosted-sign-in";
import { admitsLocalPlane, type AuthState } from "@/stores/auth/auth-store";

export interface RouterAuthContext extends AnyContext {
  getAuthSnapshot: () => Pick<AuthState, "status">;
}

/**
 * Route guard for the app's own surfaces.
 *
 * Admits the `unverified` session (see `admitsLocalPlane`): those routes render
 * local data that must stay accessible while authn is unreachable.
 */
export function requireSignedIn(context: RouterAuthContext): void {
  if (admitsLocalPlane(context.getAuthSnapshot().status)) return;
  // The website keeps the address: `HostedSignInGate` covers it, and signing in
  // comes back to it.
  if (hostedSignIn()) return;
  // `redirect({ throw: true })` lets TanStack Router throw the Response
  // internally so we avoid a bare `throw <non-error>` at this call site.
  redirect({ to: "/", throw: true });
}
