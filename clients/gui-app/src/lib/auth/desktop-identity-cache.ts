import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  AccountCacheAuthority,
  AccountCacheLease,
} from "@traycer-clients/shared/auth/account-caches";
import { appLogger, describeLogError } from "@/lib/logger";
import {
  encodeProvisionalSnapshot,
  parseProvisionalSnapshot,
} from "./provisional-session-snapshot";

interface HeldLease {
  readonly accountId: string;
  readonly token: string;
  readonly lease: AccountCacheLease;
}

/**
 * The desktop's last validated identity, kept by main under the preference
 * ledger and sealed with the OS keychain. It replaces both the provisional
 * snapshot and the verified-profile map there.
 *
 * Every read and write goes through a lease main grants only for the admitted
 * account, in its current cache generation, while main holds the same bearer.
 * So a validation that outlived its credential writes nothing under the next
 * one, and what a read returned stops being used once its lease is revoked:
 * a sign-out receipt or a Clear ends the generation the identity was read in.
 */
export class DesktopIdentityCache {
  private readonly authority: AccountCacheAuthority;
  private held: HeldLease | null = null;
  private requesting: {
    readonly accountId: string;
    readonly token: string;
    readonly lease: Promise<AccountCacheLease | null>;
  } | null = null;
  private primed: {
    readonly accountId: string;
    readonly user: AuthenticatedUser;
    readonly leaseId: string;
  } | null = null;
  private readonly stopRevoked: () => void;

  constructor(authority: AccountCacheAuthority) {
    this.authority = authority;
    this.stopRevoked = authority.onRevoked((leaseId) => {
      if (this.held?.lease.leaseId !== leaseId) return;
      this.dropHeld();
    });
  }

  /**
   * The identity saved for `accountId`, read under a lease bound to `token`;
   * `null` when main holds none for it now. It stays available to
   * {@link savedUser} until that lease ends.
   */
  async read(
    accountId: string,
    token: string,
  ): Promise<AuthenticatedUser | null> {
    const lease = await this.leaseFor(accountId, token);
    if (lease === null) return null;
    let raw: string | null;
    try {
      raw = await this.authority.readIdentity(lease.leaseId);
    } catch (error) {
      appLogger.warn("[auth] saved identity unreadable", {
        error: describeLogError(error),
      });
      return null;
    }
    // Applied only while the lease it was read under holds.
    if (raw === null || this.held?.lease !== lease) return null;
    const user = parseProvisionalSnapshot(raw, accountId);
    if (user === null) return null;
    this.primed = { accountId, user, leaseId: lease.leaseId };
    return user;
  }

  /** The identity {@link read} last returned for `accountId`, while its lease holds. */
  savedUser(accountId: string): AuthenticatedUser | null {
    return this.primed?.accountId === accountId ? this.primed.user : null;
  }

  /**
   * Save `user`, validated with `token` by a validation that started at
   * `validatedAt`. Never throws: a lost write costs one slow launch.
   */
  remember(user: AuthenticatedUser, token: string, validatedAt: number): void {
    void this.write(user, token, validatedAt).catch((error: unknown) => {
      appLogger.warn("[auth] saved identity write failed", {
        error: describeLogError(error),
      });
    });
  }

  /** Remove what this credential saved, as the provisional snapshot's clear did. */
  forget(accountId: string, token: string): void {
    this.primed = null;
    void (async () => {
      const lease = await this.leaseFor(accountId, token);
      if (lease !== null) await this.authority.forgetIdentity(lease.leaseId);
    })().catch((error: unknown) => {
      appLogger.warn("[auth] saved identity clear failed", {
        error: describeLogError(error),
      });
    });
  }

  dispose(): void {
    this.stopRevoked();
    this.dropHeld();
  }

  private async write(
    user: AuthenticatedUser,
    token: string,
    validatedAt: number,
  ): Promise<void> {
    const encoded = encodeProvisionalSnapshot(user);
    const lease = await this.leaseFor(user.user.id, token);
    if (lease === null) return;
    if (encoded === null) {
      await this.authority.forgetIdentity(lease.leaseId);
      return;
    }
    await this.authority.writeIdentity(lease.leaseId, encoded, validatedAt);
  }

  private async leaseFor(
    accountId: string,
    token: string,
  ): Promise<AccountCacheLease | null> {
    const held = this.held;
    if (held !== null && held.accountId === accountId && held.token === token)
      return held.lease;
    const pending = this.requesting;
    if (
      pending !== null &&
      pending.accountId === accountId &&
      pending.token === token
    )
      return pending.lease;
    const lease = this.request(accountId, token);
    this.requesting = { accountId, token, lease };
    try {
      return await lease;
    } finally {
      this.settleRequest(lease);
    }
  }

  private settleRequest(lease: Promise<AccountCacheLease | null>): void {
    if (this.requesting?.lease === lease) this.requesting = null;
  }

  private async request(
    accountId: string,
    token: string,
  ): Promise<AccountCacheLease | null> {
    const result = await this.authority.lease({ accountId, token });
    if (result.kind === "held") return null;
    this.dropHeld();
    this.held = { accountId, token, lease: result.lease };
    return result.lease;
  }

  private dropHeld(): void {
    const held = this.held;
    if (held === null) return;
    this.held = null;
    if (this.primed?.leaseId === held.lease.leaseId) this.primed = null;
    void this.authority.release(held.lease.leaseId).catch(() => {
      // Main releases a closed window's leases itself.
    });
  }
}
