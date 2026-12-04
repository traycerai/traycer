import { useEffect, useLayoutEffect, useRef } from "react";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthStatus,
  type SignedOutCause,
} from "@/stores/auth/auth-store";

/**
 * Discriminated transition classification emitted by `useAuthIdentityTransition`.
 *
 * - `signedIn` - the identity became signed-in. On the component's very first
 *   render `isInitialMount` is `true`; on a transition from `signed-out` /
 *   `signing-in` to `signed-in` it is `false`.
 * - `signedOut` - the identity dropped out entirely (an explicit sign-out, or
 *   a credentials file that is gone). NOT a token rejection or an unreachable
 *   authn: those leave the stored identity in place as `unverified`, and the
 *   account-scoped stores this drives must stay bound to it.
 * - `userSwitched` - the identity stayed `signed-in` but the ACCOUNT changed
 *   out from under the component (a new user took over the session).
 *
 * Idle renders - no change, or changes inside the same signed-in identity -
 * do not fire the callback at all.
 *
 * The carried value is `userId`, the CANONICAL account id, and the field is
 * named for it. It used to be the email, which reads as an identity and is
 * not one: two distinct accounts can present the same address, and for that
 * pair `prior !== next` is false, so `userSwitched` never fires, no persisted
 * store is reset or retargeted, and the incoming account silently inherits the
 * outgoing account's state. Everything keyed off this value is account-scoped
 * (surface host pins, composer run settings and harness memory, worktree
 * intent, epic canvas, landing terminals, reading positions, GitHub mention
 * filters), and host ids in particular are account-scoped, so an inherited pin
 * names a host the new fleet does not contain.
 *
 * Renaming rather than adding an overload deliberately: an optional
 * "identity key" beside an `email` field is the shape that produced the split
 * in the first place, where two of eleven bridges passed a userId into a
 * parameter called `email` and the rest passed an address.
 */
export type AuthIdentityTransition =
  | {
      readonly kind: "signedIn";
      readonly userId: string | null;
      readonly isInitialMount: boolean;
    }
  | { readonly kind: "signedOut" }
  | { readonly kind: "userSwitched"; readonly userId: string | null };

/** The identity one classification compares the next against. */
export interface AuthIdentity {
  readonly status: AuthStatus;
  readonly userId: string | null;
}

/**
 * One classification of the identity `next` against `prior` (`null` before
 * the first one): the transition it makes, if any, and the identity the next
 * classification compares against. Shared by `useAuthIdentityTransition` and
 * by a subscriber that has to see a transition at the store write itself, so
 * the two can never disagree on what a transition is.
 */
export function classifyAuthIdentity(
  prior: AuthIdentity | null,
  next: AuthIdentity,
  signedOutCause: SignedOutCause | null,
  isInitialMount: boolean,
): {
  readonly transition: AuthIdentityTransition | null;
  readonly compareNextAgainst: AuthIdentity | null;
} {
  // Classified on IDENTITY PRESENCE, not on a cloud verdict. `unverified`
  // holds a stored identity read from disk - the same account, the same
  // `userId` - so an identity has NOT dropped out when a cold start cannot
  // reach authn or a refresh is rejected.
  //
  // Both directions matter. Treating `unverified` as absent would fire
  // `signedOut` on a rejection and PURGE the account-scoped local stores
  // (reading positions are deleted from disk outright), which is exactly
  // the in-progress local access a rejection must not tear down. And on an
  // offline cold start it would never fire `signedIn` at all, so the app
  // would mount with no composer settings, worktree memory, epic canvas or
  // reading positions bound - a half-working shell over the local plane.
  //
  // Consumers that genuinely need a live CLOUD session gate on
  // `status === "signed-in"` themselves (see `notifications-session-provider`),
  // which is the right place for that question.
  // Withdrawn UI projections can leave the same account on disk. Keep its
  // prior identity until the owner is confirmed absent or a different owner
  // arrives. This also holds a sign-in attempt while it is still in flight.
  if (
    next.status === "signing-in" ||
    (next.status === "signed-out" && signedOutCause === "attempt-failed")
  ) {
    return { transition: null, compareNextAgainst: prior };
  }

  const hasIdentity = admitsLocalPlane(next.status);
  const hadIdentity = prior !== null && admitsLocalPlane(prior.status);

  if (!hadIdentity && hasIdentity) {
    return {
      transition: { kind: "signedIn", userId: next.userId, isInitialMount },
      compareNextAgainst: next,
    };
  }
  if (hadIdentity && !hasIdentity) {
    return { transition: { kind: "signedOut" }, compareNextAgainst: next };
  }
  if (hadIdentity && hasIdentity && prior.userId !== next.userId) {
    return {
      transition: { kind: "userSwitched", userId: next.userId },
      compareNextAgainst: next,
    };
  }
  // A later credentials read can confirm retirement while the UI is
  // already signed out.
  return { transition: null, compareNextAgainst: next };
}

/**
 * Watches the authenticated identity `(status, userId)` across renders and
 * invokes `onTransition` whenever it changes in a meaningful way. Centralizes
 * the previous-ref bookkeeping that renderer lifecycle bridges otherwise
 * re-implement in parallel.
 *
 * The callback is captured by ref so changing its identity on every render
 * does not retrigger the classification effect; only `(status, userId)` do.
 */
export function useAuthIdentityTransition(
  status: AuthStatus,
  userId: string | null,
  onTransition: (transition: AuthIdentityTransition) => void,
): void {
  const previous = useRef<AuthIdentity | null>(null);
  // Whether this hook has classified ANY render yet - tracked apart from
  // `previous`, which the held-attempt branch below deliberately rewinds to
  // `null` on a first render in `signing-in`. Deriving "initial mount" from
  // `previous` alone reported the settled `signed-in` that ENDS an
  // interactive attempt as an initial mount, which the documented
  // `signing-in` -> `signed-in` transition is not.
  const hasClassified = useRef(false);
  const callbackRef = useRef(onTransition);
  // Read from the store rather than taken as a parameter: the twelve bridges
  // pass `(status, userId)` selected from this same store, and the cause is a
  // fact ABOUT `status` that only the reducer writing `signed-out` can know.
  // It is set in the same `set()` as the status, so the classification
  // effect always sees the pair together.
  const signedOutCause = useAuthStore((state) => state.signedOutCause);
  // `useLayoutEffect` keeps the ref write out of the render phase (eslint
  // react-hooks flags ref mutation during render) while still happening
  // synchronously before the classification effect below fires.
  useLayoutEffect(() => {
    callbackRef.current = onTransition;
  }, [onTransition]);

  useEffect(() => {
    const isInitialMount = !hasClassified.current;
    hasClassified.current = true;
    const { transition, compareNextAgainst } = classifyAuthIdentity(
      previous.current,
      { status, userId },
      signedOutCause,
      isInitialMount,
    );
    previous.current = compareNextAgainst;
    if (transition !== null) callbackRef.current(transition);
  }, [status, userId, signedOutCause]);
}
