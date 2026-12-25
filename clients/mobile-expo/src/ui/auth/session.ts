import { useSyncExternalStore } from "react";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import type { OpenFrameBearerSource } from "@traycer-clients/shared/auth/bearer-source";
import type { SignInRecovery } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  resolveShellLocalPlaneAdmission,
  type ShellAdmissionRefusal,
} from "@/hooks/auth/use-shell-local-plane-admission";
import {
  AUTH_ERROR_ACCOUNT_UNAVAILABLE,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
  AUTH_ERROR_STORE_UNAVAILABLE,
  AuthService,
} from "@/lib/auth/auth-service";
import { createStreamAuthRevalidator } from "@/lib/auth/stream-auth-revalidator";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { recordStep } from "../../native/diagnostics/record";
import { enterAccount, retireAccount } from "./account-scope";
import { environment } from "./environment";
import { openConnectorPage, runnerHost } from "./runner";
import { Network } from "./runner/plugins/network";

export { environment, openConnectorPage, runnerHost };

export const authService = new AuthService({ runnerHost });

/** One sign-in, from the server's yes until it ends. */
export interface SignedIn {
  readonly userId: string;
  /**
   * Aborts when this sign-in ends: a sign-out (before the stored tokens are
   * deleted), another account, or the server refusing the session.
   */
  readonly signal: AbortSignal;
  /** Always the newest token; throws once the sign-in has ended. */
  readonly credentials: OpenFrameBearerSource;
  /** Recovers a stream or call whose token a computer refused. */
  readonly revalidator: StreamAuthRevalidator & SignInRecovery;
  onBearerRotated(listener: () => void): () => void;
}

/**
 * What is known of a sign-in this phone holds but has not opened. `unanswered`:
 * the server could not be asked, and the service keeps trying by itself.
 */
export type StoredSignIn = "none" | "checking" | "unanswered";

export type SessionView =
  | { readonly kind: "starting" }
  | { readonly kind: "signed-in"; readonly signedIn: SignedIn }
  | { readonly kind: "signing-out" }
  /** `refusal` says why a stored sign-in cannot open the app. */
  | {
      readonly kind: "signed-out";
      readonly refusal: ShellAdmissionRefusal | null;
      readonly stored: StoredSignIn;
    };

let view: SessionView = { kind: "starting" };
let live: { readonly signedIn: SignedIn; end(): void } | null = null;
const listeners = new Set<() => void>();

function show(next: SessionView): void {
  view = next;
  for (const listener of Array.from(listeners)) listener();
}

function begin(userId: string, source: OpenFrameBearerSource): SignedIn {
  const lifetime = new AbortController();
  const provider = authService.getRequestContextProvider();
  const signedIn: SignedIn = {
    userId,
    signal: lifetime.signal,
    credentials: {
      identity: { userId },
      getBearerToken() {
        if (lifetime.signal.aborted) throw new Error("Sign in again.");
        return source.getBearerToken();
      },
    },
    revalidator: createStreamAuthRevalidator(authService),
    onBearerRotated: (listener) =>
      provider.onBearerRotated((changed) => {
        if (changed && !lifetime.signal.aborted) listener();
      }),
  };
  live = { signedIn, end: () => lifetime.abort() };
  return signedIn;
}

function endLive(): void {
  const ended = live;
  live = null;
  ended?.end();
}

/** How long a check of the stored sign-in holds the person up. */
const CHECK_LIMIT_MS = 8_000;

/** The server's own answers, so asking again would change nothing. */
const answers = new Set<string | null>([
  AUTH_ERROR_ACCOUNT_UNAVAILABLE,
  AUTH_ERROR_SESSION_EXPIRED,
  AUTH_ERROR_SIGNED_OUT_EVERYWHERE,
]);

let stored: StoredSignIn = "none";
/** Whose sign-in this phone holds, opened or not. */
let storedUserId: string | null = null;

