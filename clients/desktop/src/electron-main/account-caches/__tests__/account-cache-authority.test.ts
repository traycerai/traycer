import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chatPartBucketName,
  LEGACY_CHAT_PART_BUCKET,
  type AccountCacheLeaseRequest,
  type AccountCacheLeaseResult,
  type IdentityFence,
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
const DOCUMENT = "document-1";
/** The document a reload of WINDOW put in place of DOCUMENT. */
const RELOADED = "document-2";

function signedIn(userId: string, token: string): DesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    credentialVersion: 0,
  };
}

/** The credentials file as main reads it; a test can hold the next read. */
interface CredentialsFile {
  current: { accountId: string; token: string } | null;
  heldRead: Promise<void> | null;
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
  const file: CredentialsFile = {
    current: { accountId: ACCOUNT_A, token: "token-a1" },
    heldRead: null,
  };
  const fileListeners = new Set<() => void>();
  const files = new MemoryIdentityFiles();
  const sealer = { on: true };
  const revoked: string[] = [];
  const warnings: unknown[][] = [];
  const sweepsAsked = { count: 0 };
  const scheduled = new Set<() => void>();
  let ids = 0;
  /** Main's authority; called again, the authority of main launched anew. */
  const launch = (): AccountCacheAuthority => {
    const authority = new AccountCacheAuthority({
      ledger: service,
      admissions,
      credentials: {
        current: async () => {
          const credential = file.current;
          const held = file.heldRead;
          file.heldRead = null;
          if (held !== null) await held;
          return credential;
        },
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
      broadcastChanged: () => {
        sweepsAsked.count += 1;
      },
      newLeaseId: () => `id-${++ids}`,
      schedule: (_delayMs, run) => {
        scheduled.add(run);
        return () => {
          scheduled.delete(run);
        };
      },
      warn: (...args) => {
        warnings.push(args);
      },
    });
    authorities.push(authority);
    return authority;
  };
  const authority = launch();

  const lease = (
    request: AccountCacheLeaseRequest,
  ): Promise<AccountCacheLeaseResult> =>
    authority.lease(WINDOW, DOCUMENT, request);
  const granted = async (request: AccountCacheLeaseRequest) => {
    const result = await lease(request);
    if (result.kind !== "granted") throw new Error("lease held");
    return result.lease;
  };
  const chatParts = (accountId: string) =>
    granted({ purpose: "chat-parts", accountId });
  const identity = (token: string) => granted({ purpose: "identity", token });
  const retired = (names: readonly string[]) =>
    authority.retiredBuckets(WINDOW, DOCUMENT, names);
  const fence = (): IdentityFence => {
    const issued = authority.identityFence();
    if (issued === null) throw new Error("no fence");
    return issued;
  };
  /** What A's validation of `token`, fenced by `fenced`, returned is saved. */
  const save = (fenced: IdentityFence, token: string, saved: string) =>
    authority.writeIdentity(fenced, token, ACCOUNT_A, saved);
  /** A's saved identity, as a launch holding `token` reads it. */
  const readAs = async (token: string) =>
    authority.readIdentity(WINDOW, (await identity(token)).leaseId);
  const retireByReceipt = async (accountHash: string, id: string) => {
    await service.observeAccountRetirements({
      receipts: [{ accountHash, id, epoch: 1 }],
      evictedThrough: 0,
    });
    await service.flush();
  };
  const replaceCredential = (accountId: string, token: string) => {
    file.current = { accountId, token };
    for (const listener of fileListeners) listener();
  };
  /** The CLI rewrote the file; main's watcher has not reported it yet. */
  const rewriteCredentialUnheard = (
    credential: { accountId: string; token: string } | null,
  ) => {
    file.current = credential;
  };
  /** Run every timer main has set, as if each one's time came. */
  const runScheduled = () => {
    for (const run of [...scheduled]) {
      scheduled.delete(run);
      run();
    }
  };
  return {
    service,
    authSession,
    authority,
    launch,
    file,
    sweepsAsked,
    runScheduled,
    files,
    sealer,
    faults,
    revoked,
    warnings,
    lease,
    chatParts,
    identity,
    retired,
    fence,
    save,
    readAs,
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
    expect(main.retired([before.bucket ?? ""])).toEqual([]);

    main.faults.failSync = false;
    await main.service.flush();
    const after = await main.chatParts(ACCOUNT_A);
    expect(after.bucket).toBe(chatPartBucketName(HASH_A, 1));
    const names = [before.bucket ?? "", after.bucket ?? ""];
    // The revoked lease still names the old bucket until its window lets go.
    expect(main.retired(names)).toEqual([]);

    main.authority.release(WINDOW, before.leaseId);
    expect(main.retired(names)).toEqual([before.bucket]);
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
    expect(main.retired(listed)).toEqual([LEGACY_CHAT_PART_BUCKET]);

    await main.service.clear({ requestId: "clear" });
    expect(main.revoked).toEqual([a0.leaseId]);
    main.authority.release(WINDOW, a0.leaseId);
    expect(main.retired(listed)).toEqual([
      LEGACY_CHAT_PART_BUCKET,
      a0.bucket,
      b0,
    ]);

    // A window that listed before another opened A's next bucket deletes
    // only what main names, never by what it does not see.
    const a1 = await main.chatParts(ACCOUNT_A);
    expect(main.retired([a0.bucket ?? "", a1.bucket ?? ""])).toEqual([
      a0.bucket,
    ]);
  });

