import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatPartBucketName,
  LEGACY_CHAT_PART_BUCKET,
  type AccountCacheLeaseResult,
} from "@traycer-clients/shared/auth/account-caches";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { DesktopAuthSessionSnapshot } from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../desktop-state/desktop-state-service";
import {
  FakeClock,
  RecordingLogger,
} from "../../desktop-state/__tests__/desktop-state-test-support";
import {
  AccountCacheAuthority,
  type IdentityFiles,
} from "../account-cache-authority";

const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const HASH_A = credentialAccountHash(ACCOUNT_A);
const HASH_B = credentialAccountHash(ACCOUNT_B);
const WINDOW = "window-1";

function signedIn(userId: string, token: string): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    credentialVersion: 0,
  };
}

/** The identity folder in memory; a test can hold a read open. */
class MemoryIdentityFiles implements IdentityFiles {
  readonly saved = new Map<string, string>();
  heldRead: Promise<void> | null = null;

  list(): Promise<readonly string[]> {
    return Promise.resolve([...this.saved.keys()]);
  }

  async read(name: string): Promise<string | null> {
    const value = this.saved.get(name) ?? null;
    if (this.heldRead !== null) await this.heldRead;
    return value;
  }

  write(name: string, data: string): Promise<void> {
    this.saved.set(name, data);
    return Promise.resolve();
  }

  remove(name: string): Promise<void> {
    this.saved.delete(name);
    return Promise.resolve();
  }
}

const directories: string[] = [];
const authorities: AccountCacheAuthority[] = [];

afterEach(async () => {
  for (const authority of authorities.splice(0)) authority.dispose();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function boot() {
  const directory = await mkdtemp(join(tmpdir(), "account-caches-"));
  directories.push(directory);
  const faults = { failSync: false };
  const fs: DesktopStateFs = {
    ...nodeDesktopStateFs,
    syncDirectory: async (path) => {
      if (faults.failSync) {
        throw Object.assign(new Error("EIO: sync failed"), { code: "EIO" });
      }
      await nodeDesktopStateFs.syncDirectory(path);
    },
  };
  const service = new DesktopStateService({
    directory,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock: new FakeClock(Date.UTC(2026, 11, 1)),
    logger: new RecordingLogger(),
  });
  await service.load();
  const session = new DesktopAuthSession();
  session.set(signedIn(ACCOUNT_A, "token-a1"));
  const admissions = new DesktopStateAdmissions(session);
  admissions.trackRetirementReceipts(
    (accountId) => service.accountRetirementReceipt(accountId),
    () => service.stagingCutoffs(),
  );
  const files = new MemoryIdentityFiles();
  const sealer = { on: true };
  const revoked: string[] = [];
  let leases = 0;
  const authority = new AccountCacheAuthority({
    ledger: service,
    admissions,
    currentToken: () => session.get().token,
    sealer: {
      available: () => sealer.on,
      seal: (plain) => `sealed:${plain}`,
      open: (sealed) =>
        sealed.startsWith("sealed:") ? sealed.slice("sealed:".length) : null,
    },
    files,
    notifyRevoked: (_windowId, leaseId) => {
      revoked.push(leaseId);
    },
    broadcastChanged: () => undefined,
    newLeaseId: () => `lease-${++leases}`,
    schedule: () => () => undefined,
    warn: () => undefined,
  });
  authorities.push(authority);

  const lease = (
    accountId: string,
    token: string | null,
  ): AccountCacheLeaseResult => authority.lease(WINDOW, { accountId, token });
  const granted = (accountId: string, token: string | null) => {
    const result = lease(accountId, token);
    if (result.kind !== "granted") throw new Error("lease held");
    return result.lease;
  };
  const retireByReceipt = async (accountHash: string, id: string) => {
    await service.observeAccountRetirements([{ accountHash, id, epoch: 1 }]);
    await service.flush();
  };
  return {
    service,
    session,
    admissions,
    authority,
    files,
    sealer,
    faults,
    revoked,
    lease,
    granted,
    retireByReceipt,
  };
}

describe("chat part buckets", () => {
  it("grants a retired account's next generation only once the ledger proves it, and offers the old bucket only once its lease is released", async () => {
    const main = await boot();
    const before = main.granted(ACCOUNT_A, null);
    expect(before.bucket).toBe(chatPartBucketName(HASH_A, 0));

    main.faults.failSync = true;
    await main.service.retireAccount({
      requestId: "retire-a",
      accountId: ACCOUNT_A,
      accepted: () => undefined,
    });
    // Renamed but unsynced: a power cut could restore the old cutoff, so no
    // window may cache under the new one or delete under it yet.
    expect(main.revoked).toEqual([before.leaseId]);
    expect(main.lease(ACCOUNT_A, null)).toEqual({ kind: "held" });
    expect(main.authority.retiredBuckets([before.bucket])).toEqual([]);

    main.faults.failSync = false;
    await main.service.flush();
    const after = main.granted(ACCOUNT_A, null);
    expect(after.bucket).toBe(chatPartBucketName(HASH_A, 1));
    // The revoked lease still names the old bucket until its window lets go.
    expect(
      main.authority.retiredBuckets([before.bucket, after.bucket]),
    ).toEqual([]);

    main.authority.release(WINDOW, before.leaseId);
    expect(
      main.authority.retiredBuckets([before.bucket, after.bucket]),
    ).toEqual([before.bucket]);
  });

  it("retires what a Clear ended for every account, and nothing it cannot prove", async () => {
    const main = await boot();
    const a0 = main.granted(ACCOUNT_A, null);
    const b0 = chatPartBucketName(HASH_B, 0);
    const bAhead = chatPartBucketName(HASH_B, 5);
    const foreign = `${LEGACY_CHAT_PART_BUCKET}:not-a-bucket`;
    const listed = [LEGACY_CHAT_PART_BUCKET, a0.bucket, b0, bAhead, foreign];
    expect(main.authority.retiredBuckets(listed)).toEqual([
      LEGACY_CHAT_PART_BUCKET,
    ]);

    await main.service.clear({ requestId: "clear" });
    expect(main.revoked).toEqual([a0.leaseId]);
    main.authority.release(WINDOW, a0.leaseId);
    expect(main.authority.retiredBuckets(listed)).toEqual([
      LEGACY_CHAT_PART_BUCKET,
      a0.bucket,
      b0,
    ]);

    // A window that listed before another opened A's next bucket deletes
    // only what main names, never by what it does not see.
    const a1 = main.granted(ACCOUNT_A, null);
    expect(main.authority.retiredBuckets([a0.bucket, a1.bucket])).toEqual([
      a0.bucket,
    ]);
  });

  it("leaves B's bucket while only A has a pending retirement", async () => {
    const main = await boot();
    const a0 = main.granted(ACCOUNT_A, null);
    const b0 = chatPartBucketName(HASH_B, 0);
    await main.retireByReceipt(HASH_A, "receipt-a");
    main.authority.release(WINDOW, a0.leaseId);
    expect(main.authority.retiredBuckets([a0.bucket, b0])).toEqual([a0.bucket]);
  });

  it("changes nothing when a receipt it already applied is seen again", async () => {
    const main = await boot();
    await main.retireByReceipt(HASH_A, "receipt-a");
    const current = main.granted(ACCOUNT_A, null);
    const revokedBefore = main.revoked.length;

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.revoked).toHaveLength(revokedBefore);
    expect(main.granted(ACCOUNT_A, null).bucket).toBe(current.bucket);
    expect(main.authority.retiredBuckets([current.bucket])).toEqual([]);
  });

  it("releases a closed window's leases", async () => {
    const main = await boot();
    const a0 = main.granted(ACCOUNT_A, null);
    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.authority.retiredBuckets([a0.bucket])).toEqual([]);
    main.authority.windowClosed(WINDOW);
    expect(main.authority.retiredBuckets([a0.bucket])).toEqual([a0.bucket]);
  });
});

