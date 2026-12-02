import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatPartBucketName,
  LEGACY_CHAT_PART_BUCKET,
  type AccountCacheLeaseRequest,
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

/** The identity folder in memory; a test can hold a read open or fail one. */
class MemoryIdentityFiles implements IdentityFiles {
  readonly saved = new Map<string, string>();
  heldRead: Promise<void> | null = null;
  readError: Error | null = null;

  list(): Promise<readonly string[]> {
    return Promise.resolve([...this.saved.keys()]);
  }

  async read(name: string): Promise<string | null> {
    if (this.readError !== null) throw this.readError;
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

/**
 * Main with the ledger on disk. `session` is what a window published; the
 * credentials file is `file`, which a launch reads before publishing anything.
 */
async function boot(session: DesktopAuthSessionSnapshot | null) {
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
  const authSession = new DesktopAuthSession();
  if (session !== null) authSession.set(session);
  const admissions = new DesktopStateAdmissions(authSession);
  admissions.trackRetirementReceipts(
    (accountId) => service.accountRetirementReceipt(accountId),
    () => service.stagingCutoffs(),
  );
  const file: { current: { accountId: string; token: string } | null } = {
    current: { accountId: ACCOUNT_A, token: "token-a1" },
  };
  const fileListeners = new Set<() => void>();
  const files = new MemoryIdentityFiles();
  const sealer = { on: true };
  const revoked: string[] = [];
  const warnings: unknown[][] = [];
  let leases = 0;
  const authority = new AccountCacheAuthority({
    ledger: service,
    admissions,
    credentials: {
      current: () => Promise.resolve(file.current),
      onChange: (listener) => {
        fileListeners.add(listener);
        return () => {
          fileListeners.delete(listener);
        };
      },
    },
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
    warn: (...args) => {
      warnings.push(args);
    },
  });
  authorities.push(authority);

  const lease = (
    request: AccountCacheLeaseRequest,
  ): Promise<AccountCacheLeaseResult> => authority.lease(WINDOW, request);
  const granted = async (request: AccountCacheLeaseRequest) => {
    const result = await lease(request);
    if (result.kind !== "granted") throw new Error("lease held");
    return result.lease;
  };
  const chatParts = (accountId: string) =>
    granted({ purpose: "chat-parts", accountId });
  const identity = (token: string) => granted({ purpose: "identity", token });
  const retireByReceipt = async (accountHash: string, id: string) => {
    await service.observeAccountRetirements([{ accountHash, id, epoch: 1 }]);
    await service.flush();
  };
  const replaceCredential = (accountId: string, token: string) => {
    file.current = { accountId, token };
    for (const listener of fileListeners) listener();
  };
  /** The CLI rewrote the file; main's watcher has not reported it yet. */
  const rewriteCredentialUnheard = (accountId: string, token: string) => {
    file.current = { accountId, token };
  };
  return {
    service,
    authSession,
    authority,
    files,
    sealer,
    faults,
    revoked,
    warnings,
    lease,
    chatParts,
    identity,
    retireByReceipt,
    replaceCredential,
    rewriteCredentialUnheard,
  };
}

describe("chat part buckets", () => {
  it("grants a retired account's next generation only once the ledger proves it, and offers the old bucket only once its lease is released", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const before = await main.chatParts(ACCOUNT_A);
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
    expect(
      await main.lease({ purpose: "chat-parts", accountId: ACCOUNT_A }),
    ).toEqual({ kind: "held" });
    expect(main.authority.retiredBuckets([before.bucket ?? ""])).toEqual([]);

    main.faults.failSync = false;
    await main.service.flush();
    const after = await main.chatParts(ACCOUNT_A);
    expect(after.bucket).toBe(chatPartBucketName(HASH_A, 1));
    const names = [before.bucket ?? "", after.bucket ?? ""];
    // The revoked lease still names the old bucket until its window lets go.
    expect(main.authority.retiredBuckets(names)).toEqual([]);

    main.authority.release(WINDOW, before.leaseId);
    expect(main.authority.retiredBuckets(names)).toEqual([before.bucket]);
  });

  it("retires what a Clear ended for every account, and nothing it cannot prove", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    const b0 = chatPartBucketName(HASH_B, 0);
    const bAhead = chatPartBucketName(HASH_B, 5);
    const foreign = `${LEGACY_CHAT_PART_BUCKET}:not-a-bucket`;
    const listed = [
      LEGACY_CHAT_PART_BUCKET,
      a0.bucket ?? "",
      b0,
      bAhead,
      foreign,
    ];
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
    const a1 = await main.chatParts(ACCOUNT_A);
    expect(
      main.authority.retiredBuckets([a0.bucket ?? "", a1.bucket ?? ""]),
    ).toEqual([a0.bucket]);
  });

  it("leaves B's bucket while only A has a pending retirement", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    const b0 = chatPartBucketName(HASH_B, 0);
    await main.retireByReceipt(HASH_A, "receipt-a");
    main.authority.release(WINDOW, a0.leaseId);
    expect(main.authority.retiredBuckets([a0.bucket ?? "", b0])).toEqual([
      a0.bucket,
    ]);
  });