/** Reads the auth store, which `AuthService` commits before it notifies. */
function follow(): void {
  if (view.kind === "signing-out") return;
  const state = useAuthStore.getState();
  const context = authService.getRequestContextProvider().current();
  const userId =
    state.status === "signed-in" && context !== null
      ? context.identity.userId
      : null;
  if (live !== null && live.signedIn.userId !== userId) endLive();
  // Only a sign-out names the account that left. A sign-in that expired, or an
  // attempt that failed, keeps what this phone holds for it.
  if (state.status === "signed-out" && state.signedOutCause === "retired") {
    // The service can name only an account it opened in this run.
    const left = state.namedRetirementAccountId ?? storedUserId;
    if (left !== null) retireAccount(left);
    storedUserId = null;
    stored = "none";
  }
  if (answers.has(authService.getLastError())) stored = "none";
  if (context !== null && userId !== null) {
    stored = "none";
    storedUserId = userId;
    enterAccount(userId);
    if (live === null)
      show({
        kind: "signed-in",
        signedIn: begin(userId, context.credentials),
      });
    return;
  }
  const { refusal } = resolveShellLocalPlaneAdmission(
    state.status,
    runnerHost.hasLocalHost,
    state.hostRefusedHeldBearer,
  );
  // A sign-in under way keeps the sentence that sent the person here.
  const kept =
    state.status === "signing-in" && view.kind === "signed-out"
      ? view.refusal
      : refusal;
  if (
    view.kind !== "signed-out" ||
    view.refusal !== kept ||
    view.stored !== stored
  )
    show({ kind: "signed-out", refusal: kept, stored });
}

/**
 * Asks the server about the stored sign-in and calls `settled` once: when it is
 * decided, or at the limit. The service goes on after the limit, and `follow`
 * hears an answer that comes late.
 */
function check(settled: () => void): void {
  let waiting = true;
  const settle = () => {
    if (!waiting) return;
    waiting = false;
    clearTimeout(limit);
    const held =
      storedUserId !== null ||
      authService.getLastError() === AUTH_ERROR_STORE_UNAVAILABLE;
    stored = held ? "unanswered" : "none";
    settled();
    if (stored === "unanswered")
      recordStep("Sign-in", "the stored sign-in could not be checked");
  };
  const limit = setTimeout(settle, CHECK_LIMIT_MS);
  void authService.start().finally(settle);
}

let started = false;

/** Restores the stored sign-in, once, on the first screen. */
export function startSession(): void {
  if (started) return;
  started = true;
  void runnerHost.tokenStore.get().then(
    (credentials) => {
      storedUserId ??= credentials?.user.id ?? null;
    },
    () => undefined,
  );
  check(() => {
    // Heard before `follow`, so the saved choices a screen reads as it mounts
    // are already the new account's.
    startAccountPreferenceEdge({ onLaterEdge: () => undefined });
    useAuthStore.subscribe(follow);
    authService.onErrorChange(() => {
      if (stored !== "none") follow();
    });
    follow();
    runnerHost.onSystemResumed(checkAgain);
    void Network.addListener("networkStatusChange", ({ connected }) => {
      if (connected) checkAgain();
    });
  });
}

/** Checks a stored sign-in the server has not answered for, without waiting. */
export function checkAgain(): void {
  if (stored !== "unanswered") return;
  if (useAuthStore.getState().status === "signing-in") return;
  authService.clearLastError();
  stored = "checking";
  follow();
  check(follow);
}

/** False when the sign-in is still stored on this phone. */
export async function signOut(): Promise<boolean> {
  const run = authService.prepareSignOut();
  endLive();
  show({ kind: "signing-out" });
  let signedOut = false;
  try {
    signedOut = await run();
  } finally {
    view = { kind: "starting" };
    follow();
  }
  return signedOut;
}

export function useSession(): SessionView {
  return useSyncExternalStore(subscribeSession, currentSession);
}

function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function currentSession(): SessionView {
  return view;
}
