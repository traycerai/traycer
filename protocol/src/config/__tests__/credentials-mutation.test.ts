import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import {
  createCredentialsMutationStore,
  CredentialsStoreUnavailableError,
  type MutationResult,
  quarantinePath,
  spentBaseMarkerPath,
  type ObservableCredentialsMutationStore,
  type CredentialsMutationStore,
  type RefreshFn,
} from "../credentials-mutation";
import { withCredentialsLock } from "../credentials-lock";
import { isCredentialsReserveComplete } from "../credentials-reserve";
import { writeSidecarState } from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
  canForceCommitFailure,
  singleUseRefreshServer,
  refreshStub,
  rotateOk,
} from "./credentials-mutation-fixture";

// Reload shared-worker modules so the lock path binds this file’s fs/promises mock.
vi.hoisted(() => {
  vi.resetModules();
});

const lockContention = vi.hoisted(() => ({
  lockPath: "",
  onLockBusy: null as (() => void) | null,
  onLockReleased: null as (() => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: vi.fn((...args: Parameters<typeof actual.link>) =>
      actual.link(...args).catch((error: unknown) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EEXIST" &&
          String(args[1]) === lockContention.lockPath
        ) {
          lockContention.onLockBusy?.();
        }
        throw error;
      }),
    ),
    unlink: vi.fn(async (path: Parameters<typeof actual.unlink>[0]) => {
      await actual.unlink(path);
      if (String(path) === lockContention.lockPath)
        await lockContention.onLockReleased?.();
    }),
  };
});

// The lock wait the desktop and CLI stores pass in production.
const PRODUCTION_LOCK_WAIT_MS = 12_000;

