import type {
  AccountCredentialDeletion,
  CredentialsMigrationOutcome,
  ITokenStore,
  SignInSaveResult,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  TokenRotateResult,
  TokenStoreChange,
} from "../../platform/runner-host";
import { storageIsFull } from "../../platform/storage-is-full";
import type { Disposable } from "../../platform/uri-callback";
import { sameSignInSession } from "../jwt-exp";
import { newSignInVersion } from "./browser-key";
import { SlotTooNewError, type WebSession } from "./record";
import { rotateWebSessionOnce, type WebSessionRotation } from "./rotate";
import {
  readWebSessionRecord,
  reloadForNewerSlot,
  subscribeWebSession,
  withWebSessionRecord,
} from "./slot";

/**
 * The web app's `ITokenStore` over the sign-in slot it shares with the
 * dashboard and with its own other tabs. It keeps no copy of the slot: another
 * tab can change it at any moment. One instance lives as long as its page.
 */
export class WebTokenStore implements ITokenStore {
  private readonly changeListeners = new Set<
    (change: TokenStoreChange) => void
  >();
  private seenToken = currentSession()?.token ?? null;
  private version = 0;
  private announcedVersion = 0;

  constructor(private readonly authnBaseUrl: string) {
    subscribeWebSession(() => this.announce());
  }

  async get(): Promise<StoredCredentials | null> {
    try {
      const { session } = readWebSessionRecord();
      return session === null ? null : credentialsOf(session);
    } catch (error) {
      if (error instanceof SlotTooNewError) reloadForNewerSlot(error);
      throw error;
    }
  }

  getSignInStorageLow(): Promise<boolean> {
    return Promise.resolve(false);
  }

  subscribeSignInStorageLow(): Disposable {
    return { dispose: () => undefined };
  }

  /**
   * Goes up whenever the stored token is no longer the one last seen, worked
   * out on each call: a caller compares it around a network call to drop an
   * answer that outlived its sign-in, and another tab's write counts before its
   * `storage` event arrives.
   */
  credentialVersion(): number {
    const token = currentSession()?.token ?? null;
    if (token !== this.seenToken) {
      this.seenToken = token;
      this.version += 1;
    }
    return this.version;
  }

  signedIn() {
    const held = currentSession();
    return held ? { userId: held.user.id, bearer: held.token } : null;
  }
  matches(userId: string | null, bearer: string): boolean {
    const session = currentSession();
    return (
      session !== null && session.user.id === userId && session.token === bearer
    );
  }

  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    this.changeListeners.add(listener);
    return {
      dispose: () => {
        this.changeListeners.delete(listener);
      },
    };
  }

  signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult> {
    return withWebSessionRecord(
      async (_record, publish): Promise<SignInSaveResult> => {
        publish({
          v: await newSignInVersion(),
          session: {
            token: tokens.token,
            refreshToken: tokens.refreshToken,
            savedAt: new Date().toISOString(),
            user: identity,
            rotationCode: null,
          },
        });
        return "saved";
      },
    );
  }

  async rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult> {
    let rotation: WebSessionRotation;
    try {
      rotation = await rotateWebSessionOnce({
        authnBaseUrl: this.authnBaseUrl,
        isExpected: (session) =>
          session.user.id === expected.userId &&
          session.token === expected.token,
      });
    } catch (error) {
      if (!storageIsFull(error)) throw error;
      // The slot still holds the last pair that fitted, so the session goes on
      // and the next renewal tries again.
      return rotateResult("disk-full", null);
    }
    switch (rotation.kind) {
      case "rotated":
        return rotateResult("applied", rotation.session);
      case "changed":
        if (rotation.session === null) return rotateResult("deleted", null);
        return rotateResult(
          rotation.session.user.id === expected.userId
            ? "superseded"
            : "user-mismatch",
          rotation.session,
        );
      case "ended":
        // Refused and, unlike in the other shells' stores, no longer kept: the
        // slot is empty, so it ends the session as a sign-out does.
        return rotateResult("deleted", null);
      case "retry":
        return rotateResult("refresh-network", null);
    }
  }

  delete(expectedToken: string | null | undefined): Promise<"kept" | void> {
    return withWebSessionRecord(async ({ session }, publish) => {
      if (
        expectedToken !== undefined &&
        (session?.token ?? null) !== expectedToken
      ) {
        return "kept";
      }
      if (session !== null) publish({ v: 1, session: null });
    });
  }

  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return withWebSessionRecord(async ({ session }, publish) => {
      if (session?.token !== expectedToken) return "kept";
      publish({ v: 1, session: null });
      return "deleted";
    });
  }

  /**
   * Compares the sign-in, not the token, so a renewal in between cannot keep a
   * signed-out person signed in.
   */
  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return withWebSessionRecord(
      async ({ session }, publish): Promise<AccountCredentialDeletion> => {
        const matches =
          expectedToken === undefined ||
          sameSignInSession(expectedToken, session?.token ?? null);
        if (session === null) {
          return matches
            ? { kind: "absent" }
            : { kind: "kept", credentials: null };
        }
        if (!matches || session.user.id !== accountId) {
          return { kind: "kept", credentials: credentialsOf(session) };
        }
        publish({ v: 1, session: null });
        return {
          kind: "deleted",
          accountId: session.user.id,
          token: session.token,
          refreshToken: session.refreshToken,
        };
      },
    );
  }

  /** There is nothing older on a web address. */
  migrateLegacyCredentials(): Promise<CredentialsMigrationOutcome> {
    return Promise.resolve("identity-unknown");
  }

  /**
   * A write that only sets or clears the retry code is not announced. Nor is a
   * newer build's record: it is not a sign-out, and the tab loads that build.
   */
  private announce(): void {
    try {
      readWebSessionRecord();
    } catch (error) {
      if (error instanceof SlotTooNewError) {
        reloadForNewerSlot(error);
        return;
      }
    }
    const version = this.credentialVersion();
    if (version === this.announcedVersion) return;
    this.announcedVersion = version;
    const userId = currentSession()?.user.id ?? null;
    const change: TokenStoreChange = {
      present: userId !== null,
      userId,
      revision: version,
    };
    for (const listener of this.changeListeners) listener(change);
  }
}

/**
 * The stored session, or `null` when there is none this build can use. For
 * noticing a change only: `get` tells an unreadable slot from an empty one.
 */
function currentSession(): WebSession | null {
  try {
    return readWebSessionRecord().session;
  } catch {
    return null;
  }
}

function credentialsOf(session: WebSession): StoredCredentials {
  return {
    token: session.token,
    refreshToken: session.refreshToken,
    savedAt: session.savedAt,
    user: session.user,
  };
}

function rotateResult(
  outcome: TokenRotateResult["outcome"],
  session: WebSession | null,
): TokenRotateResult {
  return {
    outcome,
    pair: session === null ? null : credentialsOf(session),
    diskPressure: null,
    rejection: null,
  };
}
