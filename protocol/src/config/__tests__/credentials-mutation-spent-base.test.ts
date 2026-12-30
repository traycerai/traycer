import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCredentialsFile } from "../credentials";
import { isCredentialsReserveComplete } from "../credentials-reserve";
import {
  awaitCredentialReserve,
  awaitCredentialsLockRelease,
  awaitReserveLockUnlinkRefusal,
  gateCredentialsReserveFill,
  resetReserveLockUnlinkRefusal,
  reserveFault,
} from "./credentials-reserve.fixture";
import {
  queryPidStartFingerprint,
  withCredentialsLock,
} from "../credentials-lock";
import {
  createCredentialsMutationStore,
  CredentialsStoreUnavailableError,
  spentBaseMarkerPath,
  type CredentialsMutationStore,
  type ObservableCredentialsMutationStore,
  type RefreshFn,
} from "../credentials-mutation";
import {
  canForceCommitFailure,
  credentialsMutationFixture,
  CREDS,
  PRODUCTION_LOCK_WAIT_MS,
  refreshStub,
  rotateOk,
  singleUseRefreshServer,
} from "./credentials-mutation-fixture";

vi.hoisted(() => {
  vi.resetModules();
});

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn } = fixture;
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;
  const stores: CredentialsMutationStore[] = [];

  function makeStore(refresh: RefreshFn): ObservableCredentialsMutationStore {
    return fixture.makeStore(refresh, PRODUCTION_LOCK_WAIT_MS, 15);
  }

  beforeEach(() => {
    ({ workDir, credentialsPath, metaPath, lockPath } = fixture);
  });

  afterEach(() => {
    for (const store of stores) store.dispose();
    stores.length = 0;
  });

  describe("spent-base marker (cross-process double-spend gate)", () => {
    // The production path, not a local rebuild of the suffix: if this drifted,
    // every `existsSync(markerPath())` assertion below would hold against a
    // file nothing writes and the "marker is cleared" cases would go vacuous.
    function markerPath(): string {
      return spentBaseMarkerPath(credentialsPath);
    }

    function sha256(token: string): string {
      return createHash("sha256").update(token, "utf8").digest("hex");
    }

    // A marker as another LIVE process would have armed it: the vitest
    // parent's pid + real fingerprint, so the provably-dead probe sees a
    // living foreign owner.
    function writeForeignMarker(over: {
      readonly token: string;
      readonly ageMs: number;
    }): void {
      // Every deferral case below turns on this owner being a DIFFERENT live
      // process. If the runner ever gives a worker no distinguishable parent,
      // the marker would read as OUR OWN and the `spend-pending` assertions
      // would silently invert into "reclaimed and spent" - fail loudly instead.
      expect(process.ppid).not.toBe(process.pid);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(over.token),
          at: new Date(Date.now() - over.ageMs).toISOString(),
          ownerPid: process.ppid,
          ownerFingerprint: queryPidStartFingerprint(process.ppid),
        }),
        { mode: 0o600 },
      );
    }

    async function waitUntil(check: () => boolean): Promise<void> {
      const deadline = Date.now() + 3_000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error("waitUntil timed out");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    it("defers with spend-pending on a live foreign owner's fresh marker, spending nothing", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 0 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("spend-pending");
      expect(stub.calls()).toBe(0);
      // The marker survives - the owner still needs it.
      expect(existsSync(markerPath())).toBe(true);
    });

    it("reclaims a foreign marker past the TTL and spends", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 61_000 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("reclaims a provably-dead owner's marker immediately", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      const deadOwnerCode = "D".repeat(43);
      // A pid that cannot be a live process paired with a real-shaped record.
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: deadOwnerCode,
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].rotationCode).toBe(deadOwnerCode);
    });

    it("reads an older marker without a code and generates one", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toHaveLength(1);
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("replaces a malformed marker code", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: "malformed",
          at: new Date().toISOString(),
          ownerPid: 2 ** 22 - 7,
          ownerFingerprint: "long-gone",
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()[0].rotationCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it("reuses an aged same-base marker code", async () => {
      const server = singleUseRefreshServer();
      const store = makeStore(server.fn);
      await seedSignedIn(store);
      const agedCode = "A".repeat(43);
      writeFileSync(
        markerPath(),
        JSON.stringify({
          spentTokenDigest: sha256(CREDS.token),
          rotationCode: agedCode,
          at: new Date(Date.now() - 61_000).toISOString(),
          ownerPid: process.ppid,
          ownerFingerprint: queryPidStartFingerprint(process.ppid),
        }),
        { mode: 0o600 },
      );

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: agedCode },
      ]);
    });

    it.runIf(canForceCommitFailure)(
      "restarts after a failed save and adopts the single-use result with the same code",
      async () => {
        const server = singleUseRefreshServer();
        const firstStore = createCredentialsMutationStore({
          paths: { credentialsPath, metaPath, lockPath },
          onDiskPressure: null,
          lockWaitMs: PRODUCTION_LOCK_WAIT_MS,
          lockPollIntervalMs: 25,
          continuationRetryMs: 60_000,
          refresh: async (args) => {
            chmodSync(workDir, 0o500);
            return server.fn(args);
          },
        });
        stores.push(firstStore);
        await seedSignedIn(firstStore);

        const failed = await firstStore.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });

        expect(failed.outcome).toBe("commit-failed");
        expect(existsSync(markerPath())).toBe(true);
        const firstCode = server.requests()[0].rotationCode;
        expect(firstCode).toMatch(/^[A-Za-z0-9_-]{43}$/);

        firstStore.dispose();
        stores.splice(stores.indexOf(firstStore), 1);
        expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
        expect(existsSync(markerPath())).toBe(true);

        chmodSync(workDir, 0o700);
        const relaunched = makeStore(server.fn);
        const retried = await relaunched.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });

        expect(retried.outcome).toBe("applied");
        expect(retried.credentials?.token).toBe(`${CREDS.token}::server-pair`);
        expect(server.requests()).toEqual([
          { token: CREDS.token, rotationCode: firstCode },
          { token: CREDS.token, rotationCode: firstCode },
        ]);
        expect(await readCredentialsFile(credentialsPath)).toEqual(
          retried.credentials,
        );
        expect(existsSync(markerPath())).toBe(false);
      },
    );

    it("ignores an orphaned marker for a superseded base", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: "some-older-token", ageMs: 0 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("keeps its own marker armed across a network-ambiguous refresh, without self-blocking the retry", async () => {
      const server = singleUseRefreshServer();
      let attempts = 0;
      const store = makeStore(async (args) => {
        attempts += 1;
        const result = await server.fn(args);
        return attempts === 1 ? { kind: "network-error" } : result;
      });
      await seedSignedIn(store);

      const first = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(first.outcome).toBe("refresh-network");
      // The ambiguous spend leaves the marker guarding the base for siblings.
      expect(existsSync(markerPath())).toBe(true);
      const marker = JSON.parse(readFileSync(markerPath(), "utf8")) as {
        spentTokenDigest: string;
        rotationCode: string;
        ownerPid: number;
      };
      expect(marker.spentTokenDigest).toBe(sha256(CREDS.token));
      expect(marker.ownerPid).toBe(process.pid);

      // The owner's own retry is not blocked by its own marker.
      const second = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(second.outcome).toBe("applied");
      expect(server.requests()).toEqual([
        { token: CREDS.token, rotationCode: marker.rotationCode },
        { token: CREDS.token, rotationCode: marker.rotationCode },
      ]);
      expect(existsSync(markerPath())).toBe(false);
    });

    it("clears the marker on an explicit refresh rejection", async () => {
      const stub = refreshStub(() => ({
        kind: "rejected",
        rejection: { kind: "credential", revocation: null },
      }));
      const store = makeStore(stub.fn);
      await seedSignedIn(store);

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("refresh-rejected-credential");
      expect(existsSync(markerPath())).toBe(false);
    });

    it("keeps an explicit reauth verdict across stores without disabling a different refresh credential", async () => {
      const refused = refreshStub(() => ({
        kind: "rejected",
        needsReauth: true,
        rejection: { kind: "credential", revocation: "user-epoch" },
      }));
      const first = makeStore(refused.fn);
      await seedSignedIn(first);
      const args = {
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      };
      const denied = await first.rotate(args);
      expect(denied.outcome).toBe("refresh-rejected-credential");
      first.dispose();
      const next = refreshStub(rotateOk);
      const restarted = makeStore(next.fn);
      expect(await restarted.rotate(args)).toEqual(denied);
      expect(next.calls()).toBe(0);
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);
      const fresh = { ...CREDS, refreshToken: "fresh-login" };
      await restarted.signIn(fresh, false, null);
      expect((await restarted.rotate(args)).outcome).toBe("applied");
      expect(next.calls()).toBe(1);
    });

    it("does not block the live file after a refused migration override", async () => {
      const refused = refreshStub(() => ({
        kind: "rejected",
        needsReauth: true,
        rejection: { kind: "credential", revocation: null },
      }));
      const store = makeStore(refused.fn);
      await seedSignedIn(store);
      const args = {
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: "old-login",
        signal: null,
      };
      await store.rotate(args);
      const next = refreshStub(rotateOk);
      const sibling = makeStore(next.fn);
      expect((await sibling.rotate(args)).outcome).toBe(
        "refresh-rejected-credential",
      );
      expect(next.calls()).toBe(0);
      expect(
        (await sibling.rotate({ ...args, refreshTokenOverride: null })).outcome,
      ).toBe("applied");
      expect(next.calls()).toBe(1);
    });

    it.each(["override", "first write"])(
      "retains two legacy refusals across a restart during %s",
      async (path) => {
        const server = refreshStub(() => ({
          kind: "rejected",
          needsReauth: true,
          rejection: { kind: "credential", revocation: null },
        }));
        const reject = (store: CredentialsMutationStore, candidate: string) =>
          path === "override"
            ? store.rotate({
                expectedUserId: CREDS.user.id,
                expectedToken: CREDS.token,
                refreshTokenOverride: candidate,
                signal: null,
              })
            : store.migrateFirstWrite({
                candidate: {
                  token: "legacy-" + candidate,
                  refreshToken: candidate,
                },
                identity: CREDS.user,
                expectedFile: null,
                signal: null,
              });
        const store = makeStore(server.fn);
        if (path === "override") await seedSignedIn(store);
        await reject(store, "legacy-one");
        await reject(store, "legacy-two");
        expect(server.calls()).toBe(2);
        store.dispose();
        const next = refreshStub(rotateOk);
        const restarted = makeStore(next.fn);
        for (const candidate of ["legacy-one", "legacy-two"]) {
          expect((await reject(restarted, candidate)).outcome).toBe(
            "refresh-rejected-credential",
          );
        }
        expect(next.calls()).toBe(0);
        if (path === "first write") await seedSignedIn(restarted);
        expect(
          (
            await restarted.rotate({
              expectedUserId: CREDS.user.id,
              expectedToken: CREDS.token,
              refreshTokenOverride: null,
              signal: null,
            })
          ).outcome,
        ).toBe("applied");
        expect(next.calls()).toBe(1);
      },
    );

    it("a landed interactive sign-in clears any marker", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeForeignMarker({ token: CREDS.token, ageMs: 0 });

      await seedSignedIn(store);

      expect(existsSync(markerPath())).toBe(false);
    });

    it("a future-dated foreign marker still defers (liveness dominates a clock step)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      // `at` 30s in the future: a backward clock step between the owner's
      // write and this read. The owner is live, so the spend must still defer.
      writeForeignMarker({ token: CREDS.token, ageMs: -30_000 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("spend-pending");
      expect(stub.calls()).toBe(0);
    });

    it("treats a torn marker as no marker (a crash mid-write precedes any spend)", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      writeFileSync(markerPath(), '{"spentTokenDigest": "tru', { mode: 0o600 });

      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });

      expect(result.outcome).toBe("applied");
      expect(stub.calls()).toBe(1);
    });

    it("fails closed when a marker exists but cannot be read", async () => {
      const stub = refreshStub(rotateOk);
      const store = makeStore(stub.fn);
      await seedSignedIn(store);
      // A directory at the marker path: readFile faults (EISDIR), proving
      // nothing about a sibling's in-flight spend - so no spend may proceed.
      mkdirSync(markerPath());

      await expect(
        store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        }),
      ).rejects.toBeInstanceOf(CredentialsStoreUnavailableError);
      expect(stub.calls()).toBe(0);
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it.runIf(canForceCommitFailure)(
      "refuses to spend when the marker cannot be armed (fail-closed canary)",
      async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        await seedSignedIn(store);
        // Freeze the credentials+meta dir BEFORE the rotate: the arm write is
        // the first mutation to hit it, and must refuse the spend outright -
        // a store that cannot record the spend would also fail the commit.
        chmodSync(workDir, 0o500);

        await expect(
          store.rotate({
            expectedUserId: CREDS.user.id,
            expectedToken: CREDS.token,
            refreshTokenOverride: null,
            signal: null,
          }),
        ).rejects.toBeInstanceOf(CredentialsStoreUnavailableError);
        expect(stub.calls()).toBe(0);

        chmodSync(workDir, 0o700);
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          CREDS.token,
        );
      },
    );

    describe("migration spends under the same marker protocol", () => {
      const MIGRATED_IDENTITY = {
        id: "u2",
        email: "grace@traycer.ai",
        name: "Grace",
      };
      const CANDIDATE = {
        token: "cand-tok",
        refreshToken: "cand-rt",
      };

      it("defers with spend-pending on a live foreign migrator's candidate marker, spending nothing", async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        writeForeignMarker({ token: CANDIDATE.token, ageMs: 0 });

        const result = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });

        expect(result.outcome).toBe("spend-pending");
        expect(stub.calls()).toBe(0);
        expect(existsSync(markerPath())).toBe(true);
      });

      it("defers on a live foreign marker for the FILE's base pair (an in-flight rotate)", async () => {
        const stub = refreshStub(rotateOk);
        const store = makeStore(stub.fn);
        await seedSignedIn(store);
        writeForeignMarker({ token: CREDS.token, ageMs: 0 });

        const result = await store.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: CREDS,
          signal: null,
        });

        expect(result.outcome).toBe("spend-pending");
        expect(stub.calls()).toBe(0);
      });

      it("keeps its marker armed across a network-ambiguous spend; a sibling migrator defers", async () => {
        const storeA = makeStore(
          refreshStub(() => ({ kind: "network-error" })).fn,
        );
        const ambiguous = await awaitCredentialReserve(fixture, () =>
          storeA.migrateFirstWrite({
            candidate: CANDIDATE,
            identity: MIGRATED_IDENTITY,
            expectedFile: null,
            signal: null,
          }),
        );
        expect(ambiguous.outcome).toBe("refresh-network");
        // The candidate may have been consumed server-side: the marker stays.
        const marker = JSON.parse(readFileSync(markerPath(), "utf8")) as {
          spentTokenDigest: string;
          ownerPid: number;
        };
        expect(marker.spentTokenDigest).toBe(sha256(CANDIDATE.token));
        expect(marker.ownerPid).toBe(process.pid);

        // Sibling-process view (in-process stores share our pid, so re-stamp
        // the owner as the live parent), then a competing migration.
        writeForeignMarker({ token: CANDIDATE.token, ageMs: 0 });
        const stubB = refreshStub(rotateOk);
        const storeB = makeStore(stubB.fn);
        const deferred = await storeB.migrateFirstWrite({
          candidate: CANDIDATE,
          identity: MIGRATED_IDENTITY,
          expectedFile: null,
          signal: null,
        });
        expect(deferred.outcome).toBe("spend-pending");
        expect(stubB.calls()).toBe(0);
      });

      it("reports lock-busy while a real sibling reserve fill owns the lock", async () => {
        const stubA = refreshStub(() => ({ kind: "network-error" }));
        const storeA = makeStore(stubA.fn);
        const gate = gateCredentialsReserveFill(credentialsPath);
        let lockReleased: Promise<void> | undefined;
        let storeB: ObservableCredentialsMutationStore | undefined;
        let storeB2: ObservableCredentialsMutationStore | undefined;
        try {
          const ambiguous = await storeA.migrateFirstWrite({
            candidate: CANDIDATE,
            identity: MIGRATED_IDENTITY,
            expectedFile: null,
            signal: null,
          });
          expect(ambiguous.outcome).toBe("refresh-network");
          await gate.waitForEntry();
          expect(JSON.parse(readFileSync(lockPath, "utf8")).reason).toBe(
            "credentials-reserve",
          );

          writeForeignMarker({ token: CANDIDATE.token, ageMs: 0 });
          const stubB = refreshStub(rotateOk);
          storeB = fixture.makeStore(stubB.fn, 0, 15);
          const deferred = await storeB.migrateFirstWrite({
            candidate: CANDIDATE,
            identity: MIGRATED_IDENTITY,
            expectedFile: null,
            signal: null,
          });
          expect(deferred.outcome).toBe("lock-busy");
          expect(stubB.calls()).toBe(0);
          expect(existsSync(markerPath())).toBe(true);

          storeB.dispose();
          storeB = undefined;
          lockReleased = awaitCredentialsLockRelease(
            { lockPath },
            async () => {},
          );
          gate.release();
          await lockReleased;
          expect(await isCredentialsReserveComplete(credentialsPath)).toBe(
            true,
          );
          const stubB2 = refreshStub(rotateOk);
          storeB2 = makeStore(stubB2.fn);
          const spendPending = await storeB2.migrateFirstWrite({
            candidate: CANDIDATE,
            identity: MIGRATED_IDENTITY,
            expectedFile: null,
            signal: null,
          });
          expect(spendPending.outcome).toBe("spend-pending");
          expect(stubB2.calls()).toBe(0);
          expect(stubA.calls()).toBe(1);
        } finally {
          if (gate.hasEntered() && lockReleased === undefined)
            lockReleased = awaitCredentialsLockRelease(
              { lockPath },
              async () => {},
            );
          gate.release();
          gate.clear();
          try {
            if (lockReleased !== undefined) await lockReleased;
          } finally {
            storeA.dispose();
            storeB?.dispose();
            storeB2?.dispose();
          }
        }
      });

      it.runIf(canForceCommitFailure)(
        "holds the marker through a commit failure and releases it when the continuation lands",
        async () => {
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
          expect(store.hasPendingContinuation()).toBe(true);
          // Armed before the freeze; guards the spent candidate for siblings.
          expect(existsSync(markerPath())).toBe(true);

          chmodSync(workDir, 0o700);
          // Wait on the marker too, not just the flag: the continuation clears
          // `pending` BEFORE it awaits the marker unlink (both still under the
          // lock, so no other process can observe the gap - but this in-process
          // reader can, and did, flakily).
          await waitUntil(
            () => !store.hasPendingContinuation() && !existsSync(markerPath()),
          );
          expect((await readCredentialsFile(credentialsPath))?.token).toBe(
            "cand-tok::r",
          );
        },
      );
    });

    it.runIf(canForceCommitFailure)(
      "arms the marker through a post-spend commit failure; a foreign owner defers; the landed continuation releases it",
      async () => {
        const stubA = refreshStub((token) => {
          // Freeze the credentials+meta dir AFTER the marker is armed and the
          // spend has happened, so only the WAL commit fails.
          chmodSync(workDir, 0o500);
          return rotateOk(token);
        });
        // Park the automatic retry. `driveContinuation()` takes the same lock B's
        // observe needs; under parallel load that hold can outlive B's wait
        // and the pin reads `lock-busy` instead of the marker gate.
        // `continuationRetryMs` is the injected test hook; we drive the
        // parked continuation explicitly after the sibling observe.
        const storeA = createCredentialsMutationStore({
          paths: { credentialsPath, metaPath, lockPath },
          onDiskPressure: null,
          refresh: stubA.fn,
          lockWaitMs: PRODUCTION_LOCK_WAIT_MS,
          lockPollIntervalMs: 25,
          continuationRetryMs: 60_000,
        });
        stores.push(storeA);
        await seedSignedIn(storeA);

        const failed = await storeA.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(storeA.hasPendingContinuation()).toBe(true);
        // The marker landed BEFORE the freeze and guards the spent base.
        expect(existsSync(markerPath())).toBe(true);

        // Simulate the sibling-PROCESS view: in-process, store B shares our
        // pid, so re-stamp the marker's owner as the (live) parent process.
        chmodSync(workDir, 0o700);
        writeForeignMarker({ token: CREDS.token, ageMs: 0 });
        chmodSync(workDir, 0o500);

        const stubB = refreshStub(rotateOk);
        const storeB = makeStore(stubB.fn);
        const deferred = await storeB.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(deferred.outcome).toBe("spend-pending");
        expect(stubB.calls()).toBe(0);

        // Unfreeze and land A's parked continuation under the lock preamble.
        // Rotate against the spent base: land first, then the body sees the
        // successor and returns superseded - no second spend. After this
        // returns, `pending` and the marker are both gone (no timer race).
        chmodSync(workDir, 0o700);
        const landed = await storeA.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(storeA.hasPendingContinuation()).toBe(false);
        expect(existsSync(markerPath())).toBe(false);
        expect(landed.outcome).toBe("superseded");
        expect(landed.credentials?.token).toBe(`${CREDS.token}::r`);
        expect(stubA.calls()).toBe(1);

        const adopted = await storeB.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        });
        expect(adopted.outcome).toBe("superseded");
        expect(stubB.calls()).toBe(0);
        expect(adopted.credentials?.token).toBe(`${CREDS.token}::r`);
      },
    );
  });

  it("sees a reserve completed after the last lock release", async () => {
    // Another process can finish the fill after the final lock release, with no lock taken.
    await awaitCredentialReserve(fixture, async () => {
      const released = await withCredentialsLock(
        {
          lockPath: fixture.lockPath,
          reason: "released writer",
          waitMs: PRODUCTION_LOCK_WAIT_MS,
          pollIntervalMs: 10,
          signal: null,
        },
        async () => {},
      );
      expect(released.acquired).toBe(true);
      for (let index = 0; index < 16; index += 1) {
        writeFileSync(
          `${fixture.credentialsPath}.reserve.${index}`,
          Buffer.alloc(64 * 1024),
        );
      }
    });

    expect(await isCredentialsReserveComplete(fixture.credentialsPath)).toBe(
      true,
    );
    expect(existsSync(fixture.lockPath)).toBe(false);
  });

  it("sees a reserve completed by a fill whose lock release is refused", async () => {
    // A fill that cannot unlink its lock leaves the lock file behind but the reserve is whole.
    reserveFault.lockUnlinkRefusals = 3;
    try {
      makeStore(async () => ({ kind: "network-error" }));
      await awaitCredentialReserve(fixture, async () => {});
      await awaitReserveLockUnlinkRefusal();

      expect(reserveFault.lockUnlinkRefusals).toBe(0);
      expect(existsSync(fixture.lockPath)).toBe(true);
      expect(JSON.parse(readFileSync(fixture.lockPath, "utf8")).reason).toBe(
        "credentials-reserve",
      );
      expect(await isCredentialsReserveComplete(fixture.credentialsPath)).toBe(
        true,
      );
    } finally {
      resetReserveLockUnlinkRefusal();
      rmSync(fixture.lockPath, { force: true });
    }
  });
});