// The continuation retry interval the desktop and CLI stores pass in production.
const PRODUCTION_CONTINUATION_RETRY_MS = 1_000;

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn, makeStore: makeStoreTimed } = fixture;
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;
  const stores: CredentialsMutationStore[] = [];

  function makeStore(refresh: RefreshFn): ObservableCredentialsMutationStore {
    return makeStoreWaiting(refresh, 500);
  }

  function makeStoreWaiting(
    refresh: RefreshFn,
    lockWaitMs: number,
  ): ObservableCredentialsMutationStore {
    return makeStoreTimed(refresh, lockWaitMs, 15);
  }

  const timerSpies: { mockRestore: () => void }[] = [];

  // Parks every timer armed with exactly `intervalMs`, which is the store's
  // continuation retry interval and no other timer on these paths (the lock
  // polls at 25 ms and retries a release at 15 ms, the WAL retries a commit at
  // 20 ms). A parked callback never runs and its handle is already cleared, so
  // the store's own clearTimeout on it is a no-op. Everything else keeps the
  // real clock.
  function holdContinuationRetries(intervalMs: number): {
    heldCount: () => number;
  } {
    const realSetTimeout = globalThis.setTimeout;
    const held: Parameters<typeof setTimeout>[0][] = [];
    const spy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((handler, delay) => {
        if (delay !== intervalMs) return realSetTimeout(handler, delay);
        held.push(handler);
        const handle = realSetTimeout(() => undefined, 0);
        clearTimeout(handle);
        return handle;
      });
    timerSpies.push(spy);
    return { heldCount: () => held.length };
  }

  beforeEach(() => {
    ({ workDir, credentialsPath, metaPath, lockPath } = fixture);
    lockContention.lockPath = lockPath;
    lockContention.onLockBusy = null;
  });

  afterEach(() => {
    lockContention.onLockBusy = null;
    lockContention.onLockReleased = null;
    for (const spy of timerSpies) spy.mockRestore();
    timerSpies.length = 0;
    for (const store of stores) store.dispose();
    stores.length = 0;
  });

  describe("rotate", () => {
    it("sends a 43-character code matching the armed marker", async () => {
      const server = singleUseRefreshServer();
      let markerCode: string | null = null;
      const store = makeStore(async (args) => {
        const marker = JSON.parse(
          readFileSync(spentBaseMarkerPath(credentialsPath), "utf8"),
        ) as {
          rotationCode: string;
        };
        markerCode = marker.rotationCode;
        return server.fn(args);
      });
      await seedSignedIn(store);

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(markerCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: markerCode },
      ]);
    });

    it("refreshes and commits when the token matches (applied)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.token).toBe("tok-0::r");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        "tok-0::r",
      );
      expect(refresh.calls()).toBe(1);
    });

    it("adopts the file pair without spending when a sibling already rotated (superseded)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      // Simulate a sibling having rotated the file out from under us.
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, token: "sibling-tok" },
        0,
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect(result.credentials?.token).toBe("sibling-tok");
      expect(refresh.calls()).toBe(0); // no spend
    });

    it("returns deleted without spending when the file is gone", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("deleted");
      expect(refresh.calls()).toBe(0);
    });

    it("returns user-mismatch without spending for a foreign file", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, user: { ...CREDS.user, id: "other" } },
        0,
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("user-mismatch");
      expect(result.credentials?.user.id).toBe("other");
      expect(refresh.calls()).toBe(0);
    });

    it("keeps the file on an authn-confirmed rejection (refresh-rejected)", async () => {
      const refresh = refreshStub(() => ({
        kind: "rejected",
        rejection: { kind: "credential", revocation: null },
      }));
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-rejected-credential");
      // File kept (settled decision: only explicit intent destroys shared state).
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("writes nothing on a transient refresh failure (refresh-network)", async () => {
      const refresh = refreshStub(() => ({ kind: "network-error" }));
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-network");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("reports lock-busy without spending when a live holder keeps the lock", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, acquisitionNonce: "held" }),
      );
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("lock-busy");
      expect(refresh.calls()).toBe(0);
    });

    it("two racing rotations serialize under the lock: exactly one spend, the other adopts", async () => {
      let spends = 0;
      let spendEntered: () => void = () => {};
      const winnerInsideLock = new Promise<void>((resolve) => {
        spendEntered = resolve;
      });
      let secondSpendEntered: () => void = () => {};
      const loserEnteredSpend = new Promise<void>((resolve) => {
        secondSpendEntered = resolve;
      });
      let releaseSpend: () => void = () => {};
      const spendGate = new Promise<void>((resolve) => {
        releaseSpend = resolve;
      });
      const heldRefresh: RefreshFn = async ({ token }) => {
        spends += 1;
        if (spends === 1) spendEntered();
        else secondSpendEntered();
        await spendGate;
        return rotateOk(token);
      };
      const a = makeStoreWaiting(heldRefresh, PRODUCTION_LOCK_WAIT_MS);
      const b = makeStoreWaiting(heldRefresh, PRODUCTION_LOCK_WAIT_MS);
      await seedSignedIn(a);
      const rotateArgs = {
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      };

      const winning = a.rotate(rotateArgs);
      await winnerInsideLock;
      const loserFoundLockBusy = new Promise<void>((resolve) => {
        lockContention.onLockBusy = resolve;
      });
      const losing = b.rotate(rotateArgs);
      await Promise.race([loserFoundLockBusy, loserEnteredSpend]);
      expect(spends).toBe(1);
      releaseSpend();
      const [ra, rb] = await Promise.all([winning, losing]);

      expect(spends).toBe(1);
      expect(ra.outcome).toBe("applied");
      expect(rb.outcome).toBe("superseded");
    });
  });

  describe("quarantine (pending conditional deletes, durable)", () => {
    function digestOf(token: string): string {
      return createHash("sha256").update(token, "utf8").digest("hex");
    }

    it("suppresses a quarantined pair from every read — including a fresh store instance — and the drain completes the delete", async () => {
      // Keep both stores' startup reserve scans off the lock used by the drain.
      for (let index = 0; index < 16; index += 1) {
        writeFileSync(
          join(workDir, `credentials.reserve.${index}`),
          Buffer.alloc(65_536, 0x5a),
          { mode: 0o600 },
        );
      }
      // Seed the same committed file and sidecar state as a completed sign-in,
      // without creating a prior lock operation in this startup scenario.
      const { mtimeMs } = await writeCredentialsFile(credentialsPath, CREDS, 0);
      await writeSidecarState(metaPath, {
        epoch: 1,
        lastMutation: "signIn",
        mtimeFloorMs: mtimeMs,
        pending: null,
      });
      const store = makeStore(refreshStub(rotateOk).fn);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      // The pair is durable on disk, but no reader is served it.
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
      expect(await store.read()).toBeNull();

      // RELAUNCH: a brand-new store over the same files (the app restarted
      // after a failed delete). Suppression holds from the persisted record,
      // and the startup drain completes the delete before anything adopts.
      const relaunched = makeStoreWaiting(
        refreshStub(rotateOk).fn,
        PRODUCTION_LOCK_WAIT_MS,
      );
      expect(await relaunched.read()).toBeNull();
      expect(await relaunched.drainQuarantine(null)).toBe(true);
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
      expect(existsSync(qPath)).toBe(false);
      expect(await relaunched.read()).toBeNull();
    });

    it.skipIf(!canForceCommitFailure)(
      "a failed conditional delete stays quarantined until a drain lands it",
      async () => {
        // The failed delete arms the store's own retry drain, which takes the
        // same lock as the drains below. It is parked so that only this
        // case's drains run.
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refreshStub(rotateOk).fn,
          500,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const qPath = quarantinePath(credentialsPath);
        // Pre-armed record (exactly as the register-before-attempt leaves
        // it), then the delete's WAL commit is blocked.
        writeFileSync(
          qPath,
          JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
        );
        chmodSync(workDir, 0o500);
        const failed = await store.signOutIfToken(CREDS.token, null);
        expect(failed.outcome).toBe("commit-failed");
        expect(held.heldCount()).toBe(1);
        // Still durable, still suppressed, drain still failing.
        expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
        expect(await store.read()).toBeNull();
        expect(await store.drainQuarantine(null)).toBe(false);
        // Heal: the drain deletes the pair; nothing was ever served it.
        chmodSync(workDir, 0o700);
        expect(await store.drainQuarantine(null)).toBe(true);
        expect(await readCredentialsFile(credentialsPath)).toBeNull();
        expect(await store.read()).toBeNull();
      },
    );

    it("drops residue digests whose pair is no longer durable", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf("long-gone-token")] }),
      );
      // The durable pair is NOT quarantined: reads serve it untouched.
      expect((await store.read())?.token).toBe(CREDS.token);
      expect(await store.drainQuarantine(null)).toBe(true);
      expect(existsSync(qPath)).toBe(false);
      expect((await store.read())?.token).toBe(CREDS.token);
    });

    it("rotate never serves or spends a quarantined pair — exact and mismatched expected", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      // (a) exact match: the quarantined pair must not be refresh-spent into
      // a successor the quarantine no longer names.
      const exact = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(exact.outcome).toBe("deleted");
      expect(exact.credentials).toBeNull();
      // (b) mismatched expected: the quarantined pair must not be handed out
      // as `superseded` for the caller to adopt.
      const mismatch = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: "tok-older",
        refreshTokenOverride: null,
        signal: null,
      });
      expect(mismatch.outcome).toBe("deleted");
      expect(mismatch.credentials).toBeNull();
      // The refresh transport was never invoked for either case.
      expect(refresh.calls()).toBe(0);
      // The pair is still durable — the DRAIN heals it, never a rotate.
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
    });

    it("the quarantine blocks serving and spending, never the delete that heals it", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      writeFileSync(
        qPath,
        JSON.stringify({ tokenDigests: [digestOf(CREDS.token)] }),
      );
      expect(await store.read()).toBeNull();
      // signOutIfToken sees the quarantined pair (it is the heal path) and
      // completes the delete that every other mutation is blind to.
      const healed = await store.signOutIfToken(CREDS.token, null);
      expect(healed.outcome).toBe("deleted");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
      expect(existsSync(qPath)).toBe(false);
    });

    it("signOutIfToken quarantines before attempting and clears on landing", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const qPath = quarantinePath(credentialsPath);
      const deleted = await store.signOutIfToken(CREDS.token, null);
      expect(deleted.outcome).toBe("deleted");
      // Landed cleanly: no quarantine residue.
      expect(existsSync(qPath)).toBe(false);
    });
  });

  describe("migrateFirstWrite (spend + guarded first-write)", () => {
    const MIGRATED_IDENTITY = {
      id: "u2",
      email: "grace@traycer.ai",
      name: "Grace",
    };
    const CANDIDATE = {
      token: "cand-tok",
      refreshToken: "cand-rt",
    };

    it("spends the candidate and first-writes the refreshed pair stamped with the probed identity (applied)", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].token).toBe(CANDIDATE.token);
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const onDisk = await readCredentialsFile(credentialsPath);
      expect(onDisk).toEqual({
        token: "cand-tok::server-pair",
        refreshToken: "rt::cand-tok::server-pair",
        savedAt: expect.any(String),
        user: MIGRATED_IDENTITY,
      });
    });

    it("refuses a signed-out tombstone BEFORE spending (tombstoned, no refresh)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      await store.signOut(null, undefined);
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(stub.calls()).toBe(0);
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("supersedes a changed snapshot BEFORE spending (superseded, no refresh)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store); // file now holds CREDS
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null, // expected absent, but the file is present
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect(stub.calls()).toBe(0);
    });

    it("returns refresh-rejected without writing when the candidate is dead", async () => {
      const store = makeStore(
        refreshStub(() => ({
          kind: "rejected",
          rejection: { kind: "credential", revocation: null },
        })).fn,
      );
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-rejected-credential");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("returns refresh-network without writing on a transient refresh failure", async () => {
      const store = makeStore(
        refreshStub(() => ({ kind: "network-error" })).fn,
      );
      const result = await store.migrateFirstWrite({
        candidate: CANDIDATE,
        identity: MIGRATED_IDENTITY,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("refresh-network");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it.skipIf(!canForceCommitFailure)(
      "arms the firstWrite continuation with the minted pair on commit failure (commit-failed)",
      async () => {
        // Freeze INSIDE the refresh stub - after the fail-closed marker arm
        // and the spend - so only the post-spend commit fails.
        const store = makeStore(
          refreshStub((token) => {
            chmodSync(workDir, 0o500);
            return rotateOk(token);
          }).fn,
        );
        const failed = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(failed.credentials?.token).toBe("cand-tok::r");
        expect(store.hasPendingContinuation()).toBe(true);
        chmodSync(workDir, 0o700); // unfreeze so cleanup + the retry can proceed
      },
    );
  });

  describe("commit-failed continuation (read-only parent dir)", () => {
    it.skipIf(!canForceCommitFailure)(
      "overlays the minted pair on read, then lands it on retry",
      async () => {
        const reserveReady = Promise.withResolvers<void>();
        lockContention.onLockReleased = async () => {
          if (await isCredentialsReserveComplete(credentialsPath))
            reserveReady.resolve();
        };
        // Freeze INSIDE the refresh (after the fail-closed marker arm and the
        // spend) so only the post-spend WAL write cannot land.
        const refresh = refreshStub((token) => {
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        await reserveReady.promise;
        lockContention.onLockReleased = null;
        const result = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(result.outcome).toBe("commit-failed");
        expect(result.credentials?.token).toBe("tok-0::r");
        expect(store.hasPendingContinuation()).toBe(true);
        // Disk still holds the spent base, but read() overlays the minted pair.
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-0",
        );
        expect((await store.read())?.token).toBe("tok-0::r");
        // Unfreeze. The armed background retry is parked, so only signIn's
        // preamble can land the pair.
        chmodSync(workDir, 0o700);
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        let lockBusyCount = 0;
        lockContention.onLockBusy = () => {
          lockBusyCount += 1;
        };
        const rerun = await store.signIn(CREDS, false, null);
        expect(rerun.outcome).toBe("applied");
        expect(lockBusyCount).toBe(0);
        // The interactive signIn's preamble drives the continuation first.
        expect(store.hasPendingContinuation()).toBe(false);
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "R9: a rotate entered while a continuation is pending drives it first and never re-adopts the spent base",
      async () => {
        // Freeze once, inside the FIRST refresh only: the arm and spend land,
        // the commit fails, and the later rotate's refresh works unfrozen.
        let frozen = false;
        const refresh = refreshStub((token) => {
          if (!frozen) {
            frozen = true;
            chmodSync(workDir, 0o500);
          }
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const failed = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        const mintedToken = failed.credentials?.token ?? "";
        expect(mintedToken).toBe("tok-0::r");
        chmodSync(workDir, 0o700);
        // The scheduler now holds the minted token in memory and rotates again
        // with it as the expected base. The disk still has the spent base until
        // the continuation lands, so a naive raw CAS would read `superseded` and
        // adopt the spent base back. The first-gate rule must prevent that.
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        const next = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: mintedToken,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(next.outcome).toBe("applied");
        expect(next.credentials?.token).toBe("tok-0::r::r");
        expect(store.hasPendingContinuation()).toBe(false);
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "R9: a re-entered rotate is refused (commit-failed) while the continuation stays unresolved, never re-spending the base",
      async () => {
        // Freeze inside the refresh: the post-spend commit cannot land, and
        // the dir STAYS frozen so the continuation cannot resolve either.
        const refresh = refreshStub((token) => {
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        const held = holdContinuationRetries(PRODUCTION_CONTINUATION_RETRY_MS);
        const store = makeStoreTimed(
          refresh.fn,
          PRODUCTION_LOCK_WAIT_MS,
          PRODUCTION_CONTINUATION_RETRY_MS,
        );
        await seedSignedIn(store);
        const first = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(first.outcome).toBe("commit-failed");
        expect(refresh.calls()).toBe(1);
        // Dir stays frozen -> the continuation cannot resolve. A second rotate
        // must NOT run its body against the spent base on disk (which would
        // return `superseded` with the base, or re-spend it): it is refused as
        // commit-failed carrying the still-pending minted pair.
        expect(held.heldCount()).toBeGreaterThanOrEqual(1);
        expect(store.hasPendingContinuation()).toBe(true);
        const second = await store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: "tok-0::r",
          refreshTokenOverride: null,
          signal: null,
        });
        expect(second.outcome).toBe("commit-failed");
        expect(second.credentials?.token).toBe("tok-0::r");
        expect(refresh.calls()).toBe(1); // no second spend
        expect(store.hasPendingContinuation()).toBe(true);
        chmodSync(workDir, 0o700); // afterEach also restores
      },
    );
  });
});
