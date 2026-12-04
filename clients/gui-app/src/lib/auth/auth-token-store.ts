import { signOutSessionViaHttp } from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  ITokenStore,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
} from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { AUTH_ERROR_DISK_FULL } from "@traycer-clients/shared/auth/sign-in-storage";

export function sameSignInSession(
  expected: string | null,
  actual: string | null,
): boolean {
  if (expected === actual) return true;
  if (expected === null || actual === null) return false;
  const familyId = readAccessTokenFamilyId(expected);
  return familyId !== null && familyId === readAccessTokenFamilyId(actual);
}

/**
 * Renderer-side handle onto the shell's credentials-file token store.
 * The single machine-local `~/.traycer/cli/<env>/credentials` file is owned
 * by the shell (desktop main's `FileTokenStore`, reached over IPC); this wrapper
 * only serializes the mutating operations and exposes the typed seam.
 *
 * The store carries the FULL identity (`StoredCredentials`) and every
 * token *spend* happens inside `rotate` (under the file lock, in main) — the
 * renderer never refreshes a token itself. Interactive sign-in is `signIn`; the
 * file is destroyed only by `delete` (reachable from `AuthService.signOut()`).
 */
export class AuthTokenStore {
  private readonly tokenStore: ITokenStore;
  // Serializes the mutating operations. `signIn`/`rotate`/`delete` are dispatched
  // from independently-awaiting flows (sign-in finalization, sign-out, the
  // refresh scheduler), and the IPC layer gives no cross-call ordering guarantee.
  // The chain makes the last-dispatched mutation own the final request order; the
  // main-process file lock is the real cross-process guarantee, this just keeps
  // one renderer from racing its own two mutations onto it (e.g. a sign-out's
  // delete overtaking a still-in-flight sign-in). Reads never join the chain —
  // reads never lock, and a slow in-flight `rotate` must not stall a `get`.
  private opChain: Promise<unknown> = Promise.resolve();

  constructor(tokenStore: ITokenStore) {
    this.tokenStore = tokenStore;
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(op, op);
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Current credentials (full identity), or `null` when signed out. Never locks. */
  get(): Promise<StoredCredentials | null> {
    return this.tokenStore.get();
  }

  subscribeSignInStorageLow(listener: (low: boolean) => void): Disposable {
    return this.tokenStore.subscribeSignInStorageLow(listener);
  }

  getSignInStorageLow(): Promise<boolean> {
    return this.tokenStore.getSignInStorageLow();
  }

  /** Interactive create/replace — the device-flow sign-in. Main stamps the rest. */
  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<void> {
    return this.enqueue(async () => {
      const result = await this.tokenStore.signIn(tokens, identity);
      if (result === "disk-full") throw new Error(AUTH_ERROR_DISK_FULL);
    });
  }

  /** The locked adopt-or-refresh+commit; the refresh spend happens in main. */
  rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult> {
    return this.enqueue(() => this.tokenStore.rotate(expected));
  }

  /** Sign-out owns the captured pair across server revocation and local deletion. */
  delete(
    authnBaseUrl: string | null,
    expectedToken: string | null | undefined,
  ): Promise<"kept" | void> {
    return this.enqueue(async () => {
      if (authnBaseUrl === null && expectedToken !== undefined)
        return this.tokenStore.delete(expectedToken);
      const stored = await this.tokenStore.get();
      const token = stored?.token ?? null;
      if (
        expectedToken !== undefined &&
        !sameSignInSession(expectedToken, token)
      )
        return "kept";
      if (authnBaseUrl !== null && stored !== null)
        await signOutSessionViaHttp(authnBaseUrl, stored.refreshToken);
      return this.tokenStore.delete(token);
    });
  }

  /**
   * Compare-and-delete for undoing a superseded sign-in's write: destroys the
   * stored pair ONLY if it still holds exactly `expectedToken`. Forwarded as
   * ONE backing-store operation — the comparison and the delete are atomic at
   * the store's own authority (main's file lock), so a sibling window's
   * `signIn` can never be interleaved between them, and joining this
   * renderer's chain additionally orders it against our own mutations.
   * Resolves with what happened; a store fault rejects.
   */
  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return this.enqueue(() => this.tokenStore.deleteIfToken(expectedToken));
  }

  /**
   * Sign out the captured account and session. The final backing operation
   * compares both the account and the exact token under the lock.
   */
  deleteIfAccount(
    accountId: string,
    pendingToken: string | null,
    authnBaseUrl: string | null,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return this.enqueue(async () => {
      let removed: AccountCredentialDeletion;
      if (pendingToken === null) {
        return this.deleteCapturedAccount(
          accountId,
          authnBaseUrl,
          expectedToken,
        );
      }
      if (this.tokenStore.cancelPendingSignIn !== undefined) {
        removed = await this.tokenStore.cancelPendingSignIn(
          accountId,
          pendingToken,
        );
      } else {
        await this.tokenStore.deleteIfToken(pendingToken);
        const credentials = await this.tokenStore.get();
        return credentials === null
          ? { kind: "absent" }
          : { kind: "kept", credentials };
      }
      if (removed.kind === "deleted" && authnBaseUrl !== null) {
        await signOutSessionViaHttp(authnBaseUrl, removed.refreshToken);
      }
      return removed;
    });
  }

  private async deleteCapturedAccount(
    accountId: string,
    authnBaseUrl: string | null,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    let capturedToken = expectedToken ?? null;
    if (authnBaseUrl !== null || expectedToken === undefined) {
      const stored = await this.tokenStore.get();
      if (
        stored !== null &&
        stored.user.id === accountId &&
        (expectedToken === undefined ||
          sameSignInSession(expectedToken, stored.token))
      ) {
        capturedToken = stored.token;
      }
    }
    const removed = await this.tokenStore.deleteIfAccount(
      accountId,
      capturedToken,
    );
    if (authnBaseUrl === null) return removed;
    if (removed.kind === "deleted") {
      await signOutSessionViaHttp(authnBaseUrl, removed.refreshToken);
    } else if (
      removed.kind === "kept" &&
      removed.blockedByPendingSignIn !== true &&
      capturedToken !== null &&
      removed.credentials?.user.id === accountId &&
      sameSignInSession(capturedToken, removed.credentials.token)
    ) {
      // A refresh won the local compare, but the server sign-in is still the
      // one this request intended to end.
      await signOutSessionViaHttp(
        authnBaseUrl,
        removed.credentials.refreshToken,
      );
    }
    return removed;
  }

  get retiresAccountsInMain(): boolean {
    return this.tokenStore.retiresAccountsInMain === true;
  }

  /** Owned-watcher change subscription. */
  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    return this.tokenStore.subscribe(listener);
  }

  /**
   * One-time legacy→file migration. A startup one-shot: main single-flights
   * it and serializes its own store ops under the file lock, so it deliberately
   * does NOT join the mutation chain — it must not stall a sign-in behind its
   * several-second reconcile, and it never mutates through this renderer wrapper.
   */
  migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome> {
    return this.tokenStore.migrateLegacyCredentials(legacy);
  }
}
