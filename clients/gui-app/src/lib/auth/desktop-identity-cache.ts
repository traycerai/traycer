import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  AccountCacheAuthority,
  AccountCacheLease,
} from "@traycer-clients/shared/auth/account-caches";
import { appLogger } from "@/lib/logger";
import {
  encodeProvisionalSnapshot,
  parseProvisionalSnapshot,
} from "./provisional-session-snapshot";

/** An identity lease a validation took when it started; `null` when main held it. */
export type PinnedIdentityLease = Promise<AccountCacheLease | null>;

/**
 * The desktop's last validated identity, kept by main under the preference
 * ledger and sealed with the OS keychain. It replaces both the provisional
 * snapshot and the verified-profile map there.
 *
 * Every read and write goes through an identity lease, which main grants for
 * the account whose credential it holds on disk, in that account's current
 * cache generation, while that credential's bearer is the one asked for. A
 * validation pins its lease when it starts, so a result that outlived its
 * bearer or a Clear is saved nowhere. Only a sign-out receipt or a Clear
 * retires a saved identity: a sign-out in this window releases the lease and
 * forgets what it read, nothing more.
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
    const lease = await this.pin(token);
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

  /** The lease a validation of `token` takes as it starts. */
  pin(token: string): PinnedIdentityLease {
    return this.authority.lease({ purpose: "identity", token }).then(
      (result) => (result.kind === "granted" ? result.lease : null),
      () => null,
    );
  }

  /** A pinned lease no identity will be saved under. */
  unpin(pinned: PinnedIdentityLease): void {
    void pinned.then((lease) => {
      if (lease !== null) this.release(lease);
    });
  }

  /**
   * Save `user` under the lease its validation pinned when it started at
   * `validatedAt`. Never throws: a lost write costs one slow launch.
   */
  remember(
    user: AuthenticatedUser,
    pinned: PinnedIdentityLease,
    validatedAt: number,
  ): void {
    void (async () => {
      const lease = await pinned;
      if (lease === null) return;
      try {
        const encoded = encodeProvisionalSnapshot(user);
        if (encoded !== null && lease.accountId === user.user.id)
          await this.authority.writeIdentity(
            lease.leaseId,
            encoded,
            validatedAt,
          );
      } finally {
        this.release(lease);
      }
    })().catch(() => {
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