  it("leaves B's bucket while only A has a pending retirement", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    const b0 = chatPartBucketName(HASH_B, 0);
    await main.retireByReceipt(HASH_A, "receipt-a");
    main.authority.release(WINDOW, a0.leaseId);
    expect(main.retired([a0.bucket ?? "", b0])).toEqual([a0.bucket]);
  });

  it("changes nothing when a receipt it already applied is seen again", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.retireByReceipt(HASH_A, "receipt-a");
    const current = await main.chatParts(ACCOUNT_A);
    const revokedBefore = main.revoked.length;

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.revoked).toHaveLength(revokedBefore);
    expect((await main.chatParts(ACCOUNT_A)).bucket).toBe(current.bucket);
    expect(main.retired([current.bucket ?? ""])).toEqual([]);
  });

  it("retires accounts found only in the caches once the WAL dropped a sign-out it cannot rule out, and keeps one its kept receipts still prove", async () => {
    const main = await boot(signedIn(ACCOUNT_B, "token-b1"));
    // B signed out once and back in. A left only a saved identity, C only a
    // chat bucket.
    await main.retireByReceipt(HASH_B, "receipt-b");
    main.rewriteCredentialUnheard({ accountId: ACCOUNT_A, token: "token-a1" });
    await main.authority.writeIdentity(
      main.fence(),
      "token-a1",
      ACCOUNT_A,
      "a",
    );
    main.rewriteCredentialUnheard({ accountId: ACCOUNT_B, token: "token-b2" });
    await main.authority.writeIdentity(
      main.fence(),
      "token-b2",
      ACCOUNT_B,
      "b",
    );
    const c0 = chatPartBucketName(credentialAccountHash("account-c"), 0);
    const b1 = chatPartBucketName(HASH_B, 1);

    // The WAL kept B's receipt and dropped an older one it cannot name.
    await main.service.observeAccountRetirements({
      receipts: [{ accountHash: HASH_B, id: "receipt-b", epoch: 3 }],
      evictedThrough: 2,
    });
    await main.service.flush();
    await vi.waitFor(() => {
      expect([...main.files.saved.keys()]).toEqual([`${HASH_B}.json`]);
    });

    expect(main.retired([c0, b1])).toEqual([]);
    await main.service.flush();
    expect(main.retired([c0, b1])).toEqual([c0]);
    // Retired once, C is proven: seen again, it is not retired again.
    const floor = main.service.provenAccountCacheFloor(
      credentialAccountHash("account-c"),
    );
    await main.service.flush();
    expect(
      main.service.provenAccountCacheFloor(credentialAccountHash("account-c")),
    ).toBe(floor);
  });

  it("releases a closed window's leases", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(main.retired([a0.bucket ?? ""])).toEqual([]);
    main.authority.windowClosed(WINDOW);
    expect(main.retired([a0.bucket ?? ""])).toEqual([a0.bucket]);
  });

  it("ends a reloaded document's leases at the next document's first request", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    await main.retireByReceipt(HASH_A, "receipt-a");

    expect(
      main.authority.retiredBuckets(WINDOW, RELOADED, [a0.bucket ?? ""]),
    ).toEqual([a0.bucket]);
  });

  it("keeps asking windows to sweep after it ends leases a closed window never released, past the fast retries", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.chatParts(ACCOUNT_A);
    main.authority.windowClosed(WINDOW);
    const asked = main.sweepsAsked.count;

    for (let step = 0; step < 7; step += 1) main.runScheduled();
    expect(main.sweepsAsked.count).toBe(asked + 7);
  });

  it("ends a crashed document's leases when its renderer goes", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const a0 = await main.chatParts(ACCOUNT_A);
    await main.retireByReceipt(HASH_A, "receipt-a");
    const fromAnotherWindow = () =>
      main.authority.retiredBuckets("window-2", DOCUMENT, [a0.bucket ?? ""]);
    expect(fromAnotherWindow()).toEqual([]);

    main.authority.documentGone(WINDOW);
    expect(fromAnotherWindow()).toEqual([a0.bucket]);
  });

  it("grants nothing to a document whose renderer died while its request was out", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const gate = Promise.withResolvers<undefined>();
    main.file.heldRead = gate.promise;
    const asking = main.lease({ purpose: "identity", token: "token-a1" });

    main.authority.documentGone(WINDOW);
    gate.resolve(undefined);
    expect(await asking).toEqual({ kind: "held" });
    expect(
      await main.lease({ purpose: "chat-parts", accountId: ACCOUNT_A }),
    ).toEqual({ kind: "held" });
  });
});

