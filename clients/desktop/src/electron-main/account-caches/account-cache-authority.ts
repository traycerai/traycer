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
  /** The bearer main's session holds now. */
  readonly currentToken: () => string | null;
  readonly sealer: IdentitySealer;
  readonly files: IdentityFiles;
  readonly notifyRevoked: (windowId: string, leaseId: string) => void;
  readonly broadcastChanged: () => void;
  readonly newLeaseId: () => string;
  readonly schedule: (delayMs: number, run: () => void) => () => void;
  readonly warn: (message: string, error: unknown) => void;
}

interface Lease {
  readonly leaseId: string;
  readonly windowId: string;
  readonly accountId: string;
  readonly hash: string;
  readonly admissionId: number;
  readonly generation: number;
  readonly bucket: string;
  revoked: boolean;
}

interface SavedIdentity {
  readonly generation: number;
  readonly validatedAt: number;
  readonly sealed: string;
}

const IDENTITY_FORMAT_VERSION = 1;
const IDENTITY_FILE = /^([0-9a-f]{16})\.json$/;
const SWEEP_RETRY_MS = 30_000;

function identityFileName(hash: string): string {
  return `${hash}.json`;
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
 * admitted account's current cache generation. Main revokes a lease the
 * moment its admission or generation ends, and a revoked lease reads and
 * writes nothing here. The window drops what it opened under it and then
 * releases it, so a bucket is offered for deletion only once no window can
 * open it again: a retired generation is never granted, and every lease that
 * named it has been released.
 *
 * Retirement is the ledger's own commit. Nothing here deletes by account or
 * by what a window last saw: a bucket or identity file goes only when its
 * generation is below the proven floor, so a late event for an older
 * credential cannot reach what a newer one keeps.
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
    );
    this.sweepIdentities();
  }

  lease(
    windowId: string,
    request: AccountCacheLeaseRequest,
  ): AccountCacheLeaseResult {
    const admission = this.options.admissions.current();
    if (this.disposed || admission.accountId !== request.accountId)
      return { kind: "held" };
    if (request.token !== null && this.options.currentToken() !== request.token)
      return { kind: "held" };
    const generation = this.options.ledger.accountCacheGeneration(
      request.accountId,
    );
    if (generation === null) return { kind: "held" };
    const hash = credentialAccountHash(request.accountId);
    const lease: Lease = {
      leaseId: this.options.newLeaseId(),
      windowId,
      accountId: request.accountId,
      hash,
      admissionId: admission.admissionId,
      generation,
      bucket: chatPartBucketName(hash, generation),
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

  release(windowId: string, leaseId: string): void {
    const lease = this.leases.get(leaseId);
    if (lease === undefined || lease.windowId !== windowId) return;
    this.leases.delete(leaseId);
    if (lease.revoked) this.options.broadcastChanged();
  }

  /** A closed or crashed window opens nothing more. */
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
    for (const lease of this.leases.values()) named.add(lease.bucket);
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
    const lease = this.liveLease(windowId, leaseId);
    if (lease === null || !this.options.sealer.available()) return null;
    const saved = await this.enqueue(() => this.readSaved(lease.hash));
    // Answered only while the lease still holds: a read that straddled a
    // retirement returns nothing.
    if (saved === null || this.liveLease(windowId, leaseId) === null)
      return null;
    if (saved.generation !== lease.generation) return null;
    return this.options.sealer.open(saved.sealed);
  }

  async writeIdentity(
    windowId: string,
    leaseId: string,
    identity: string,
    validatedAt: number,
  ): Promise<void> {
    if (!this.options.sealer.available()) return;
    await this.enqueue(async () => {
      const lease = this.liveLease(windowId, leaseId);
      if (lease === null) return;
      const saved = await this.readSaved(lease.hash);
      if (
        saved !== null &&
        saved.generation === lease.generation &&
        saved.validatedAt > validatedAt
      )
        return;
      if (this.liveLease(windowId, leaseId) === null) return;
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
  }

  async forgetIdentity(windowId: string, leaseId: string): Promise<void> {
    await this.enqueue(async () => {
      const lease = this.liveLease(windowId, leaseId);
      if (lease === null) return;
      const saved = await this.readSaved(lease.hash);
      if (saved?.generation !== lease.generation) return;
      await this.options.files.remove(identityFileName(lease.hash));
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const stop of this.stops.splice(0)) stop();
    this.cancelSweepRetry?.();
    this.cancelSweepRetry = null;
    this.leases.clear();
  }

  private liveLease(windowId: string, leaseId: string): Lease | null {
    const lease = this.leases.get(leaseId);
    if (lease === undefined || lease.windowId !== windowId || lease.revoked)
      return null;
    return this.holds(lease) ? lease : null;
  }

  private holds(lease: Lease): boolean {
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
      if (lease.revoked || this.holds(lease)) continue;
      lease.revoked = true;
      this.options.notifyRevoked(lease.windowId, lease.leaseId);
    }
    this.options.broadcastChanged();
    this.sweepIdentities();
  }

  private async readSaved(hash: string): Promise<SavedIdentity | null> {
    const raw = await this.options.files.read(identityFileName(hash));
    return raw === null ? null : parseSavedIdentity(raw);
  }

  /** Delete every saved identity whose generation the proven floor retired. */
  private sweepIdentities(): void {
    void this.enqueue(async () => {
      if (this.disposed) return;
      let owed = false;
      for (const name of await this.options.files.list()) {
        const match = IDENTITY_FILE.exec(name);
        if (match === null) continue;
        const floor = this.options.ledger.provenAccountCacheFloor(match[1]);
        if (floor === null) {
          owed = true;
          continue;
        }
        const raw = await this.options.files.read(name);
        const saved = raw === null ? null : parseSavedIdentity(raw);
        if (saved !== null && saved.generation >= floor) continue;
        if (raw === null) continue;
        // An unreadable file cannot prove its generation, so it is retired.
        await this.options.files.remove(name);
      }
      if (owed) this.retrySweep();
    }).catch((error: unknown) => {
      this.options.warn("[account-caches] identity sweep failed", error);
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
