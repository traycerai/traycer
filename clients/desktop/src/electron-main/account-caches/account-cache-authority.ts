import {
  chatPartBucketName,
  LEGACY_CHAT_PART_BUCKET,
  parseChatPartBucketName,
  type AccountCacheLeaseRequest,
  type AccountCacheLeaseResult,
} from "@traycer-clients/shared/auth/account-caches";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";

/** The ledger facts account caches follow (`DesktopStateService`). */
export interface AccountCacheLedger {
  accountCacheGeneration(accountId: string): number | null;
  provenAccountCacheFloor(hash: string): number | null;
  onCacheAuthorityChanged(listener: () => void): () => void;
}

/** Which account windows may read and write now (`DesktopStateAdmissions`). */
export interface AccountCacheAdmissions {
  current(): {
    readonly admissionId: number;
    readonly accountId: string | null;
  };
  onAdmission(listener: () => void): () => void;
}

/** The credential main holds on disk (`FileTokenStore`). */
export interface AccountCacheCredentials {
  /** The account and bearer the credentials file names now, or `null`. */
  current(): Promise<{
    readonly accountId: string;
    readonly token: string;
  } | null>;
  onChange(listener: () => void): () => void;
}

/** OS-backed encryption of the saved identity; never the renderer's bundled key. */
export interface IdentitySealer {
  available(): boolean;
  seal(plain: string): string;
  /** `null` when this machine cannot open it. */
  open(sealed: string): string | null;
}

/** The identity folder. `write` replaces a file whole and durably. */
export interface IdentityFiles {
  list(): Promise<readonly string[]>;
  read(name: string): Promise<string | null>;
  write(name: string, data: string): Promise<void>;
  remove(name: string): Promise<void>;
}

export interface AccountCacheAuthorityOptions {
  readonly ledger: AccountCacheLedger;
  readonly admissions: AccountCacheAdmissions;
  readonly credentials: AccountCacheCredentials;
  readonly sealer: IdentitySealer;
  readonly files: IdentityFiles;
  readonly notifyRevoked: (windowId: string, leaseId: string) => void;
  readonly broadcastChanged: () => void;
  readonly newLeaseId: () => string;
  readonly schedule: (delayMs: number, run: () => void) => () => void;
  /** Logged without the error itself: a filesystem error names the account's file. */
  readonly warn: (message: string, code: string | null) => void;
}

interface ChatPartsLease {
  readonly purpose: "chat-parts";
  readonly leaseId: string;
  readonly windowId: string;
  readonly accountId: string;
  readonly admissionId: number;
  readonly generation: number;
  readonly bucket: string;
  revoked: boolean;
}

interface IdentityLease {
  readonly purpose: "identity";
  readonly leaseId: string;
  readonly windowId: string;
  readonly accountId: string;
  readonly hash: string;
  readonly token: string;
  readonly generation: number;
  revoked: boolean;
}

type Lease = ChatPartsLease | IdentityLease;

interface SavedIdentity {
  readonly generation: number;
  readonly validatedAt: number;
  readonly sealed: string;
}

const IDENTITY_FORMAT_VERSION = 1;
const IDENTITY_FILE = /^([0-9a-f]{16})\.json(\.tmp)?$/;
const SWEEP_RETRY_MS = 30_000;

function identityFileName(hash: string): string {
  return `${hash}.json`;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : null;
}

function parseSavedIdentity(raw: string): SavedIdentity | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const formatVersion: unknown = Reflect.get(value, "formatVersion");
  const generation: unknown = Reflect.get(value, "generation");
  const validatedAt: unknown = Reflect.get(value, "validatedAt");
  const sealed: unknown = Reflect.get(value, "sealed");
  if (
    formatVersion !== IDENTITY_FORMAT_VERSION ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    typeof validatedAt !== "number" ||
    !Number.isFinite(validatedAt) ||
    typeof sealed !== "string"
  ) {
    return null;
  }
  return { generation, validatedAt, sealed };
}

/**
 * Main's authority over account caches, under the preference ledger.
 *
 * A window reads or writes an account's caches only under a lease for the
 * account's current cache generation, and main revokes a lease the moment
 * that generation ends. A chat-parts lease is also bound to the admission it
 * was granted under. An identity lease is bound to the credential main holds
 * on disk, checked again at every operation: a launch that has not published
 * its session yet can read what that credential saved, and a sibling's new
 * bearer for the same account ends the old one's reads and writes.
 *
 * A revoked chat-parts lease opens nothing more, and its window releases it
 * once what it started has settled. A bucket is offered for deletion only
 * when its generation is below the proven floor and no lease names it, so a
 * retired generation can never be opened again.
 *
 * Retirement is the ledger's own commit. Nothing here deletes by account or
 * by what a window last saw.
 */
