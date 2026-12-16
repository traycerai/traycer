import type { AuthService } from "@/lib/auth/auth-service";
import { subscribeSignInMoved } from "@/lib/auth/sign-in-moves";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * This window's sign-in, as a key: it changes with every sign-in and sign-out,
 * the same account signing in again included (a new identity transition, a
 * new account commit, or a token of another session family), and never with
 * a refresh of the same session's token or a reset of any feed. Null while
 * signed out. A key, once replaced, never comes back.
 */
export function signInLifetimeKey(auth: AuthService): string | null {
  const chosen = auth.chosenSignIn();
  if (chosen.userId === null) return null;
  return JSON.stringify([
    chosen.userId,
    chosen.identityGeneration,
    chosen.accountGeneration,
    chosen.sessionFamily,
  ]);
}

/**
 * How many verified intervals this window has begun: each auth store
 * transition that regains the cloud verdict begins a new one, so a loss and a
 * restoration that land in one render still leave a new interval behind.
 * Followed from the first read for the rest of the window's life.
 */
let verifiedIntervals = 0;
let followingVerdicts = false;

function followVerifiedIntervals(): void {
  if (followingVerdicts) return;
  followingVerdicts = true;
  let wasVerified = verified();
  useAuthStore.subscribe((state) => {
    const now = authorizesCloudCapability(state.status);
    if (now && !wasVerified) verifiedIntervals += 1;
    wasVerified = now;
  });
}

/**
 * {@link signInLifetimeKey} within one verified interval: it also changes
 * every time the cloud verdict is regained, so nothing held in one interval is
 * shown in the next. Null while signed out or without a cloud verdict.
 */
export function verifiedSessionKey(auth: AuthService): string | null {
  followVerifiedIntervals();
  const signIn = signInLifetimeKey(auth);
  if (signIn === null || !verified()) return null;
  return JSON.stringify([signIn, verifiedIntervals]);
}

/**
 * Follows every move of the sign-in and every auth store transition, the two
 * places a viewer change or a loss of the cloud verdict is first seen.
 */
export function subscribeSignInLifetime(
  auth: AuthService,
  listener: () => void,
): () => void {
  const stopMoves = subscribeSignInMoved(auth, listener);
  const stopStore = useAuthStore.subscribe(listener);
  return () => {
    stopMoves();
    stopStore();
  };
}

/** One operation's sign-in, and whether it has ended since it began. */
export interface AuthLifetime {
  /** {@link signInLifetimeKey} when it began; null when it began signed out. */
  readonly signIn: string | null;
  /**
   * True once the sign-in was replaced or lost its cloud verdict since it
   * began, or when it began with neither. It never turns false again, so a
   * sign-in that moves away and back (A → B → A, or verified → lost →
   * verified) has still ended.
   */
  readonly ended: boolean;
  /**
   * Stops following the sign-in and drops `onEnd`; reading `ended` still
   * re-checks.
   */
  readonly dispose: () => void;
}

function verified(): boolean {
  return authorizesCloudCapability(useAuthStore.getState().status);
}

/**
 * Begins an {@link AuthLifetime} on the window's sign-in as it stands. It is
 * driven by the sign-in's moves and the auth store's transitions, not by
 * rendering, so a change undone before anything renders still ends it.
 * `onEnd` is called once, synchronously, in the transition that ends it, or
 * before this returns when it begins ended; never after `dispose()`. Dispose
 * it when the operation ends; an ended one has already stopped following.
 */
export function authLifetime(
  auth: AuthService,
  onEnd: (() => void) | null,
): AuthLifetime {
  const signIn = signInLifetimeKey(auth);
  let ended = false;
  let notify = onEnd;
  let stop: (() => void) | null = null;
  const end = (): void => {
    ended = true;
    stop?.();
    stop = null;
    const notifyOnce = notify;
    notify = null;
    notifyOnce?.();
  };
  const check = (): void => {
    if (!ended && (signInLifetimeKey(auth) !== signIn || !verified())) end();
  };
  if (signIn === null || !verified()) end();
  else stop = subscribeSignInLifetime(auth, check);
  return {
    signIn,
    get ended() {
      check();
      return ended;
    },
    dispose: () => {
      stop?.();
      stop = null;
      notify = null;
    },
  };
}
