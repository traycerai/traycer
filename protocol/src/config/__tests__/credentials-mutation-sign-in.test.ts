import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  readCredentialsFile,
  writeCredentialsFile,
  type StoredCredentials,
} from "../credentials";
import type { MutationResult, RefreshFn } from "../credentials-mutation";
import { credentialsSignOutGenerationPath } from "../credentials-sign-out";
import {
  runInitGate,
  readSidecar,
  writeSidecarState,
} from "../credentials-wal";
import {
  credentialsMutationFixture,
  CREDS,
  isWindows,
  PRODUCTION_LOCK_WAIT_MS,
  refreshStub,
  rotateOk,
} from "./credentials-mutation-fixture";

vi.hoisted(() => {
  vi.resetModules();
});

const markerRenameFault = vi.hoisted(() => ({
  path: "",
  active: false,
}));
const signOutSyncProbe = vi.hoisted(() => ({
  directoryPath: "",
  sidecarPath: "",
  credentialsPath: "",
  failBeforeUnlink: false,
  failAfterUnlink: false,
  unlinked: false,
  events: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (String(args[0]) !== signOutSyncProbe.directoryPath) return handle;
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        const state = JSON.parse(
          readFileSync(signOutSyncProbe.sidecarPath, "utf8"),
        ) as {
          lastMutation: string | null;
          pending: { op: string } | null;
        };
        signOutSyncProbe.events.push(
          signOutSyncProbe.unlinked
            ? state.pending === null && state.lastMutation === "signOut"
              ? "finalized-sync"
              : "early-post-unlink-sync"
            : state.pending?.op === "signOut"
              ? "prepared-sync"
              : "unprepared-sync",
        );
        if (
          (signOutSyncProbe.unlinked && signOutSyncProbe.failAfterUnlink) ||
          (!signOutSyncProbe.unlinked && signOutSyncProbe.failBeforeUnlink)
        )
          throw Object.assign(new Error("simulated directory sync failure"), {
            code: "EIO",
          });
        await sync();
      });
      return handle;
    },
    unlink: vi.fn(async (...args: Parameters<typeof actual.unlink>) => {
      await actual.unlink(...args);
      if (String(args[0]) === signOutSyncProbe.credentialsPath) {
        signOutSyncProbe.events.push("credential-unlink");
        signOutSyncProbe.unlinked = true;
      }
    }),
    rename: vi.fn((...args: Parameters<typeof actual.rename>) => {
      if (
        markerRenameFault.active &&
        String(args[1]) === markerRenameFault.path
      ) {
        throw Object.assign(new Error("simulated marker replacement denial"), {
          code: "EACCES",
        });
      }
      return actual.rename(...args);
    }),
  };
});

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const canForceCommitFailure = !isWindows && !isRoot;