export class AccountCacheAuthority {
  private readonly options: AccountCacheAuthorityOptions;
  private readonly leases = new Map<string, Lease>();
  private identityWork: Promise<void> = Promise.resolve();
  private cancelSweepRetry: (() => void) | null = null;
  private readonly stops: Array<() => void> = [];
  private disposed = false;

  constructor(options: AccountCacheAuthorityOptions) {
    this.options = options;
    this.stops.push(
      options.ledger.onCacheAuthorityChanged(() => this.revalidate()),
      options.admissions.onAdmission(() => this.revalidate()),
      options.credentials.onChange(() => this.revalidate()),
    );
    this.sweepIdentities();
  }

  async lease(
    windowId: string,
    request: AccountCacheLeaseRequest,
  ): Promise<AccountCacheLeaseResult> {
    if (this.disposed) return { kind: "held" };
    if (request.purpose === "chat-parts") {
      return this.leaseChatParts(windowId, request.accountId);
    }
    const credential = await this.currentCredential();
    if (this.disposed || credential?.token !== request.token)
      return { kind: "held" };
    const generation = this.options.ledger.accountCacheGeneration(
      credential.accountId,
    );
    if (generation === null) return { kind: "held" };
    const lease: IdentityLease = {
      purpose: "identity",
      leaseId: this.options.newLeaseId(),
      windowId,
      accountId: credential.accountId,
      hash: credentialAccountHash(credential.accountId),
      token: credential.token,
      generation,
      revoked: false,
    };
    this.leases.set(lease.leaseId, lease);
    return {
      kind: "granted",
      lease: {
        leaseId: lease.leaseId,
        accountId: lease.accountId,
        bucket: null,
      },
    };
  }

  release(windowId: string, leaseId: string): void {
    const lease = this.leases.get(leaseId);
    if (lease === undefined || lease.windowId !== windowId) return;
    this.leases.delete(leaseId);
    if (lease.revoked && lease.purpose === "chat-parts")
      this.options.broadcastChanged();
  }

  /** A closed window opens nothing more. */
  windowClosed(windowId: string): void {
    let released = false;
    for (const lease of [...this.leases.values()]) {
      if (lease.windowId !== windowId) continue;
      this.leases.delete(lease.leaseId);
      released = true;
    }
    if (released) this.options.broadcastChanged();
  }

  retiredBuckets(names: readonly string[]): readonly string[] {
    const named = new Set<string>();
    for (const lease of this.leases.values()) {
      if (lease.purpose === "chat-parts") named.add(lease.bucket);
    }
    return names.filter((name) => {
      if (named.has(name)) return false;
      if (name === LEGACY_CHAT_PART_BUCKET) return true;
      const bucket = parseChatPartBucketName(name);
      if (bucket === null) return false;
      const floor = this.options.ledger.provenAccountCacheFloor(
        bucket.accountHash,
      );
      return floor !== null && bucket.generation < floor;
    });
  }

  async readIdentity(
    windowId: string,
    leaseId: string,
  ): Promise<string | null> {
    if (!this.options.sealer.available()) return null;
    try {
      return await this.enqueue(async () => {
        const lease = await this.liveIdentity(windowId, leaseId);
        if (lease === null) return null;
        const saved = await this.readSaved(lease.hash);
        // Answered only while the lease still holds after the read.
        if (saved?.generation !== lease.generation) return null;
        if ((await this.liveIdentity(windowId, leaseId)) === null) return null;
        return this.options.sealer.open(saved.sealed);
      });
    } catch (error) {
      this.options.warn(
        "[account-caches] identity read failed",
        errorCode(error),
      );
      return null;
    }
  }