describe("the saved identity", () => {
  it("is written only under the bearer main holds, and a validation that started later wins", async () => {
    const main = await boot();
    expect(main.lease(ACCOUNT_A, "token-old")).toEqual({ kind: "held" });
    const lease = main.granted(ACCOUNT_A, "token-a1");

    await main.authority.writeIdentity(WINDOW, lease.leaseId, "later", 200);
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "earlier", 100);
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBe(
      "later",
    );
    // On disk only through the sealer.
    expect(
      [...main.files.saved.values()].map((raw) => {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null
          ? Reflect.get(parsed, "sealed")
          : null;
      }),
    ).toEqual(["sealed:later"]);
  });

  it("ends with the account's retirement: nothing is read or written under the old lease, and the file goes", async () => {
    const main = await boot();
    const lease = main.granted(ACCOUNT_A, "token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1-late", 300);
    await vi.waitFor(() => {
      expect([...main.files.saved.keys()]).toEqual([]);
    });

    // The same account signed in again reads nothing from before.
    main.session.set(signedIn(ACCOUNT_A, "token-a2"));
    const next = main.granted(ACCOUNT_A, "token-a2");
    expect(await main.authority.readIdentity(WINDOW, next.leaseId)).toBeNull();
  });

  it("answers nothing for a read that straddled a retirement", async () => {
    const main = await boot();
    const lease = main.granted(ACCOUNT_A, "token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);
    const gate = Promise.withResolvers<undefined>();
    main.files.heldRead = gate.promise;
    const reading = main.authority.readIdentity(WINDOW, lease.leaseId);

    await main.retireByReceipt(HASH_A, "receipt-a");
    main.files.heldRead = null;
    gate.resolve(undefined);
    expect(await reading).toBeNull();
  });

  it("drops a file whose generation it cannot read", async () => {
    const main = await boot();
    main.files.saved.set(`${HASH_B}.json`, "{not json");
    await main.service.clear({ requestId: "clear" });
    await vi.waitFor(() => {
      expect(main.files.saved.has(`${HASH_B}.json`)).toBe(false);
    });
  });

  it("saves nothing where the OS cannot seal it", async () => {
    const main = await boot();
    main.sealer.on = false;
    const lease = main.granted(ACCOUNT_A, "token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);
    expect(main.files.saved.size).toBe(0);
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
  });
});