describe("credentials mutation store", () => {
  const fixture = credentialsMutationFixture();
  const { seedSignedIn } = fixture;
  let workDir: string;
  let credentialsPath: string;
  let metaPath: string;
  let lockPath: string;

  beforeEach(() => {
    ({ workDir, credentialsPath, metaPath, lockPath } = fixture);
    markerRenameFault.path = "";
    markerRenameFault.active = false;
    signOutSyncProbe.directoryPath = "";
    signOutSyncProbe.sidecarPath = "";
    signOutSyncProbe.credentialsPath = "";
    signOutSyncProbe.failBeforeUnlink = false;
    signOutSyncProbe.failAfterUnlink = false;
    signOutSyncProbe.unlinked = false;
    signOutSyncProbe.events.length = 0;
  });

  function makeStoreWaiting(refresh: RefreshFn, lockWaitMs: number) {
    return fixture.makeStore(refresh, lockWaitMs, 15);
  }

  function makeStore(refresh: RefreshFn) {
    return makeStoreWaiting(refresh, 500);
  }

  // dispose() cannot recall a retry that has already started, and one that
  // outlives a case's frozen directory lands the write the case holds back.
  function makeStoreThatNeverRetries(refresh: RefreshFn) {
    return fixture.makeStore(refresh, 500, 60_000);
  }

  describe("signIn / signOut", () => {
    it.each([
      ["fresh sign-out", "directory"],
      ["fresh sign-out", "stale marker with EACCES"],
      ["pending sign-out recovery", "directory"],
      ["pending sign-out recovery", "stale marker with EACCES"],
    ] as const)(
      "%s remains usable with a %s marker path",
      async (transition, obstruction) => {
        const refresh = refreshStub(rotateOk);
        const store = makeStore(refresh.fn);
        await seedSignedIn(store);
        const markerPath = credentialsSignOutGenerationPath(credentialsPath);
        const staleMarker = "37\n";
        if (obstruction === "directory") {
          mkdirSync(markerPath);
        } else {
          writeFileSync(markerPath, staleMarker);
          markerRenameFault.path = markerPath;
          markerRenameFault.active = true;
        }

        if (transition === "pending sign-out recovery") {
          const read = await readSidecar(metaPath);
          if (read.kind !== "present") {
            throw new Error("the signed-in WAL state was not present");
          }
          if (obstruction === "stale marker with EACCES") {
            rmSync(credentialsPath, { force: true });
          }
          await writeSidecarState(metaPath, {
            ...read.state,
            pending: {
              op: "signOut",
              nextEpoch: read.state.epoch + 1,
              targetDigest: null,
              floorCandidate: read.state.mtimeFloorMs,
            },
          });
        }

        let transitionResult: MutationResult | null = null;
        let transitionError: unknown = null;
        try {
          transitionResult =
            transition === "fresh sign-out"
              ? await store.signOut(null, undefined)
              : await store.rotate({
                  expectedUserId: CREDS.user.id,
                  expectedToken: CREDS.token,
                  refreshTokenOverride: null,
                  signal: null,
                });
        } catch (error) {
          transitionError = error;
        }
        if (transition === "pending sign-out recovery") {
          expect(await readCredentialsFile(credentialsPath)).toBeNull();
        }
        let signedIn: MutationResult | null = null;
        let signInError: unknown = null;
        try {
          signedIn = await store.signIn(
            { ...CREDS, token: "tok-after-marker-block" },
            false,
            null,
          );
        } catch (error) {
          signInError = error;
        }
        markerRenameFault.active = false;

        expect(transitionResult).not.toBeNull();
        expect(transitionError).toBeNull();
        expect(signInError).toBeNull();
        if (transition === "fresh sign-out") {
          expect(transitionResult?.outcome).toBe("deleted");
        } else {
          expect(transitionResult?.outcome).toBe("deleted");
          expect(refresh.calls()).toBe(0);
        }
        expect(signedIn?.outcome).toBe("applied");
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-after-marker-block",
        );
        if (obstruction === "stale marker with EACCES") {
          expect(readFileSync(markerPath, "utf8")).toBe(staleMarker);
        }
      },
    );

    it.each(["malformed", "unreadable"] as const)(
      "ignores a %s leftover journal and orphan stage at startup, sign-in and sign-out",
      async (leftover) => {
        const journalPath = `${credentialsPath}.retirements.json`;
        const stagePath = `${metaPath}.retirement-${randomUUID()}`;
        const stageContents = "partial stage evidence";
        const journalContents = "{";
        if (leftover === "malformed")
          writeFileSync(journalPath, journalContents);
        else {
          mkdirSync(journalPath);
          writeFileSync(join(journalPath, "preserve.txt"), "journal evidence");
        }
        writeFileSync(stagePath, stageContents);

        await expect(
          runInitGate({
            paths: { credentialsPath, metaPath },
            lockPath,
            waitMs: 500,
            pollIntervalMs: 15,
          }),
        ).resolves.toBe("ready");
        // The store's background reserve fill must not compete with the
        // simulated startup gate for the fixture lock.
        const store = makeStore(refreshStub(rotateOk).fn);
        await expect(store.read()).resolves.toBeNull();
        await seedSignedIn(store);
        rmSync(credentialsPath);
        await expect(store.observe(CREDS.token)).resolves.toMatchObject({
          kind: "absent",
          file: null,
          served: null,
        });
        expect(
          (await store.signIn({ ...CREDS, token: "tok-leftover" }, false, null))
            .outcome,
        ).toBe("applied");
        expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
        expect(readFileSync(stagePath, "utf8")).toBe(stageContents);
        if (leftover === "malformed") {
          expect(readFileSync(journalPath, "utf8")).toBe(journalContents);
        } else {
          expect(lstatSync(journalPath).isDirectory()).toBe(true);
          expect(readFileSync(join(journalPath, "preserve.txt"), "utf8")).toBe(
            "journal evidence",
          );
        }
      },
    );

    it.skipIf(isWindows)(
      "syncs the prepared sign-out directory before unlink and tolerates the final sync failing",
      async () => {
        const store = makeStore(refreshStub(rotateOk).fn);
        await seedSignedIn(store);
        signOutSyncProbe.directoryPath = dirname(metaPath);
        signOutSyncProbe.sidecarPath = metaPath;
        signOutSyncProbe.credentialsPath = credentialsPath;
        signOutSyncProbe.failAfterUnlink = true;

        const result = await store.signOut(null, undefined);

        expect(result.outcome).toBe("deleted");
        expect(existsSync(credentialsPath)).toBe(false);
        expect(signOutSyncProbe.events).toEqual([
          "prepared-sync",
          "credential-unlink",
          "finalized-sync",
        ]);
      },
    );

    it.skipIf(isWindows)(
      "keeps credentials when prepare sync fails, then syncs again before recovery unlinks",
      async () => {
        const store = makeStoreWaiting(
          refreshStub(rotateOk).fn,
          PRODUCTION_LOCK_WAIT_MS,
        );
        await seedSignedIn(store);
        signOutSyncProbe.directoryPath = dirname(metaPath);
        signOutSyncProbe.sidecarPath = metaPath;
        signOutSyncProbe.credentialsPath = credentialsPath;
        signOutSyncProbe.failBeforeUnlink = true;

        expect((await store.signOut(null, undefined)).outcome).toBe(
          "commit-failed",
        );
        expect(existsSync(credentialsPath)).toBe(true);
        expect(signOutSyncProbe.events).not.toContain("credential-unlink");
        // The failed store's own reserve fill must not compete with the
        // simulated startup gates for the fixture lock.
        store.dispose();

        const failedPrepareSyncs = signOutSyncProbe.events.filter(
          (event) => event === "prepared-sync",
        ).length;
        await expect(
          runInitGate({
            paths: { credentialsPath, metaPath },
            lockPath,
            waitMs: PRODUCTION_LOCK_WAIT_MS,
            pollIntervalMs: 15,
          }),
        ).resolves.toBe("unavailable");
        expect(existsSync(credentialsPath)).toBe(true);
        expect(
          signOutSyncProbe.events.filter((event) => event === "prepared-sync")
            .length,
        ).toBeGreaterThan(failedPrepareSyncs);
        expect(signOutSyncProbe.events).not.toContain("credential-unlink");

        signOutSyncProbe.failBeforeUnlink = false;
        await expect(
          runInitGate({
            paths: { credentialsPath, metaPath },
            lockPath,
            waitMs: PRODUCTION_LOCK_WAIT_MS,
            pollIntervalMs: 15,
          }),
        ).resolves.toBe("ready");
        expect(existsSync(credentialsPath)).toBe(false);
        expect(signOutSyncProbe.events.slice(-3)).toEqual([
          "prepared-sync",
          "credential-unlink",
          "finalized-sync",
        ]);
      },
    );

    it.each([null, "{", "null"])(
      "records sign-out and preserves the marker on sign-in (prior contents %j)",
      async (priorContents) => {
        const store = makeStore(refreshStub(rotateOk).fn);
        await seedSignedIn(store);
        const markerPath = credentialsSignOutGenerationPath(credentialsPath);
        if (priorContents === null) {
          expect(existsSync(markerPath)).toBe(false);
        } else {
          writeFileSync(markerPath, priorContents);
        }

        const out = await store.signOut(null, undefined);
        const markerAfterSignOut = readFileSync(markerPath, "utf8");
        const back = await store.signIn(
          { ...CREDS, token: "tok-2" },
          false,
          null,
        );

        expect(back.outcome).toBe("applied");
        expect(out.outcome).toBe("deleted");
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          "tok-2",
        );
        expect(markerAfterSignOut).not.toBe(priorContents);
        expect(readFileSync(markerPath, "utf8")).toBe(markerAfterSignOut);
      },
    );

    it("preserveRefreshTokenIfBlank carries over the on-disk refresh token read fresh under the lock", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        { ...CREDS, token: "tok-2", refreshToken: "" },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe(CREDS.refreshToken);
      expect((await readCredentialsFile(credentialsPath))?.refreshToken).toBe(
        CREDS.refreshToken,
      );
    });

    it("preserveRefreshTokenIfBlank does not resurrect a refresh token when there is no file yet", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      const result = await store.signIn(
        { ...CREDS, refreshToken: "" },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
    });

    it("a blank refreshToken is written as-is when preserveRefreshTokenIfBlank is false", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        { ...CREDS, token: "tok-2", refreshToken: "" },
        false,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
    });

    it("preserveRefreshTokenIfBlank never pairs a foreign refresh token with a different account", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.signIn(
        {
          ...CREDS,
          token: "tok-2",
          refreshToken: "",
          user: { id: "u2", email: "bo@traycer.ai", name: "Bo" },
        },
        true,
        null,
      );
      expect(result.outcome).toBe("applied");
      expect(result.credentials?.refreshToken).toBe("");
      expect(result.credentials?.user.id).toBe("u2");
      expect((await readCredentialsFile(credentialsPath))?.refreshToken).toBe(
        "",
      );
    });
  });

  describe("signOutIfToken (conditional delete under the file lock)", () => {
    it("deletes only an exact token match; anything else is kept as superseded", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const kept = await store.signOutIfToken("tok-other", null);
      expect(kept.outcome).toBe("superseded");
      expect(kept.credentials?.token).toBe("tok-0");
      expect(await readCredentialsFile(credentialsPath)).toEqual(CREDS);

      const deleted = await store.signOutIfToken("tok-0", null);
      expect(deleted.outcome).toBe("deleted");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();

      // Absent file: nothing to undo, reported as kept, never an error.
      const absent = await store.signOutIfToken("tok-0", null);
      expect(absent.outcome).toBe("superseded");
      expect(absent.credentials).toBeNull();
    });

    it("window A's stale undo vs window B's signIn on the shared file: B survives either order", async () => {
      // Two independent stores on the SAME paths model two windows' main-side
      // mutations serialized only by the real file lock.
      const storeA = makeStoreWaiting(
        refreshStub(rotateOk).fn,
        PRODUCTION_LOCK_WAIT_MS,
      );
      const storeB = makeStoreWaiting(
        refreshStub(rotateOk).fn,
        PRODUCTION_LOCK_WAIT_MS,
      );
      const bPair: StoredCredentials = {
        ...CREDS,
        token: "tok-b",
        refreshToken: "rt-b",
      };

      // Order 1: B's sign-in lands first. A's conditional delete compares
      // INSIDE its own lock acquisition, observes B's pair, and keeps it —
      // the interleave that a composed get()+delete() would have destroyed.
      await storeA.signIn(CREDS, false, null);
      expect((await storeB.signIn(bPair, false, null)).outcome).toBe("applied");
      const staleUndo = await storeA.signOutIfToken("tok-0", null);
      expect(staleUndo.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");

      // Order 2: A's undo lands first (deletes its own stale pair), then B
      // signs in — B's pair is the end state either way.
      rmSync(credentialsPath, { force: true });
      await storeA.signIn(CREDS, false, null);
      expect((await storeA.signOutIfToken("tok-0", null)).outcome).toBe(
        "deleted",
      );
      expect((await storeB.signIn(bPair, false, null)).outcome).toBe("applied");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");

      // And concurrently, for good measure: whichever side wins the lock,
      // the file never ends up without B's pair.
      rmSync(credentialsPath, { force: true });
      await storeA.signIn(CREDS, false, null);
      const [bOut, aOut] = await Promise.all([
        storeB.signIn(bPair, false, null),
        storeA.signOutIfToken("tok-0", null),
      ]);
      expect(bOut.outcome).toBe("applied");
      expect(["deleted", "superseded"]).toContain(aOut.outcome);
      expect((await readCredentialsFile(credentialsPath))?.token).toBe("tok-b");
    });
  });

  describe("updateProfile", () => {
    it("merges the user block when the token matches, leaving tokens untouched", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.updateProfile({
        expectedToken: CREDS.token,
        user: { ...CREDS.user, name: "Ada Lovelace" },
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      const file = await readCredentialsFile(credentialsPath);
      expect(file?.token).toBe(CREDS.token); // unchanged
      expect(file?.user.name).toBe("Ada Lovelace");
    });

    it("skips (superseded) when a sibling rotated under it", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      const result = await store.updateProfile({
        expectedToken: "stale",
        user: { ...CREDS.user, name: "X" },
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Ada",
      );
    });
  });

  describe("guardedSignIn (migration first-write)", () => {
    it("refuses to resurrect a signed-out session (tombstoned)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      await store.signOut(null, undefined);
      const result = await store.guardedSignIn({
        credentials: CREDS,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(await readCredentialsFile(credentialsPath)).toBeNull();
    });

    it("writes when the file is absent and no tombstone stands (applied)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      const result = await store.guardedSignIn({
        credentials: CREDS,
        expectedFile: null,
        signal: null,
      });
      expect(result.outcome).toBe("applied");
      expect((await readCredentialsFile(credentialsPath))?.token).toBe(
        CREDS.token,
      );
    });

    it("supersedes when the file snapshot no longer matches", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store); // file now holds CREDS.token
      const result = await store.guardedSignIn({
        credentials: { ...CREDS, token: "migrated" },
        expectedFile: { ...CREDS, token: "some-old-token" },
        signal: null,
      });
      expect(result.outcome).toBe("superseded");
    });

    it("supersedes a same-token content change instead of clobbering it (full-file guard)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const snapshot = await readCredentialsFile(credentialsPath);
      // A sibling rewrites the user block but keeps the token (and epoch).
      await writeCredentialsFile(
        credentialsPath,
        { ...CREDS, user: { ...CREDS.user, name: "Newer" } },
        0,
      );
      const result = await store.guardedSignIn({
        credentials: { ...CREDS, token: "migrated" },
        expectedFile: snapshot,
        signal: null,
      });
      // A token-only guard would have matched and clobbered; the full-file
      // digest rejects the stale snapshot.
      expect(result.outcome).toBe("superseded");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Newer",
      );
    });
  });

  describe("tombstone guards", () => {
    it("rotate refuses to resurrect a signed-out session when F is recreated (tombstoned)", async () => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await seedSignedIn(store);
      await store.signOut(null, undefined); // sidecar tombstone stands
      // A raw/legacy writer recreates a matching file out-of-band.
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const result = await store.rotate({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        refreshTokenOverride: null,
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect(refresh.calls()).toBe(0); // never spent
    });

    it("updateProfile refuses to clear a sign-out tombstone (tombstoned)", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      await store.signOut(null, undefined);
      await writeCredentialsFile(credentialsPath, CREDS, 0);
      const result = await store.updateProfile({
        expectedToken: CREDS.token,
        user: { ...CREDS.user, name: "X" },
        signal: null,
      });
      expect(result.outcome).toBe("tombstoned");
      expect((await readCredentialsFile(credentialsPath))?.user.name).toBe(
        "Ada",
      );
    });
  });

  describe("firstWrite read overlay (sidecar-gated)", () => {
    it.skipIf(!canForceCommitFailure)(
      "does not ghost a sibling sign-out that landed while a first-write is pending",
      async () => {
        const store = makeStoreThatNeverRetries(refreshStub(rotateOk).fn);
        chmodSync(workDir, 0o500); // freeze so the first-write commit fails
        const failed = await store.guardedSignIn({
          credentials: CREDS,
          expectedFile: null,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        expect(store.hasPendingContinuation()).toBe(true);
        chmodSync(workDir, 0o700);
        // A sibling committed a sign-out tombstone (epoch advanced), F absent.
        await writeSidecarState(metaPath, {
          epoch: 1,
          lastMutation: "signOut",
          mtimeFloorMs: 0,
          pending: null,
        });
        expect(await store.read()).toBeNull(); // gated, not resurrected
      },
    );

    it.skipIf(!canForceCommitFailure)(
      "overlays the minted pair over a matching legacy file until the first-write lands",
      async () => {
        const store = makeStoreThatNeverRetries(refreshStub(rotateOk).fn);
        await writeCredentialsFile(credentialsPath, CREDS, 0); // legacy snapshot
        const migrated = {
          ...CREDS,
          token: "migrated",
          refreshToken: "rt-mig",
        };
        chmodSync(workDir, 0o500);
        const failed = await store.guardedSignIn({
          credentials: migrated,
          expectedFile: CREDS,
          signal: null,
        });
        expect(failed.outcome).toBe("commit-failed");
        store.dispose();
        // Disk still holds the legacy pair, but read() surfaces the minted one.
        expect((await readCredentialsFile(credentialsPath))?.token).toBe(
          CREDS.token,
        );
        expect((await store.read())?.token).toBe("migrated");
      },
    );
  });

  describe("malformed sidecar", () => {
    it("fails closed for an automatic rotate but lets an interactive signIn rebuild", async () => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await seedSignedIn(store);
      writeFileSync(metaPath, "not json at all");
      await expect(
        store.rotate({
          expectedUserId: CREDS.user.id,
          expectedToken: CREDS.token,
          refreshTokenOverride: null,
          signal: null,
        }),
      ).rejects.toThrow();
      // Interactive signIn rebuilds the sidecar and proceeds.
      const back = await store.signIn(
        { ...CREDS, token: "rebuilt" },
        false,
        null,
      );
      expect(back.outcome).toBe("applied");
    });
  });
});