  async writeIdentity(
    windowId: string,
    leaseId: string,
    identity: string,
    validatedAt: number,
  ): Promise<void> {
    if (!this.options.sealer.available()) return;
    try {
      await this.enqueue(async () => {
        const lease = await this.liveIdentity(windowId, leaseId);
        if (lease === null) return;
        const saved = await this.readSaved(lease.hash);
        if (
          saved !== null &&
          saved.generation === lease.generation &&
          saved.validatedAt > validatedAt
        )
          return;
        if ((await this.liveIdentity(windowId, leaseId)) === null) return;
        await this.options.files.write(
          identityFileName(lease.hash),
          `${JSON.stringify({
            formatVersion: IDENTITY_FORMAT_VERSION,
            generation: lease.generation,
            validatedAt,
            sealed: this.options.sealer.seal(identity),
          })}\n`,
        );
      });
    } catch (error) {
      this.options.warn(
        "[account-caches] identity write failed",
        errorCode(error),
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const stop of this.stops.splice(0)) stop();
    this.cancelSweepRetry?.();
    this.cancelSweepRetry = null;
    this.leases.clear();
  }

  private leaseChatParts(
    windowId: string,
    accountId: string,
  ): AccountCacheLeaseResult {
    const admission = this.options.admissions.current();
    if (admission.accountId !== accountId) return { kind: "held" };
    const generation = this.options.ledger.accountCacheGeneration(accountId);
    if (generation === null) return { kind: "held" };
    const lease: ChatPartsLease = {
      purpose: "chat-parts",
      leaseId: this.options.newLeaseId(),
      windowId,
      accountId,
      admissionId: admission.admissionId,
      generation,
      bucket: chatPartBucketName(credentialAccountHash(accountId), generation),
      revoked: false,
    };
    this.leases.set(lease.leaseId, lease);
    return {
      kind: "granted",
      lease: {
        leaseId: lease.leaseId,
        accountId: lease.accountId,
        bucket: lease.bucket,
      },
    };
  }

  private async currentCredential(): Promise<{
    readonly accountId: string;
    readonly token: string;
  } | null> {
    try {
      return await this.options.credentials.current();
    } catch (error) {
      this.options.warn(
        "[account-caches] credentials unreadable",
        errorCode(error),
      );
      return null;
    }
  }

  /** The identity lease, while its generation and its credential both hold. */
  private async liveIdentity(
    windowId: string,
    leaseId: string,
  ): Promise<IdentityLease | null> {
    const lease = this.leases.get(leaseId);
    if (
      lease?.purpose !== "identity" ||
      lease.windowId !== windowId ||
      lease.revoked
    )
      return null;
    const credential = await this.currentCredential();
    if (
      lease.revoked ||
      credential?.token !== lease.token ||
      credential.accountId !== lease.accountId ||
      this.options.ledger.accountCacheGeneration(lease.accountId) !==
        lease.generation
    )
      return null;
    return lease;
  }

  private chatPartsHolds(lease: ChatPartsLease): boolean {
    const admission = this.options.admissions.current();
    return (
      admission.admissionId === lease.admissionId &&
      admission.accountId === lease.accountId &&
      this.options.ledger.accountCacheGeneration(lease.accountId) ===
        lease.generation
    );
  }

  private revalidate(): void {
    if (this.disposed) return;
    for (const lease of this.leases.values()) {
      if (lease.revoked) continue;
      if (lease.purpose === "chat-parts") {
        if (this.chatPartsHolds(lease)) continue;
        this.revoke(lease);
        continue;
      }
      if (
        this.options.ledger.accountCacheGeneration(lease.accountId) !==
        lease.generation
      ) {
        this.revoke(lease);
        continue;
      }
      void this.currentCredential().then((credential) => {
        if (!lease.revoked && credential?.token !== lease.token)
          this.revoke(lease);
      });
    }
    this.options.broadcastChanged();
    this.sweepIdentities();
  }

  private revoke(lease: Lease): void {
    lease.revoked = true;
    this.options.notifyRevoked(lease.windowId, lease.leaseId);
  }

  private async readSaved(hash: string): Promise<SavedIdentity | null> {
    const raw = await this.options.files.read(identityFileName(hash));
    return raw === null ? null : parseSavedIdentity(raw);
  }

  /**
   * Delete every saved identity whose generation the proven floor retired,
   * and every write a failed rename left behind. On the identity lane, so no
   * write is in flight while it looks.
   */
  private sweepIdentities(): void {
    void this.enqueue(async () => {
      if (this.disposed) return;
      let owed = false;
      for (const name of await this.options.files.list()) {
        const match = IDENTITY_FILE.exec(name);
        if (match === null) continue;
        if (match[2] !== undefined) {
          await this.options.files.remove(name);
          continue;
        }
        const floor = this.options.ledger.provenAccountCacheFloor(match[1]);
        if (floor === null) {
          owed = true;
          continue;
        }
        const raw = await this.options.files.read(name);
        if (raw === null) continue;
        const saved = parseSavedIdentity(raw);
        // An unreadable file cannot prove its generation, so it is retired.
        if (saved !== null && saved.generation >= floor) continue;
        await this.options.files.remove(name);
      }
      if (owed) this.retrySweep();
    }).catch((error: unknown) => {
      this.options.warn(
        "[account-caches] identity sweep failed",
        errorCode(error),
      );
      this.retrySweep();
    });
  }

  private retrySweep(): void {
    if (this.disposed || this.cancelSweepRetry !== null) return;
    this.cancelSweepRetry = this.options.schedule(SWEEP_RETRY_MS, () => {
      this.cancelSweepRetry = null;
      this.sweepIdentities();
    });
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.identityWork.then(run);
    this.identityWork = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
