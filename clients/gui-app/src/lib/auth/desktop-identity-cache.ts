import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  AccountCacheAuthority,
  AccountCacheLease,
  IdentityFence,
} from "@traycer-clients/shared/auth/account-caches";
import { appLogger } from "@/lib/logger";
import {
  encodeProvisionalSnapshot,
  parseProvisionalSnapshot,
} from "./provisional-session-snapshot";

/**
 * The desktop's last validated identity, kept by main under the preference
 * ledger and sealed with the OS keychain. It replaces both the provisional
 * snapshot and the verified-profile map there.
 *
 * A read goes through an identity lease, which main grants for the account
 * whose credential it holds on disk, in that account's current cache
 * generation, while that credential's bearer is the one asked for. A
 * validation takes a fence from main before its request goes out, and main
 * saves what it returns only in the generation the account had then, while
 * the file holds the bearer it validated: a result that outlived its bearer or
 * a Clear is saved nowhere, and one never saved leaves nothing behind. Only a
 * sign-out receipt or a Clear retires a saved identity: a sign-out in this
 * window releases the lease and forgets what it read, nothing more.
 */
export class DesktopIdentityCache {
  private readonly authority: AccountCacheAuthority;
  private primed: {
    readonly accountId: string;
    readonly user: AuthenticatedUser;
    readonly lease: AccountCacheLease;
  } | null = null;
  private readonly stopRevoked: () => void;

  constructor(authority: AccountCacheAuthority) {
    this.authority = authority;
    this.stopRevoked = authority.onRevoked((leaseId) => {
      if (this.primed?.lease.leaseId === leaseId) this.drop();
    });
  }

  /**
   * The identity saved for `accountId` under the credential `token`; `null`
   * when main keeps none for it now. It stays available to {@link savedUser}
   * until its lease ends or this window signs out.
   */
  async read(
    accountId: string,
    token: string,
  ): Promise<AuthenticatedUser | null> {
    const lease = await this.authority
      .lease({ purpose: "identity", token })
      .then(
        (result) => (result.kind === "granted" ? result.lease : null),
        () => null,
      );
    if (lease === null) return null;
    let raw: string | null = null;
    if (lease.accountId === accountId) {
      try {
        raw = await this.authority.readIdentity(lease.leaseId);
      } catch {
        appLogger.warn("[auth] saved identity unreadable", {});
      }
    }
    const user = raw === null ? null : parseProvisionalSnapshot(raw, accountId);
    if (user === null) {
      this.release(lease);
      return null;
    }
    this.drop();
    this.primed = { accountId, user, lease };
    return user;
  }

  /** The identity {@link read} last returned for `accountId`, while its lease holds. */
  savedUser(accountId: string): AuthenticatedUser | null {
    return this.primed?.accountId === accountId ? this.primed.user : null;
  }

  /** The fence a validation takes before its request goes out; `null` when main gave none. */
  fence(): Promise<IdentityFence | null> {
    return this.authority.identityFence().catch(() => null);
  }

  /**
   * Save `user`, which a validation of `token` fenced by `fence` returned.
   * Never throws: a lost write costs one slow launch.
   */
  remember(user: AuthenticatedUser, token: string, fence: IdentityFence): void {
    const encoded = encodeProvisionalSnapshot(user);
    if (encoded === null) return;
    void this.authority
      .writeIdentity(fence, token, user.user.id, encoded)
      .catch(() => {
        appLogger.warn("[auth] saved identity write failed", {});
      });
  }

  /** This window no longer shows the identity it read. */
  drop(): void {
    const primed = this.primed;
    this.primed = null;
    if (primed !== null) this.release(primed.lease);
  }

  dispose(): void {
    this.stopRevoked();
    this.drop();
  }

  private release(lease: AccountCacheLease): void {
    void this.authority.release(lease.leaseId).catch(() => {
      // Main releases a closed window's leases itself.
    });
  }
}
