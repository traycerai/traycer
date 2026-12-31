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
import type { Disposable } from "../../platform/uri-callback";
import { sameSignInSession } from "../jwt-exp";
import { newSignInVersion } from "./browser-key";
import { SlotTooNewError, type WebSession } from "./record";
import { rotateWebSessionOnce } from "./rotate";
import {
  emptyEndedSlot,
  endWebSessionFamily,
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
    emptyLeftover();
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

  async signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult> {
    // Before the lock, which must not wait for the key's database.
    const v = await newSignInVersion();
    return withWebSessionRecord(
      async (_record, publish): Promise<SignInSaveResult> => {
        publish({
          v,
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
    const rotation = await rotateWebSessionOnce({
      authnBaseUrl: this.authnBaseUrl,
      isExpected: (session) =>
        session.user.id === expected.userId && session.token === expected.token,
    });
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

  async delete(
    expectedToken: string | null | undefined,
  ): Promise<"kept" | void> {
    const removed = await this.endSignIn(null, expectedToken);
    if (removed.kind === "kept") return "kept";
  }

  deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return withWebSessionRecord(async ({ session }, publish) => {
      if (session?.token !== expectedToken) return "kept";
      publish({ v: 1, session: null });
      return "deleted";
    });
  }

  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return this.endSignIn(accountId, expectedToken);
  }

  /**
   * The person's own sign-out. It is about the sign-in, not the exact pair: a
   * renewal replaces the pair and keeps the family. Another sign-in, also one of
   * the same person, is another family and is kept.
   */
  private async endSignIn(
    accountId: string | null,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    const isNamed = (session: WebSession | null): boolean =>
      (session === null ||
        accountId === null ||
        session.user.id === accountId) &&
      (expectedToken === undefined ||
        sameSignInSession(expectedToken, session?.token ?? null));
    const { session: seen } = readWebSessionRecord();
    const isSeen = seen !== null && isNamed(seen);
    // Before the lock: a tab closed while it waits has still signed out.
    if (isSeen) endWebSessionFamily(seen.token);
    return withWebSessionRecord(
      async (
        { session },
        publish,
        isReplaced,
      ): Promise<AccountCredentialDeletion> => {
        if (session !== null && isNamed(session)) {
          publish({ v: 1, session: null });
          // Again, or for the first time: emptying the slot made room for it.
          endWebSessionFamily(session.token);
          return deletionOf(session);
        }
        if (session !== null) {
          return { kind: "kept", credentials: credentialsOf(session) };
        }
        if (isReplaced) return { kind: "kept", credentials: null };
        if (isSeen) return deletionOf(seen);
        return isNamed(null)
          ? { kind: "absent" }
          : { kind: "kept", credentials: null };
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
    emptyLeftover();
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

/** What stays when it fails cannot be used, and the next look tries again. */
function emptyLeftover(): void {
  emptyEndedSlot().catch(() => undefined);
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

function deletionOf(session: WebSession): AccountCredentialDeletion {
  return {
    kind: "deleted",
    accountId: session.user.id,
    token: session.token,
    refreshToken: session.refreshToken,
  };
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