describe("the saved identity", () => {
  it("serves a launch that has published no session yet, for the credential on disk", async () => {
    const main = await boot(null);
    expect(
      await main.lease({ purpose: "chat-parts", accountId: ACCOUNT_A }),
    ).toEqual({ kind: "held" });
    await main.save(main.fence(), "token-a1", "a1");

    // The next launch, still before any window publishes.
    expect(await main.readAs("token-a1")).toBe("a1");
    expect(
      await main.lease({ purpose: "identity", token: "token-old" }),
    ).toEqual({ kind: "held" });
  });

  it("saves a sign-in's validation once the file holds the bearer it validated", async () => {
    const main = await boot(null);
    main.rewriteCredentialUnheard(null);
    const fenced = main.fence();

    await main.save(fenced, "token-new", "early");
    expect(main.files.saved.size).toBe(0);
    main.replaceCredential(ACCOUNT_A, "token-new");
    await main.save(fenced, "token-new", "signed-in");
    expect(await main.readAs("token-new")).toBe("signed-in");
  });

  it("ends a lease when a sibling replaces the bearer for the same account", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const fenced = main.fence();
    await main.save(fenced, "token-a1", "a1");
    const lease = await main.identity("token-a1");

    main.replaceCredential(ACCOUNT_A, "token-a2");
    await vi.waitFor(() => {
      expect(main.revoked).toEqual([lease.leaseId]);
    });
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.save(main.fence(), "token-a1", "a1-late");
    expect(await main.readAs("token-a2")).toBe("a1");
  });

  it("checks the bearer at every operation, before main hears the file changed", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.save(main.fence(), "token-a1", "a1");
    const lease = await main.identity("token-a1");

    main.rewriteCredentialUnheard({ accountId: ACCOUNT_A, token: "token-a2" });
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.save(main.fence(), "token-a1", "a1-late");
    main.rewriteCredentialUnheard({ accountId: ACCOUNT_A, token: "token-a1" });
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBe("a1");
  });

  it("refuses a chat-parts lease at the identity read", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.save(main.fence(), "token-a1", "a1");
    const parts = await main.chatParts(ACCOUNT_A);

    expect(await main.authority.readIdentity(WINDOW, parts.leaseId)).toBeNull();
  });

  it("saves nothing for a validation fenced before a Clear, and saves one fenced after it", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const before = main.fence();
    await main.service.clear({ requestId: "clear" });

    await main.save(before, "token-a1", "before-clear");
    expect(main.files.saved.size).toBe(0);
    await main.save(main.fence(), "token-a1", "after-clear");
    expect(await main.readAs("token-a1")).toBe("after-clear");
  });

  it("issues no fence while a Clear's rename is unproven, and saves a validation fenced after the proof", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    main.faults.failSync = true;
    // The Clear replies only at its proof: its turn is drained, not awaited.
    const clearing = main.service.clear({ requestId: "clear" });
    await main.service.flush();

    expect(main.authority.identityFence()).toBeNull();
    main.faults.failSync = false;
    await main.service.flush();
    await clearing;
    await main.save(main.fence(), "token-a1", "after-proof");
    expect(await main.readAs("token-a1")).toBe("after-proof");
  });

  it("keeps the validation fenced later when the earlier one returns last", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const earlier = main.fence();
    const later = main.fence();

    await main.save(later, "token-a1", "later");
    await main.save(earlier, "token-a1", "earlier");
    expect(await main.readAs("token-a1")).toBe("later");
    expect(
      [...main.files.saved.values()].map((raw) => {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null
          ? Reflect.get(parsed, "sealed")
          : null;
      }),
    ).toEqual(["sealed:later"]);
  });

  it("lets main launched anew save over what the last launch saved, and refuses the last launch's fences", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const old = main.fence();
    for (let issued = 0; issued < 5; issued += 1) main.fence();
    await main.save(main.fence(), "token-a1", "last-launch");
    main.authority.dispose();

    const relaunched = main.launch();
    const first = relaunched.identityFence();
    if (first === null) throw new Error("no fence");
    await relaunched.writeIdentity(first, "token-a1", ACCOUNT_A, "this-launch");
    await relaunched.writeIdentity(old, "token-a1", ACCOUNT_A, "stale");
    const lease = await relaunched.lease(WINDOW, DOCUMENT, {
      purpose: "identity",
      token: "token-a1",
    });
    if (lease.kind !== "granted") throw new Error("lease held");
    expect(await relaunched.readIdentity(WINDOW, lease.lease.leaseId)).toBe(
      "this-launch",
    );
  });

  it("ends with the account's retirement: nothing is read or saved from before, and the file goes", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    const fenced = main.fence();
    await main.save(fenced, "token-a1", "a1");
    const lease = await main.identity("token-a1");

    await main.retireByReceipt(HASH_A, "receipt-a");
    expect(await main.authority.readIdentity(WINDOW, lease.leaseId)).toBeNull();
    await main.save(fenced, "token-a1", "a1-late");
    await vi.waitFor(() => {
      expect([...main.files.saved.keys()]).toEqual([]);
    });

    // The same account signed in again reads nothing from before.
    main.replaceCredential(ACCOUNT_A, "token-a2");
    expect(await main.readAs("token-a2")).toBeNull();
  });

  it("answers nothing for a read that straddled a retirement", async () => {
    const main = await boot(signedIn(ACCOUNT_A, "token-a1"));
    await main.save(main.fence(), "token-a1", "a1");
    const lease = await main.identity("token-a1");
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
    await main.save(main.fence(), "token-a1", "a1");
    expect(main.files.saved.size).toBe(0);
    expect(await main.readAs("token-a1")).toBeNull();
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