  it("changes nothing when a receipt it already applied is seen again", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.retireByReceipt(HASH_A, "receipt-a");
    const current = await main.chatParts(ACCOUNT_A);
    const revokedBefore = main.revoked.length;

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.revoked).toHaveLength(revokedBefore);
    expect((await main.chatParts(ACCOUNT_A)).bucket).toBe(current.bucket);
    expect(main.authority.retiredBuckets([current.bucket ?? ""])).toEqual([]);
  });

  it("releases a closed window's leases", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.authority.retiredBuckets([a0.bucket ?? ""])).toEqual([]);
    main.authority.windowClosed(WINDOW);
    expect(main.authority.retiredBuckets([a0.bucket ?? ""])).toEqual([
      a0.bucket,
    ]);
  });
});

describe("the saved identity", () => {
  it("serves a launch that has published no session yet, for the credential on disk", async () => {
    const main = await boot(null);
    expect(
      await main.lease({ purpose: "chat-parts", accountId: ACCOUNT_A }),
    ).toEqual({ kind: "held" });
    const first = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, first.leaseId, "a1", 100);

    // The next launch, still before any window publishes.
    const next = await main.identity("token-a1");
    expect(await main.authority.readIdentity(WINDOW, next.leaseId)).toBe("a1");
    expect(
      await main.lease({ purpose: "identity", token: "token-old" }),
    ).toEqual({ kind: "held" });
  });

  it("ends a lease when a sibling replaces the bearer for the same account", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);

    main.replaceCredential(ACCOUNT_A, "token-a2");
    await vi.waitFor(() => {
      expect(main.revoked).toEqual([lease.leaseId]);
    });
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1-late", 200);
    const current = await main.identity("token-a2");
    expect(await main.authority.readIdentity(WINDOW, current.leaseId)).toBe(
      "a1",
    );
  });

  it("checks the bearer at every operation, before main hears the file changed", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);

    main.rewriteCredentialUnheard(ACCOUNT_A, "token-a2");
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1-late", 200);
    main.rewriteCredentialUnheard(ACCOUNT_A, "token-a1");
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBe("a1");
  });

  it("refuses a chat-parts lease at the identity operations", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const identity = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, identity.leaseId, "a1", 100);
    const parts = await main.chatParts(ACCOUNT_A);

    expect(await main.authority.readIdentity(WINDOW, parts.leaseId)).toBeNull();
    await main.authority.writeIdentity(WINDOW, parts.leaseId, "parts", 300);
    expect(await main.authority.readIdentity(WINDOW, identity.leaseId)).toBe(
      "a1",
    );
  });

  it("keeps the validation that started later, and saves only through the sealer", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");

    await main.authority.writeIdentity(WINDOW, lease.leaseId, "later", 200);
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "earlier", 100);
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBe(
      "later",
    );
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
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1-late", 300);
    await vi.waitFor(() => {
      expect([...main.files.saved.keys()]).toEqual([]);
    });

    // The same account signed in again reads nothing from before.
    main.replaceCredential(ACCOUNT_A, "token-a2");
    const next = await main.identity("token-a2");
    expect(await main.authority.readIdentity(WINDOW, next.leaseId)).toBeNull();
  });

  it("answers nothing for a read that straddled a retirement", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);
    const gate = Promise.withResolvers<undefined>();
    main.files.heldRead = gate.promise;
    const reading = main.authority.readIdentity(WINDOW, lease.leaseId);

    await main.retireByReceipt(HASH_A, "receipt-a");
    main.files.heldRead = null;
    gate.resolve(undefined);
    expect(await reading).toBeNull();
  });

  it("drops a file whose generation it cannot read, and a write a failed rename left", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    main.files.saved.set(`${HASH_B}.json`, "{not json");
    main.files.saved.set(`${HASH_A}.json.tmp`, "sealed bytes");
    await main.service.clear({ requestId: "clear" });
    await vi.waitFor(() => {
      expect([...main.files.saved.keys()]).toEqual([]);
    });
  });

  it("saves nothing where the OS cannot seal it", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    main.sealer.on = false;
    const lease = await main.identity("token-a1");
    await main.authority.writeIdentity(WINDOW, lease.leaseId, "a1", 100);
    expect(main.files.saved.size).toBe(0);
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
  });

  it("logs a failed read by its code alone, never the account's file", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const lease = await main.identity("token-a1");
    main.files.readError = Object.assign(
      new Error(`EACCES: permission denied, open '/x/identity/${HASH_A}.json'`),
      { code: "EACCES" },
    );

    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    expect(main.warnings).toEqual([
      ["[account-caches] identity read failed", "EACCES"],
    ]);
  });
});
