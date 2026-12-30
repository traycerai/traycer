import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  acquireMigrationCoordinatorLock,
  type MigrationCoordinatorLock,
  MIGRATION_COORDINATOR_LOCK_FILENAME,
} from "@traycer/protocol/config/data-migration-admission";
import {
  sessionImpactDigest,
  storeManifestDigest,
  type MaintenanceOperation,
  type MigrationId,
  type MigrationPhase,
  type SessionImpact,
  type Sha256Digest,
} from "@traycer/protocol/config/data-migration-contracts";
import {
  diffSourceAgainstInventory,
  loadContentInventory,
  underRoot,
} from "../content-inventory";
import { verifyCopiedLinks } from "../copy-engine";
import type { MigrationEngineDeps } from "../engine-deps";
import {
  diagnoseMigration,
  inspectMigrationReadonly,
  pointerState,
  presentImpact,
  recoverAutomatic,
  resumeMigration,
  rollbackMigration,
  startMigration,
} from "../migration-engine";
import {
  stopWith,
  UnexpectedDataAbort,
  type EngineResult,
} from "../engine-types";
import { JournalSession } from "../journal-session";
import { readMoveReason } from "../move-reason";
import type { RootUserCensusResult } from "../root-user-census";
import { cleanupSource, discardRolledBackDestination } from "../source-cleanup";
import {
  posixServiceRelocationPort,
  removeAbandonedSupervisorLocks,
} from "../service-port";
import {
  killSupervisorLockHolder,
  spawnSupervisorLockHolder,
} from "../../../host/__tests__/supervisor-lock-test-worker";
import {
  assertDone,
  assertStopped,
  blockerCodes,
  contentTree,
  crashAtCheckpoint,
  CrashError,
  expectCrash,
  DEFAULT_STORES,
  definitionFor,
  expectCompleted,
  expectLandedOnSource,
  expectNextMoveCompletes,
  expectRolledBack,
  factTree,
  FakeMoveTask,
  freshContextImpact,
  harnessScope,
  hostStartAt,
  nativeFallbackImpact,
  PROVIDER_FILE,
  readActiveJournal,
  readLocation,
  recordingCheckpoint,
  removeRetainedFolders,
  RetryClock,
  snapshotIfPresent,
  STATE_DISABLED,
  STATE_ENABLED,
  type EngineHarness,
  type StoppedResult,
} from "./engine-fixtures";

const PARTICIPANT_PID = 424242;
const WRONG_DIGEST: Sha256Digest = `sha256:${"0".repeat(64)}`;
const PROVIDER_ROOT = "host/harness-accounts/claude/p1";

function start(
  harness: EngineHarness,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return startMigration(harness.makeDeps(overrides), {
    destination: harness.destinationRoot,
    acceptedSessionImpactDigest: null,
    reviewImpact: false,
  });
}

function resume(
  harness: EngineHarness,
  accepted: Sha256Digest | null,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return resumeMigration(harness.makeDeps(overrides), {
    acceptedSessionImpactDigest: accepted,
    reviewImpact: false,
  });
}

function startReviewed(
  harness: EngineHarness,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return startMigration(harness.makeDeps(overrides), {
    destination: harness.destinationRoot,
    acceptedSessionImpactDigest: null,
    reviewImpact: true,
  });
}

function resumeReviewed(
  harness: EngineHarness,
  accepted: Sha256Digest | null,
  overrides: Partial<MigrationEngineDeps>,
): Promise<EngineResult> {
  return resumeMigration(harness.makeDeps(overrides), {
    acceptedSessionImpactDigest: accepted,
    reviewImpact: true,
  });
}

const NATIVE_HOLD = (sessionId: string): SessionImpact => ({
  ...freshContextImpact(sessionId),
  route: { primary: "native-resume", onFailure: "hold" },
});

/** A move whose coordinator died as soon as `phase` was recorded. */
async function haltAt(harness: EngineHarness, phase: string): Promise<void> {
  const crash = crashAtCheckpoint({
    target: `after-journal:${phase}`,
    occurrence: 1,
    normalize: harness.normalizeCheckpoint,
  });
  await expectCrash(
    harness,
    start(harness, { checkpoint: crash.checkpoint }),
    crash,
  );
  expect(readActiveJournal(harness.bootstrapDir).phase).toBe(phase);
}

/** Under a recovering coordinator's lock, records `digest` as seen and not accepted. */
async function recordUnacceptedImpact(
  harness: EngineHarness,
  digest: Sha256Digest,
): Promise<void> {
  const held = await acquireMigrationCoordinatorLock({
    bootstrapDir: harness.bootstrapDir,
    probe: harness.probe,
  });
  if (!held.acquired)
    throw new Error("the test could not take the coordinator lock");
  const deps = harness.makeDeps({});
  await JournalSession.resume({
    bootstrapDir: harness.bootstrapDir,
    lock: held.lock,
    probe: deps.probe,
    checkpoint: deps.checkpoint,
    now: deps.now,
    journal: readActiveJournal(harness.bootstrapDir),
  }).advance({
    sessionImpactDigest: digest,
    acceptedSessionImpactDigest: null,
  });
  await held.lock.release();
}

function digestOf(
  impact: SessionImpact[] | null,
  harness: EngineHarness,
): Sha256Digest {
  return sessionImpactDigest({
    version: 1,
    sourceRoot: harness.sourceRoot,
    destinationRoot: harness.destinationRoot,
    sessions: impact ?? [],
  });
}

describe.skipIf(process.platform === "win32")(
  "migration engine",
  { timeout: 120_000 },
  () => {
    const scope = harnessScope();

    describe("the happy path", () => {
      it("moves the data folder: journal complete, pointer switched, every byte equal, source untouched", async () => {
        const h = await scope.create();
        const recording = recordingCheckpoint(h.normalizeCheckpoint);
        const journal = assertDone(
          await start(h, { checkpoint: recording.checkpoint }),
        );

        await expectCompleted(h, journal, h.initial);
        expect(journal.previousLocation).toBeNull();
        expect(journal.nextGeneration).toBe(1);
        expect(journal.rollbackFromPhase).toBeNull();
        expect(journal.coordinatorBuild.build).toBe("test-cli");
        expect(journal.maintenanceBuild).toEqual({
          component: "maintenance",
          build: "test-host",
          dataMigrationProtocol: 1,
        });
        expect(journal.inventoryDigest).toBe(
          storeManifestDigest(DEFAULT_STORES),
        );
        expect(journal.sourceIdentityDigest).toMatch(/^sha256:[0-9a-f]{64}$/u);
        expect(journal.sessionImpactDigest).toBe(digestOf([], h));
        expect(journal.acceptedSessionImpactDigest).toBeNull();
        expect(journal.destination.volumeId).not.toBeNull();
        expect(journal.destination.directoryId).not.toBeNull();
        expect((await lstat(h.destinationRoot)).mode & 0o077).toBe(0);
        expect(journal.copyManifest).toMatchObject({
          byteCount: h.tree.byteCount,
          verifiedCount: h.tree.fileCount,
        });
        expect(readActiveJournal(h.bootstrapDir)).toEqual(journal);

        const inventory = await loadContentInventory({
          destinationRoot: h.destinationRoot,
          migrationId: journal.id,
          digest: journal.copyManifest?.digest ?? WRONG_DIGEST,
        });
        expect(inventory.header.providerRoots).toEqual([PROVIDER_ROOT]);
        expect(inventory.header.fileCount).toBe(h.tree.fileCount);
      });

      it("removes dead supervisor locks from every host home before freezing the inventory", async () => {
        const h = await scope.create();
        const paths = [
          "host/supervisor.lock",
          "host/staging/supervisor.lock",
          "host/dev-runs/slot-a/supervisor.lock",
        ];
        const worker = await spawnSupervisorLockHolder(
          paths.map((path) => join(h.sourceRoot, path)),
        );
        await killSupervisorLockHolder(worker);
        for (const path of paths) {
          expect(existsSync(join(h.sourceRoot, path))).toBe(true);
        }

        let locksAbsentAtCopying = false;
        const journal = assertDone(
          await start(h, {
            checkpoint: async (point) => {
              if (point !== "after-journal:copying") return;
              locksAbsentAtCopying = true;
              for (const path of paths) {
                expect(existsSync(join(h.sourceRoot, path))).toBe(false);
              }
            },
          }),
        );

        expect(journal.phase).toBe("complete");
        expect(locksAbsentAtCopying).toBe(true);
        for (const path of paths) {
          expect(existsSync(join(h.sourceRoot, path))).toBe(false);
          expect(existsSync(join(h.destinationRoot, path))).toBe(false);
        }
        const inventory = await loadContentInventory({
          destinationRoot: h.destinationRoot,
          migrationId: journal.id,
          digest: journal.copyManifest?.digest ?? WRONG_DIGEST,
        });
        const inventoryPaths = inventory.entries.map((entry) => entry.path);
        for (const path of paths) expect(inventoryPaths).not.toContain(path);
      });

      it("leaves a live supervisor lock in its source host home", async () => {
        const h = await scope.create();
        const lockPath = join(h.sourceRoot, "host/staging/supervisor.lock");
        const worker = await spawnSupervisorLockHolder([lockPath]);
        try {
          await removeAbandonedSupervisorLocks(h.sourceRoot);
          expect(existsSync(lockPath)).toBe(true);
        } finally {
          await killSupervisorLockHolder(worker);
        }
      });

      it("moves an ordinary directory named supervisor.lock when no host is running", async () => {
        const h = await scope.create();
        const relative = "host/supervisor.lock";
        await mkdir(underRoot(h.sourceRoot, relative));

        const journal = assertDone(await start(h, {}));
        expect(journal.phase).toBe("complete");
        expect(await readdir(underRoot(h.destinationRoot, relative))).toEqual(
          [],
        );
      });

      it("walks the phases in order and drives the ledger's quiesce, prepare and activate actions in that order", async () => {
        const h = await scope.create();
        const recording = recordingCheckpoint(h.normalizeCheckpoint);
        const journal = assertDone(
          await start(h, { checkpoint: recording.checkpoint }),
        );

        const phases: string[] = [];
        for (const point of recording.sequence) {
          const match = /^after-journal:(.+)$/u.exec(point);
          const phase = match?.[1];
          if (phase !== undefined && !phases.includes(phase))
            phases.push(phase);
        }
        expect(phases).toEqual([
          "planned",
          "quiescing",
          "copying",
          "repairing",
          "preparing-external",
          "ready",
          "switching",
          "switched",
          "activated",
          "complete",
        ]);
        expect(
          recording.sequence.filter((point) =>
            point.startsWith("before-action:"),
          ),
        ).toEqual([
          "before-action:quiesce:state",
          "before-action:prepare:definition",
          "before-action:activate:state",
        ]);
        expect(
          journal.actions.map((action) => h.services.labels.get(action.id)),
        ).toEqual(["quiesce:state", "prepare:definition", "activate:state"]);
        expect(
          recording.sequence.indexOf("before-pointer-switch"),
        ).toBeGreaterThan(
          recording.sequence.indexOf("after-journal:switching"),
        );
        expect(recording.sequence.indexOf("after-pointer-switch")).toBeLessThan(
          recording.sequence.indexOf("after-journal:switched"),
        );
        // Activation is durable before the activate-stage registration is touched.
        expect(
          recording.sequence.indexOf("after-journal:activated"),
        ).toBeLessThan(
          recording.sequence.indexOf("before-action:activate:state"),
        );
      });

      it("asks the host's maintenance role for each step, in the phase that permits it, as this coordinator", async () => {
        const h = await scope.create();
        assertDone(await start(h, {}));
        expect(
          h.maintenance.calls.map((call) => `${call.operation}@${call.phase}`),
        ).toEqual([
          "inventory@planned",
          "verify-quiesced-source@quiescing",
          "repair-copy@repairing",
          "verify-copy@repairing",
          "verify-copy@preparing-external",
          "verify-copy@switched",
        ]);
        expect(
          new Set(h.maintenance.calls.map((call) => call.coordinatorPid)),
        ).toEqual(new Set([process.pid]));
        const revisions = h.maintenance.calls.map((call) => call.revision);
        expect(revisions).toEqual(
          [...revisions].sort((left, right) => left - right),
        );
        // The pinned inventory digest rides on every step after the quiesced verification.
        const pinned = storeManifestDigest(DEFAULT_STORES);
        expect(
          h.maintenance.calls
            .filter(
              (call) =>
                call.operation === "repair-copy" ||
                call.operation === "verify-copy",
            )
            .every((call) => call.inventoryDigest === pinned),
        ).toBe(true);
        expect(h.census.calls).toHaveLength(1);
        expect(h.census.calls[0]?.root).toBe(h.sourceRoot);
        expect(Object.keys(h.census.calls[0] ?? {})).toEqual(["root"]);
        expect(h.services.stopCalls).toBe(1);
      });

      it("reports phase, copy and maintenance progress", async () => {
        const h = await scope.create();
        assertDone(await start(h, {}));
        const kinds = new Set(h.progressEvents.map((event) => event.kind));
        expect(kinds).toEqual(new Set(["phase", "copy", "maintenance"]));
        const lastCopy = h.progressEvents
          .filter((event) => event.kind === "copy")
          .pop();
        expect(lastCopy).toMatchObject({
          files: h.tree.fileCount,
          totalFiles: h.tree.fileCount,
          bytes: h.tree.byteCount,
        });
      });

      it("a migration after a rolled-back one advances the generation past it", async () => {
        const h = await scope.create();
        const crash = crashAtCheckpoint({
          target: "after-journal:ready",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(h, start(h, { checkpoint: crash.checkpoint }), crash);
        const rolledBack = assertDone(await rollbackMigration(h.makeDeps({})));
        expect(rolledBack.phase).toBe("rolled-back");
        expect(rolledBack.nextGeneration).toBe(1);
        const second = assertDone(
          await startMigration(h.makeDeps({}), {
            destination: join(h.destinationParent, "second"),
            acceptedSessionImpactDigest: null,
            reviewImpact: false,
          }),
        );
        expect(second.phase).toBe("complete");
        expect(second.nextGeneration).toBe(2);
      });

      it("records the SHA-256 of the coordinator's executable in the journal, before any effect", async () => {
        const h = await scope.create();
        const journal = assertDone(await start(h, {}));
        expect(journal.coordinatorExecutableSha256).toBe(
          h.coordinatorExecutableSha256,
        );
      });

      it("records null when the coordinator is not a packaged executable", async () => {
        const h = await scope.create();
        const journal = assertDone(
          await start(h, {
            coordinatorExecutable: () => Promise.resolve(null),
          }),
        );
        expect(journal.coordinatorExecutableSha256).toBeNull();
      });

      it("stops blocked (coordinator-executable-unreadable), writing nothing, when the executable cannot be read", async () => {
        const h = await scope.create();
        const result = assertStopped(
          await start(h, {
            coordinatorExecutable: () => Promise.resolve({ sha256: null }),
          }),
        );
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual([
          "coordinator-executable-unreadable",
        ]);
        expect(result.journal).toBeNull();
        expect(existsSync(h.destinationRoot)).toBe(false);
        expect(h.services.stopCalls).toBe(0);
      });
    });

    describe("session impact acceptance", () => {
      it("stops acceptance-required with the report, copies nothing, then completes once the exact digest is presented", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [freshContextImpact("s1")];

        const first = assertStopped(await start(h, {}));
        expect(first.reason).toBe("acceptance-required");
        expect(blockerCodes(first)).toEqual(["session-impact-acceptance"]);
        expect(first.journal?.phase).toBe("planned");
        const report = first.impact;
        if (report === null)
          throw new Error("the stop carries the impact report");
        expect(report.sessions.map((session) => session.sessionId)).toEqual([
          "s1",
        ]);
        const digest = presentImpact(report).digest;
        expect(digest).toBe(digestOf([freshContextImpact("s1")], h));
        expect(first.blockers[0]?.object).toBe(digest);
        expect(first.journal?.sessionImpactDigest).toBe(digest);
        expect(first.journal?.acceptedSessionImpactDigest).toBeNull();
        // Nothing happened beyond the planned journal and the empty destination.
        expect(await readdir(h.destinationRoot)).toEqual([]);
        expect(await h.readTaskState()).toBe(STATE_ENABLED);
        expect(await factTree(h.sourceRoot)).toEqual(h.initial.facts);
        expect(h.gate().kind).toBe("open");

        const wrong = assertStopped(await resume(h, WRONG_DIGEST, {}));
        expect(wrong.reason).toBe("acceptance-required");
        expect(await readdir(h.destinationRoot)).toEqual([]);

        const journal = assertDone(await resume(h, digest, {}));
        expect(journal.acceptedSessionImpactDigest).toBe(digest);
        expect(journal.sessionImpactDigest).toBe(digest);
        await expectCompleted(h, journal, h.initial);
      });

      it("a native-resume route that falls back to fresh context also needs acceptance", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [nativeFallbackImpact("s9")];
        expect(assertStopped(await start(h, {})).reason).toBe(
          "acceptance-required",
        );
      });

      it("a fully native route that holds on failure needs none", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [
          {
            ...freshContextImpact("s2"),
            route: { primary: "native-resume", onFailure: "hold" },
          },
        ];
        const journal = assertDone(await start(h, {}));
        expect(journal.acceptedSessionImpactDigest).toBeNull();
        await expectCompleted(h, journal, h.initial);
      });

      it("rolls back without asking again when the impact changes after quiescence", async () => {
        const h = await scope.create();
        const planned = [freshContextImpact("s1")];
        const quiesced = [freshContextImpact("s1"), nativeFallbackImpact("s2")];
        h.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? planned : quiesced;
        const digestA = digestOf(planned, h);
        const digestB = digestOf(quiesced, h);
        const moveTask = new FakeMoveTask(h.services);

        expect(assertStopped(await start(h, { moveTask })).reason).toBe(
          "acceptance-required",
        );
        expect(h.services.starts).toEqual([]);
        expect(moveTask.armed.size).toBe(0);

        const result = assertStopped(await resume(h, digestA, { moveTask }));
        expect(result.reason).toBe("session-impact-changed");
        expect(result.blockers).toEqual([
          expect.objectContaining({
            code: "session-impact-changed",
            object: digestB,
          }),
        ]);
        await expectLandedOnSource(h, result, "quiescing", {
          code: "session-impact-changed",
          digest: digestB,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);
        expect(moveTask.removals).toEqual([
          { id: result.journal?.id, startsBefore: 1 },
        ]);
        expect(moveTask.armed.size).toBe(0);
      });
    });

    describe("interactive impact review", () => {
      it("reviewImpact true stops a no-acceptance impact at planned (session-impact-review) until the exact digest is presented", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];

        const first = assertStopped(await startReviewed(h, {}));
        expect(first.reason).toBe("acceptance-required");
        expect(blockerCodes(first)).toEqual(["session-impact-review"]);
        expect(first.journal?.phase).toBe("planned");
        const report = first.impact;
        if (report === null)
          throw new Error("the stop carries the impact report");
        const digest = presentImpact(report).digest;
        expect(first.blockers[0]?.object).toBe(digest);
        expect(await readdir(h.destinationRoot)).toEqual([]);

        const wrong = assertStopped(await resumeReviewed(h, WRONG_DIGEST, {}));
        expect(wrong.reason).toBe("acceptance-required");
        expect(blockerCodes(wrong)).toEqual(["session-impact-review"]);
        expect(wrong.journal?.phase).toBe("planned");
        expect(await readdir(h.destinationRoot)).toEqual([]);

        const journal = assertDone(await resumeReviewed(h, digest, {}));
        expect(journal.acceptedSessionImpactDigest).toBe(digest);
        await expectCompleted(h, journal, h.initial);
      });

      it("reviewImpact false completes the same fixture with no stop", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        const journal = assertDone(await start(h, {}));
        expect(journal.acceptedSessionImpactDigest).toBeNull();
        await expectCompleted(h, journal, h.initial);
      });

      it("an impact that requires acceptance still stops session-impact-acceptance with reviewImpact false", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [freshContextImpact("s1")];
        const first = assertStopped(await start(h, {}));
        expect(first.reason).toBe("acceptance-required");
        expect(blockerCodes(first)).toEqual(["session-impact-acceptance"]);
        expect(first.journal?.phase).toBe("planned");
      });

      it("a review accepted at planned rolls back when the impact changes at quiescing, copying nothing", async () => {
        const h = await scope.create();
        const planned = [NATIVE_HOLD("s2")];
        const quiesced = [NATIVE_HOLD("s2"), NATIVE_HOLD("s3")];
        h.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? planned : quiesced;
        const digestA = digestOf(planned, h);
        const digestB = digestOf(quiesced, h);

        assertStopped(await startReviewed(h, {}));
        const changed = assertStopped(await resumeReviewed(h, digestA, {}));
        expect(changed.reason).toBe("session-impact-changed");
        expect(blockerCodes(changed)).toEqual(["session-impact-changed"]);
        await expectLandedOnSource(h, changed, "quiescing", {
          code: "session-impact-changed",
          digest: digestB,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("rolls back a changed impact that needs no acceptance and nobody asked to review", async () => {
        const h = await scope.create();
        const planned = [NATIVE_HOLD("s2")];
        const quiesced = [NATIVE_HOLD("s2"), NATIVE_HOLD("s3")];
        h.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? planned : quiesced;
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("session-impact-changed");
        await expectLandedOnSource(h, result, "quiescing", {
          code: "session-impact-changed",
          digest: digestOf(quiesced, h),
        });
      });

      it("a review request is durable: a non-interactive resume cannot bypass it, and the exact digest completes", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        const first = assertStopped(await startReviewed(h, {}));
        expect(blockerCodes(first)).toEqual(["session-impact-review"]);
        expect(first.journal?.impactReviewRequested).toBe(true);
        expect(readActiveJournal(h.bootstrapDir).impactReviewRequested).toBe(
          true,
        );
        if (first.impact === null)
          throw new Error("the stop carries the impact report");
        const digest = presentImpact(first.impact).digest;

        const bypass = assertStopped(await resume(h, null, {}));
        expect(bypass.reason).toBe("acceptance-required");
        expect(blockerCodes(bypass)).toEqual(["session-impact-review"]);
        expect(await readdir(h.destinationRoot)).toEqual([]);

        const journal = assertDone(await resume(h, digest, {}));
        expect(journal.acceptedSessionImpactDigest).toBe(digest);
        await expectCompleted(h, journal, h.initial);
      });

      it("a crash on the first planned journal of a reviewed start still stops for review on a non-interactive resume", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        // Occurrence 1 is the first durable journal: the request must already be in it.
        const crash = crashAtCheckpoint({
          target: "after-journal:planned",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          startReviewed(h, { checkpoint: crash.checkpoint }),
          crash,
        );
        expect(readActiveJournal(h.bootstrapDir).impactReviewRequested).toBe(
          true,
        );

        const stopped = assertStopped(await resume(h, null, {}));
        expect(stopped.reason).toBe("acceptance-required");
        expect(blockerCodes(stopped)).toEqual(["session-impact-review"]);
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("rolls back a recovered quiescing journal holding an unaccepted review, even when handed its digest", async () => {
        const h = await scope.create();
        const planned = [NATIVE_HOLD("s2")];
        const quiesced = [NATIVE_HOLD("s2"), NATIVE_HOLD("s3")];
        h.maintenance.impacts = () => planned;
        const digestB = digestOf(quiesced, h);
        assertStopped(await startReviewed(h, {}));
        const crash = crashAtCheckpoint({
          target: "after-journal:quiescing",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          resumeReviewed(h, digestOf(planned, h), {
            checkpoint: crash.checkpoint,
          }),
          crash,
        );
        // A CLI that asked again after the stop records the new, unaccepted report.
        await recordUnacceptedImpact(h, digestB);
        h.maintenance.impacts = () => quiesced;

        const result = assertStopped(await resume(h, digestB, {}));
        expect(result.reason).toBe("session-impact-changed");
        await expectLandedOnSource(h, result, "quiescing", {
          code: "session-impact-changed",
          digest: digestB,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("the non-interactive path never sets impactReviewRequested, in any journal revision", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        const seen: boolean[] = [];
        const journal = assertDone(
          await start(h, {
            checkpoint: (point) => {
              if (point.startsWith("after-journal:"))
                seen.push(
                  readActiveJournal(h.bootstrapDir).impactReviewRequested,
                );
              return Promise.resolve();
            },
          }),
        );
        expect(seen.length).toBeGreaterThan(5);
        expect(seen.every((value) => !value)).toBe(true);
        expect(journal.impactReviewRequested).toBe(false);
        await expectCompleted(h, journal, h.initial);
      });

      it("rolling back a reviewed plan removes the empty destination folder (control)", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        const first = assertStopped(await startReviewed(h, {}));
        expect(blockerCodes(first)).toEqual(["session-impact-review"]);
        expect(await readdir(h.destinationRoot)).toEqual([]);

        const result = await rollbackMigration(h.makeDeps({}));

        expect(result.kind).toBe("done");
        expect(readActiveJournal(h.bootstrapDir).phase).toBe("rolled-back");
        expect(existsSync(h.destinationRoot)).toBe(false);
      });

      it.skipIf(
        process.platform === "win32" ||
          (typeof process.getuid === "function" && process.getuid() === 0),
      )(
        "rolling back a plan keeps the destination and still resolves done when the folder cannot be inspected (EACCES)",
        async () => {
          const h = await scope.create();
          h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
          const first = assertStopped(await startReviewed(h, {}));
          expect(blockerCodes(first)).toEqual(["session-impact-review"]);
          expect(first.journal?.phase).toBe("planned");
          expect(await readdir(h.destinationRoot)).toEqual([]);

          const parent = dirname(h.destinationRoot);
          const originalMode = (await stat(parent)).mode & 0o7777;
          let result: EngineResult;
          try {
            await chmod(parent, 0o000);
            result = await rollbackMigration(h.makeDeps({}));
          } finally {
            await chmod(parent, originalMode);
          }

          expect(result.kind).toBe("done");
          expect(result.kind === "done" ? result.journal.phase : null).toBe(
            "rolled-back",
          );
          expect(readActiveJournal(h.bootstrapDir).phase).toBe("rolled-back");
          // The folder was not provably removable, so it is kept.
          expect(existsSync(h.destinationRoot)).toBe(true);
          expect(await readdir(h.destinationRoot)).toEqual([]);
        },
      );

      it("pointerState is previous for a fresh planned journal and migration after completion", async () => {
        const h = await scope.create();
        h.maintenance.impacts = () => [NATIVE_HOLD("s2")];
        const planned = assertStopped(await startReviewed(h, {}));
        if (planned.journal === null)
          throw new Error("the stop carries the planned journal");
        expect(planned.journal.phase).toBe("planned");
        expect(pointerState(h.bootstrapDir, planned.journal)).toBe("previous");

        if (planned.impact === null)
          throw new Error("the stop carries the impact report");
        const digest = presentImpact(planned.impact).digest;
        const journal = assertDone(await resumeReviewed(h, digest, {}));
        expect(pointerState(h.bootstrapDir, journal)).toBe("migration");
      });
    });

    describe("readonly advisory (inspectMigrationReadonly)", () => {
      it("dry-runs and moves plain files at optional discovery directories", async () => {
        const h = await scope.create();
        const paths = ["host/dev-runs", "cli/bin"];
        for (const relative of paths) {
          const path = underRoot(h.sourceRoot, relative);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, relative);
        }
        const services = posixServiceRelocationPort({
          controller: null,
          manifestPathFor: (label) => join(h.externalDir, label.id),
        });
        const advisory = await inspectMigrationReadonly(
          h.makeDeps({ services }),
          {
            destination: h.destinationRoot,
          },
        );
        expect(advisory.blockers).toEqual([]);
        expect(existsSync(h.destinationRoot)).toBe(false);

        const journal = assertDone(await start(h, { services }));
        expect(journal.phase).toBe("complete");
        for (const relative of paths)
          expect(
            await readFile(underRoot(h.destinationRoot, relative), "utf8"),
          ).toBe(relative);
      });

      it("refuses a missing data folder with source-absent and points at data init, writing nothing", async () => {
        const h = await scope.create();
        await rm(h.sourceRoot, { recursive: true, force: true });

        const advisory = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: h.destinationRoot,
        });

        expect(advisory.blockers.map((blocker) => blocker.code)).toEqual([
          "source-absent",
        ]);
        expect(advisory.blockers[0]?.message).toContain(
          "traycer data init --to",
        );
        expect(advisory.sourceBytes).toBe(0);
        expect(existsSync(h.destinationRoot)).toBe(false);
        expect(existsSync(h.bootstrapDir)).toBe(false);

        const stopped = assertStopped(await start(h, {}));
        expect(blockerCodes(stopped)).toContain("source-absent");
        expect(existsSync(h.destinationRoot)).toBe(false);
      });

      it("reports sizes and no blockers for a clean source, and writes NOTHING anywhere", async () => {
        const h = await scope.create();
        const homeBefore = await snapshotIfPresent(h.home);
        const bootstrapBefore = await snapshotIfPresent(h.bootstrapDir);
        const parentBefore = await snapshotIfPresent(h.destinationParent);
        const externalBefore = await snapshotIfPresent(h.externalDir);

        const advisory = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: h.destinationRoot,
        });

        expect(advisory.sourceRoot).toBe(h.sourceRoot);
        expect(advisory.destinationRoot).toBe(h.destinationRoot);
        expect(advisory.sourceBytes).toBe(h.tree.byteCount);
        expect(advisory.requiredBytes).toBeGreaterThan(advisory.sourceBytes);
        expect(advisory.destinationFreeBytes).toBe(1_000_000_000_000);
        expect(advisory.storeInspection).toBe("runs-at-start");
        expect(advisory.blockers).toEqual([]);

        expect(await snapshotIfPresent(h.home)).toEqual(homeBefore);
        expect(await snapshotIfPresent(h.bootstrapDir)).toEqual(
          bootstrapBefore,
        );
        expect(await snapshotIfPresent(h.destinationParent)).toEqual(
          parentBefore,
        );
        expect(await snapshotIfPresent(h.externalDir)).toEqual(externalBefore);
        // No lock file, no journal, no selector, no destination folder, no bootstrap folder.
        expect(existsSync(h.bootstrapDir)).toBe(false);
        expect(existsSync(h.destinationRoot)).toBe(false);
        expect(await readdir(h.destinationParent)).toEqual([]);
        expect(await factTree(h.sourceRoot)).toEqual(h.initial.facts);
        expect(await h.readTaskState()).toBe(STATE_ENABLED);
        // It starts no host, stops no service and asks no census or maintenance question.
        expect(h.maintenance.calls).toEqual([]);
        expect(h.services.stopCalls).toBe(0);
        expect(h.census.calls).toHaveLength(0);
      });

      it("lists every reason it would refuse: free space, service blockers and unsupported entries", async () => {
        const h = await scope.create();
        execFileSync("mkfifo", [join(h.sourceRoot, "pipe")]);
        h.services.quiesceBlockers = [
          {
            code: "service-registration-unsupported",
            object: "/launch/agent.plist",
            message: "unsupported",
          },
        ];
        const advisory = await inspectMigrationReadonly(
          h.makeDeps({ freeBytes: () => Promise.resolve(1024) }),
          { destination: h.destinationRoot },
        );
        expect(advisory.blockers.map((blocker) => blocker.code).sort()).toEqual(
          [
            "destination-capacity",
            "service-registration-unsupported",
            "unsupported-entry",
          ],
        );
        expect(existsSync(h.destinationRoot)).toBe(false);
        expect(h.maintenance.calls).toEqual([]);
      });

      it("refuses an invalid or overlapping destination without writing anything", async () => {
        const h = await scope.create();
        const relative = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: "relative/path",
        });
        expect(relative.blockers.map((blocker) => blocker.code)).toEqual([
          "destination-invalid",
        ]);
        expect(relative.destinationRoot).toBeNull();
        const inside = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: join(h.sourceRoot, "inside"),
        });
        expect(inside.blockers.map((blocker) => blocker.code)).toEqual([
          "destination-overlaps",
        ]);
        expect(existsSync(h.bootstrapDir)).toBe(false);
        expect(existsSync(join(h.sourceRoot, "inside"))).toBe(false);
      });

      it("refuses while another migration is in progress (migration-active)", async () => {
        const h = await scope.create();
        await haltAt(h, "quiescing");
        const before = await snapshotIfPresent(h.bootstrapDir);
        const advisory = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: join(h.destinationParent, "other"),
        });
        expect(advisory.blockers.map((blocker) => blocker.code)).toEqual([
          "migration-active",
        ]);
        expect(await snapshotIfPresent(h.bootstrapDir)).toEqual(before);
      });

      it("reports installed-participant blockers (participant-*)", async () => {
        const h = await scope.create();
        await mkdir(join(h.sourceRoot, "host", "install"), { recursive: true });
        await writeFile(
          join(h.sourceRoot, "host", "install", "install.json"),
          "{ not json",
        );
        await mkdir(join(h.sourceRoot, "cli", "bin"), { recursive: true });
        await writeFile(
          join(h.sourceRoot, "cli", "bin", "traycer"),
          "an older cli",
        );
        const advisory = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: h.destinationRoot,
        });
        expect(advisory.blockers.map((blocker) => blocker.code)).toEqual([
          "participant-unreadable",
          "participant-unsupported",
        ]);
      });

      it("passes a CLI slot byte-identical to the coordinator executable", async () => {
        const h = await scope.create();
        await mkdir(join(h.sourceRoot, "cli", "bin"), { recursive: true });
        await writeFile(
          join(h.sourceRoot, "cli", "bin", "traycer"),
          await readFile(h.coordinatorExecutable),
        );
        const advisory = await inspectMigrationReadonly(h.makeDeps({}), {
          destination: h.destinationRoot,
        });
        expect(advisory.blockers).toEqual([]);
      });
    });

    describe("installed participants gate the plan before any effect", () => {
      it("refuses at planned (blocked), with no actions, no quiesce applied, no host stopped and no maintenance call", async () => {
        const h = await scope.create();
        await mkdir(join(h.sourceRoot, "host", "install"), { recursive: true });
        await writeFile(
          join(h.sourceRoot, "host", "install", "install.json"),
          "{ not json",
        );
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["participant-unreadable"]);
        expect(result.journal?.phase).toBe("planned");
        expect(result.journal?.actions).toEqual([]);
        expect(await h.readTaskState()).toBe(STATE_ENABLED);
        expect(h.services.stopCalls).toBe(0);
        expect(h.maintenance.calls).toEqual([]);
        expect(h.gate()).toEqual({ kind: "open", generation: null });
      });

      it("a coordinator that is not a packaged executable cannot vouch for an installed CLI", async () => {
        const h = await scope.create();
        await mkdir(join(h.sourceRoot, "cli", "bin"), { recursive: true });
        await writeFile(
          join(h.sourceRoot, "cli", "bin", "traycer"),
          await readFile(h.coordinatorExecutable),
        );
        const result = assertStopped(
          await start(h, {
            coordinatorExecutable: () => Promise.resolve(null),
          }),
        );
        expect(blockerCodes(result)).toEqual(["participant-unsupported"]);
        expect(result.journal?.phase).toBe("planned");
      });
    });

    describe("a running source writer at planned", () => {
      const running = [
        {
          code: "running-source" as const,
          storeKey: null,
          message: "a host is running",
        },
      ];

      it("is deferred to quiescence: the host is stopped there, the quiesced verification is clean and the migration completes", async () => {
        const h = await scope.create();
        h.maintenance.blockers = {
          inventory: running,
          "verify-quiesced-source": running,
        };
        h.services.onStopRunningHosts = () => {
          h.maintenance.blockers = {};
        };
        const journal = assertDone(await start(h, {}));
        expect(journal.phase).toBe("complete");
        expect(h.progressEvents).toContainEqual({
          kind: "deferred-to-quiescence",
          running: 1,
        });
        expect(h.services.stopCalls).toBe(1);
        expect(
          h.maintenance.calls
            .map((call) => `${call.operation}@${call.phase}`)
            .slice(0, 2),
        ).toEqual(["inventory@planned", "verify-quiesced-source@quiescing"]);
      });

      it("rolls back and restarts the old host when the quiesced verification still reports running-source", async () => {
        const h = await scope.create();
        h.maintenance.blockers = {
          inventory: running,
          "verify-quiesced-source": running,
        };
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["running-source"]);
        await expectLandedOnSource(h, result, "quiescing", {
          code: "running-source",
          digest: null,
        });
        expect(h.progressEvents).toContainEqual({
          kind: "deferred-to-quiescence",
          running: 1,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("busy-source at planned refuses at planned and does not defer", async () => {
        const h = await scope.create();
        h.maintenance.blockers = {
          inventory: [
            { code: "busy-source", storeKey: "host/db", message: "busy" },
          ],
        };
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["busy-source"]);
        expect(result.journal?.phase).toBe("planned");
        expect(h.services.stopCalls).toBe(0);
        expect(
          h.progressEvents.some(
            (event) => event.kind === "deferred-to-quiescence",
          ),
        ).toBe(false);
      });

      it("a hard blocker beside running-source refuses at planned, naming only the hard one", async () => {
        const h = await scope.create();
        h.maintenance.blockers = {
          inventory: [
            ...running,
            { code: "busy-source", storeKey: "host/db", message: "busy" },
          ],
        };
        const result = assertStopped(await start(h, {}));
        expect(blockerCodes(result)).toEqual(["busy-source"]);
        expect(result.journal?.phase).toBe("planned");
        expect(h.services.stopCalls).toBe(0);
      });
    });

    describe("caller preconditions", () => {
      it("start refuses (blocked, coordinator-admitted) when this process holds an admission, writing nothing", async () => {
        const h = await scope.create();
        await h.admitThisProcess();
        const before = await contentTree(h.bootstrapDir, () => false);
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["coordinator-admitted"]);
        expect(result.journal).toBeNull();
        expect(existsSync(h.destinationRoot)).toBe(false);
        expect(h.services.stopCalls).toBe(0);
        expect(h.maintenance.calls).toEqual([]);
        expect(
          (await readdir(h.bootstrapDir)).filter((name) =>
            /^(migration|location)/u.test(name),
          ),
        ).toEqual([]);
        expect(await contentTree(h.bootstrapDir, () => false)).toEqual(before);
      });

      it("resume, rollback and diagnose refuse the same way and change nothing", async () => {
        const h = await scope.create();
        await haltAt(h, "quiescing");
        const journalBefore = readActiveJournal(h.bootstrapDir);
        await h.admitThisProcess();
        // Each refused command takes over and releases the dead coordinator's lock.
        const isLock = (name: string): boolean =>
          name === MIGRATION_COORDINATOR_LOCK_FILENAME;
        const bootstrapBefore = await contentTree(h.bootstrapDir, isLock);
        const stateBefore = await h.readTaskState();

        const resumed = assertStopped(await resume(h, null, {}));
        expect(resumed.reason).toBe("blocked");
        expect(blockerCodes(resumed)).toEqual(["coordinator-admitted"]);
        const rolled = assertStopped(await rollbackMigration(h.makeDeps({})));
        expect(rolled.reason).toBe("blocked");
        expect(blockerCodes(rolled)).toEqual(["coordinator-admitted"]);
        const diagnosed = await diagnoseMigration(h.makeDeps({}));
        expect(diagnosed.kind).toBe("stopped");
        expect(
          diagnosed.kind === "stopped" ? blockerCodes(diagnosed) : [],
        ).toEqual(["coordinator-admitted"]);

        expect(readActiveJournal(h.bootstrapDir)).toEqual(journalBefore);
        expect(await contentTree(h.bootstrapDir, isLock)).toEqual(
          bootstrapBefore,
        );
        expect(await h.readTaskState()).toBe(stateBefore);
      });
    });

    describe("the coordinator in the process census", () => {
      it("is excluded by verified incarnation when its only use of the source is its image", async () => {
        const h = await scope.create();
        h.census.result = {
          kind: "users",
          users: [{ pid: process.pid, name: "traycer", evidence: "image" }],
        };
        const journal = assertDone(await start(h, {}));
        expect(journal.phase).toBe("complete");
        expect(h.census.calls).toHaveLength(1);
      });

      it("blocks (process-using-data-folder) when the coordinator holds a handle in the source", async () => {
        const h = await scope.create();
        h.census.result = {
          kind: "users",
          users: [{ pid: process.pid, name: "traycer", evidence: "handle" }],
        };
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["process-using-data-folder"]);
        expect(result.blockers[0]?.object).toBe(
          `traycer pid ${String(process.pid)} (handle)`,
        );
        expect(result.journal?.phase).toBe("rolled-back");
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("blocks when the coordinator's use is a working directory", async () => {
        const h = await scope.create();
        h.census.result = {
          kind: "users",
          users: [{ pid: process.pid, name: "traycer", evidence: "cwd" }],
        };
        const result = assertStopped(await start(h, {}));
        expect(blockerCodes(result)).toEqual(["process-using-data-folder"]);
      });

      it("keeps another process with image evidence as a user", async () => {
        const h = await scope.create();
        h.census.result = {
          kind: "users",
          users: [{ pid: 555, name: "old-traycer", evidence: "image" }],
        };
        const result = assertStopped(await start(h, {}));
        expect(blockerCodes(result)).toEqual(["process-using-data-folder"]);
      });
    });

    describe("participants that still run", () => {
      it("E0: a host that refuses the stop as busy is left to the old folder, and the busy reason is kept", async () => {
        const h = await scope.create();
        h.probe.alive.add(PARTICIPANT_PID);
        await h.writeAdmissionEntry({
          pid: PARTICIPANT_PID,
          dataMigrationProtocol: 1,
        });
        h.services.stopBlockers = [
          {
            code: "host-stop-refused",
            object: "ai.traycer.host",
            message: "busy",
          },
        ];

        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual([
          "host-stop-refused",
          "participant-running",
        ]);
        await expectLandedOnSource(h, result, "quiescing", {
          code: "host-stop-refused",
          digest: null,
        });
        expect(h.census.calls).toHaveLength(0);
        expect(h.services.stopCalls).toBe(1);
        expect(await readdir(h.destinationRoot)).toEqual([]);
      });

      it("E1: names a participant that does not quit, rolls back, and the next move reaps it once it exited", async () => {
        const h = await scope.create();
        h.probe.alive.add(PARTICIPANT_PID);
        await h.writeAdmissionEntry({
          pid: PARTICIPANT_PID,
          dataMigrationProtocol: 1,
        });

        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["participant-running"]);
        expect(result.blockers[0]?.object).toBe(
          `desktop pid ${String(PARTICIPANT_PID)}`,
        );
        await expectLandedOnSource(h, result, "quiescing", {
          code: "participant-running",
          digest: null,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);

        h.probe.alive.delete(PARTICIPANT_PID);
        await expectNextMoveCompletes(h);
        expect(
          (await readdir(h.bootstrapDir)).filter((name) =>
            name.startsWith("admission-"),
          ),
        ).toEqual([]);
      });

      it("refuses a second migration while one is unfinished, then lets that one be rolled back", async () => {
        const h = await scope.create();
        await haltAt(h, "quiescing");

        const second = assertStopped(await start(h, {}));
        expect(second.reason).toBe("blocked");
        expect(blockerCodes(second)).toEqual(["migration-active"]);

        const journal = assertDone(await rollbackMigration(h.makeDeps({})));
        await expectRolledBack(h, journal, h.initial);
        expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
      });

      it("reaps the entry of a process proven gone without waiting", async () => {
        const h = await scope.create();
        await h.writeAdmissionEntry({
          pid: PARTICIPANT_PID,
          dataMigrationProtocol: 1,
        });
        const journal = assertDone(await start(h, {}));
        await expectCompleted(h, journal, h.initial);
        expect(
          (await readdir(h.bootstrapDir)).filter((name) =>
            name.startsWith("admission-"),
          ),
        ).toEqual([]);
      });

      it("blocks a participant whose data-migration protocol this build cannot honour", async () => {
        const h = await scope.create();
        h.probe.alive.add(PARTICIPANT_PID);
        await h.writeAdmissionEntry({
          pid: PARTICIPANT_PID,
          dataMigrationProtocol: 2,
        });
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["participant-protocol-too-new"]);
      });

      it("blocks, without waiting, on a participant whose liveness cannot be proven", async () => {
        const h = await scope.create();
        h.probe.indeterminate.add(PARTICIPANT_PID);
        await h.writeAdmissionEntry({
          pid: PARTICIPANT_PID,
          dataMigrationProtocol: 1,
        });
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["participant-ambiguous"]);
      });

      it("blocks on an admission entry that cannot be read", async () => {
        const h = await scope.create();
        await mkdir(h.bootstrapDir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(
            h.bootstrapDir,
            "admission-00000000-0000-4000-8000-000000000009.json",
          ),
          "{ not json",
          { mode: 0o600 },
        );
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["participant-unreadable"]);
      });
    });

    describe("processes using the data folder", () => {
      it.each<{
        readonly name: string;
        readonly census: RootUserCensusResult;
        readonly code: string;
        readonly object: string;
      }>([
        {
          name: "a process whose working directory is inside",
          census: {
            kind: "users",
            users: [{ pid: 555, name: "zsh", evidence: "cwd" }],
          },
          code: "process-using-data-folder",
          object: "zsh pid 555 (cwd)",
        },
        {
          name: "a census that cannot rule processes out",
          census: {
            kind: "unprovable",
            reason: "lsof could not list open files",
          },
          code: "process-census-unprovable",
          object: "source",
        },
      ])(
        "E2: rolls back for $name, then the next move completes once it is clear",
        async ({ census, code, object }) => {
          const h = await scope.create();
          h.census.result = census;
          const result = assertStopped(await start(h, {}));
          expect(result.reason).toBe("blocked");
          expect(blockerCodes(result)).toEqual([code]);
          expect(result.blockers[0]?.object).toBe(
            object === "source" ? h.sourceRoot : object,
          );
          await expectLandedOnSource(h, result, "quiescing", {
            code,
            digest: null,
          });
          expect(await readdir(h.destinationRoot)).toEqual([]);

          h.census.result = { kind: "clear" };
          await expectNextMoveCompletes(h);
        },
      );
    });

    describe("host maintenance refusals", () => {
      it("stops blocked in planned for a busy store at the first inventory, leaving the host alone, then converges", async () => {
        const h = await scope.create();
        h.maintenance.blockers = {
          inventory: [
            { code: "busy-source", storeKey: "host/db", message: "refused" },
          ],
        };

        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["busy-source"]);
        expect(result.blockers[0]?.object).toBe("host/db");
        expect(result.journal?.phase).toBe("planned");
        expect(h.services.starts).toEqual([]);

        h.maintenance.blockers = {};
        const journal = assertDone(await resume(h, null, {}));
        await expectCompleted(h, journal, h.initial);
      });

      const rows: readonly {
        readonly name: string;
        readonly operation: MaintenanceOperation;
        readonly code: "busy-source" | "integrity-mismatch" | "unauthorized";
        readonly reason: "blocked" | "conflict" | "failed";
        readonly from: MigrationPhase;
      }[] = [
        {
          name: "E3: a busy store after quiescence",
          operation: "verify-quiesced-source",
          code: "busy-source",
          reason: "blocked",
          from: "quiescing",
        },
        {
          name: "E3: an integrity mismatch after quiescence",
          operation: "verify-quiesced-source",
          code: "integrity-mismatch",
          reason: "conflict",
          from: "quiescing",
        },
        {
          name: "E3: an unauthorized request",
          operation: "verify-quiesced-source",
          code: "unauthorized",
          reason: "failed",
          from: "quiescing",
        },
        {
          name: "E5: a refused repair",
          operation: "repair-copy",
          code: "busy-source",
          reason: "blocked",
          from: "repairing",
        },
        {
          name: "E5: a copy that fails verification",
          operation: "verify-copy",
          code: "integrity-mismatch",
          reason: "conflict",
          from: "repairing",
        },
      ];

      it.each(rows)(
        "$name rolls back from $from as $reason, then the next move converges once the host agrees",
        async ({ operation, code, reason, from }) => {
          const h = await scope.create();
          h.maintenance.blockers = {
            [operation]: [{ code, storeKey: "host/db", message: "refused" }],
          };

          const result = assertStopped(await start(h, {}));
          expect(result.reason).toBe(reason);
          expect(blockerCodes(result)).toEqual([code]);
          expect(result.blockers[0]?.object).toBe("host/db");
          await expectLandedOnSource(h, result, from, { code, digest: null });

          h.maintenance.blockers = {};
          await expectNextMoveCompletes(h);
        },
      );
    });

    describe("other preconditions", () => {
      it("rolls back on too little free space on the destination drive, then the next move completes", async () => {
        const h = await scope.create();
        const result = assertStopped(
          await start(h, { freeBytes: () => Promise.resolve(1024) }),
        );
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["destination-capacity"]);
        await expectLandedOnSource(h, result, "quiescing", {
          code: "destination-capacity",
          digest: null,
        });
        expect(await readdir(h.destinationRoot)).toEqual([]);

        await expectNextMoveCompletes(h);
      });

      it("copies links, verifies the copy again, and cleans up only the source tree", async () => {
        const h = await scope.create();
        const external = join(h.externalDir, "kept");
        await mkdir(external);
        await writeFile(join(external, "original"), "outside the move");
        const distinctRoot = h.sourceRoot + "-sibling";
        await mkdir(distinctRoot);
        const outsideThroughDotDot =
          h.sourceRoot + "/../" + basename(distinctRoot);
        const invalidUtf8 = Buffer.from([0x6e, 0xff]);
        const shortcut = join(h.externalDir, "shortcut");
        await symlink(dirname(h.sourceRoot), shortcut, "dir");
        const alternate = join(dirname(h.sourceRoot), ".TRAYCER", "notes");
        const throughShortcut = join(shortcut, basename(h.sourceRoot), "notes");
        const cases = [
          [
            "linked-dir",
            join(h.sourceRoot, "notes"),
            join(h.destinationRoot, "notes"),
          ],
          [
            "linked-file",
            "notes/readme with space.txt",
            "notes/readme with space.txt",
          ],
          [
            "through-link",
            join(h.sourceRoot, "linked-dir", "readme with space.txt"),
            join(h.destinationRoot, "linked-dir", "readme with space.txt"),
          ],
          ["external", external, external],
          ["different-case", alternate, alternate],
          ["through-shortcut", throughShortcut, throughShortcut],
          [
            "double-separator",
            h.sourceRoot + "//notes",
            h.sourceRoot + "//notes",
          ],
          [
            "trailing-separator",
            join(h.sourceRoot, "notes") + "/",
            join(h.destinationRoot, "notes") + "/",
          ],
          [
            "different-prefix",
            join(distinctRoot, "notes"),
            join(distinctRoot, "notes"),
          ],
          ["dot-dot", outsideThroughDotDot, outsideThroughDotDot],
          [
            "missing",
            join(h.sourceRoot, "missing-target"),
            join(h.destinationRoot, "missing-target"),
          ],
          ["relative-missing", invalidUtf8, invalidUtf8],
        ] satisfies readonly (readonly [
          string,
          string | Buffer,
          string | Buffer,
        ])[];
        for (const [path, target] of cases) {
          await symlink(target, join(h.sourceRoot, path));
        }

        const journal = assertDone(await start(h, {}));
        const inventory = await loadContentInventory({
          destinationRoot: h.destinationRoot,
          migrationId: journal.id,
          digest: journal.copyManifest?.digest ?? WRONG_DIGEST,
        });
        expect(journal.copyManifest?.entryCount).toBe(
          h.tree.fileCount + inventory.header.dirCount + cases.length,
        );
        for (const [path, , expected] of cases) {
          const dest = join(h.destinationRoot, path);
          expect((await lstat(dest)).isSymbolicLink()).toBe(true);
          expect(await readlink(dest, { encoding: "buffer" })).toEqual(
            Buffer.from(expected),
          );
        }
        await verifyCopiedLinks({
          sourceRoot: h.sourceRoot,
          destinationRoot: h.destinationRoot,
          inventory,
        });
        expect(
          await diffSourceAgainstInventory({
            sourceRoot: h.sourceRoot,
            inventory,
            limit: 20,
            signal: new AbortController().signal,
          }),
        ).toEqual([]);
        const clean = assertDone(
          await cleanupSource(h.makeDestinationDeps({}), {
            migrationId: journal.id,
          }),
        );
        expect(clean.cleanupProgress?.removedEntries).toBe(
          journal.copyManifest?.entryCount,
        );
        expect(existsSync(h.sourceRoot)).toBe(false);
        expect(await readFile(join(external, "original"), "utf8")).toBe(
          "outside the move",
        );
      });

      it.each([
        ["worktrees", "git-worktree-is-link"],
        ["Worktrees", "git-worktree-is-link"],
        ["host/dev-runs", "participant-alias"],
      ])(
        "refuses an alias at %s before using it for engine work",
        async (relative, code) => {
          const h = await scope.create();
          const external = join(h.externalDir, "alias-target");
          await mkdir(join(external, "group", "slot"), { recursive: true });
          await writeFile(
            join(external, "group", "slot", ".git"),
            "invalid git control file",
          );
          const path = underRoot(h.sourceRoot, relative);
          await rm(path, { recursive: true, force: true });
          await symlink(external, path, "dir");

          const result = assertStopped(await start(h, {}));
          expect(result.blockers).toMatchObject([{ code, object: path }]);
          expect(await readlink(path)).toBe(external);
          if (relative === "host/dev-runs") {
            expect(h.maintenance.calls).toEqual([]);
          } else {
            expect(result.journal?.phase).toBe("rolled-back");
            expect(result.journal?.rollbackFromPhase).toBe("quiescing");
            expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
            expect(await readdir(h.destinationRoot)).toEqual([]);
          }
        },
      );

      it("refuses a Git admin path below an alias before opening Git control data", async () => {
        const h = await scope.create();
        const admin = join(h.externalDir, "admin");
        await mkdir(admin);
        await writeFile(join(admin, "commondir"), "must not be read");
        const alias = join(h.sourceRoot, "admin-alias");
        await symlink(h.externalDir, alias, "dir");
        await writeFile(
          underRoot(h.sourceRoot, "worktrees/g/dirty-like/.git"),
          `gitdir: ${join(alias, "admin")}\n`,
        );

        const result = assertStopped(await start(h, {}));
        expect(result.blockers).toMatchObject([
          { code: "git-worktree-is-link", object: alias },
        ]);
      });

      it("leaves a replacement link in place when copy readback does not match", async () => {
        const h = await scope.create();
        const relative = "copy-link";
        await symlink("source-target", join(h.sourceRoot, relative));
        const destination = join(h.destinationRoot, relative);
        const result = assertStopped(
          await start(h, {
            checkpoint: async (point) => {
              if (point !== "after-copy-link") return;
              await rm(destination);
              await symlink("replacement-target", destination);
            },
          }),
        );
        expect(result.blockers).toMatchObject([
          { code: "destination-modified", object: relative },
        ]);
        expect(await readlink(destination)).toBe("replacement-target");
      });

      it("refuses a source link changed after the initial comparison during file copy", async () => {
        const h = await scope.create();
        const relative = "z-link";
        const path = join(h.sourceRoot, relative);
        await writeFile(join(h.sourceRoot, "a-copy-trigger"), "first file");
        await symlink("first-target", path);
        let replaced = false;
        const result = assertStopped(
          await start(h, {
            checkpoint: async (point) => {
              if (point !== "after-copy-file" || replaced) return;
              replaced = true;
              await rm(path);
              await symlink("second-target", path);
            },
          }),
        );
        expect(result.blockers).toMatchObject([
          { code: "source-modified", object: relative },
        ]);
        expect(result.journal?.rollbackFromPhase).toBe("copying");
        expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
        expect(await readlink(path)).toBe("second-target");
        expect(await readdir(h.destinationRoot)).not.toContain(relative);
      });

      it("stops when a frozen source file is replaced with a link before copying", async () => {
        const h = await scope.create();
        const path = "notes/readme with space.txt";
        const file = join(h.sourceRoot, path);
        const result = assertStopped(
          await start(h, {
            checkpoint: async (point) => {
              if (point !== "after-journal:copying") return;
              await rm(file);
              await symlink(join(h.sourceRoot, "host", "host-id"), file);
            },
          }),
        );
        expect(result.reason).toBe("conflict");
        expect(result.blockers).toMatchObject([
          { code: "source-type-changed", object: path },
        ]);
        expect(existsSync(join(h.destinationRoot, path))).toBe(false);
      });

      it("blocks when a managed provider-accounts record cannot be read", async () => {
        const h = await scope.create();
        await mkdir(underRoot(h.sourceRoot, "host/config"), {
          recursive: true,
        });
        await writeFile(
          underRoot(h.sourceRoot, "host/config/provider-accounts.json"),
          "not json",
        );
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["provider-accounts-unreadable"]);
      });

      it("refuses a populated destination before any journal exists", async () => {
        const h = await scope.create();
        await mkdir(h.destinationRoot, { mode: 0o700 });
        await writeFile(
          join(h.destinationRoot, "existing.txt"),
          "someone's file",
        );
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["destination-populated"]);
        expect(result.journal).toBeNull();
        expect(await readdir(h.destinationRoot)).toEqual(["existing.txt"]);
        expect(h.gate()).toEqual({ kind: "open", generation: null });
      });

      it("accepts an existing EMPTY private destination", async () => {
        const h = await scope.create();
        await mkdir(h.destinationRoot, { mode: 0o700 });
        await chmod(h.destinationRoot, 0o700);
        const journal = assertDone(await start(h, {}));
        await expectCompleted(h, journal, h.initial);
      });

      it.each([
        {
          name: "a relative path",
          destination: (h: EngineHarness) =>
            `${h.destinationParent.slice(1)}/rel`,
          code: "destination-invalid-path",
        },
        {
          name: "a folder inside the data folder",
          destination: (h: EngineHarness) => join(h.sourceRoot, "inside"),
          code: "destination-overlaps-protected-root",
        },
        {
          name: "a missing parent",
          destination: (h: EngineHarness) =>
            join(h.base, "no-such-parent", "data"),
          code: "destination-parent-missing",
        },
      ])("refuses $name", async ({ destination, code }) => {
        const h = await scope.create();
        const result = assertStopped(
          await startMigration(h.makeDeps({}), {
            destination: destination(h),
            acceptedSessionImpactDigest: null,
            reviewImpact: false,
          }),
        );
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual([code]);
        expect(result.journal).toBeNull();
      });

      it("stops blocked when the data location changed under the running command", async () => {
        const h = await scope.create();
        const result = assertStopped(
          await start(h, { processDataRoot: () => join(h.base, "elsewhere") }),
        );
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["location-changed"]);
      });

      it("stops blocked while another coordinator holds the lock, and proceeds after it is released", async () => {
        const h = await scope.create();
        const held = await acquireMigrationCoordinatorLock({
          bootstrapDir: h.bootstrapDir,
          probe: h.probe,
        });
        if (!held.acquired)
          throw new Error("the test could not take the coordinator lock");
        const result = assertStopped(await start(h, {}));
        expect(result.reason).toBe("blocked");
        expect(blockerCodes(result)).toEqual(["coordinator-held"]);
        expect(result.journal).toBeNull();
        await held.lock.release();

        const journal = assertDone(await start(h, {}));
        await expectCompleted(h, journal, h.initial);
      });
    });

    describe("cancellation and a source that changes", () => {
      it.each([
        {
          name: "cancellation",
          code: "cancelled",
          interrupt: (controller: AbortController): void => controller.abort(),
        },
        {
          name: "an I/O error",
          code: "move-failed",
          interrupt: (): void => {
            throw new Error("the disk stopped answering");
          },
        },
      ])(
        "E4: $name during the copy rolls back, keeps the reason and starts the old host",
        async ({ code, interrupt }) => {
          const h = await scope.create();
          const controller = new AbortController();
          let copied = 0;
          const result = assertStopped(
            await start(h, {
              signal: controller.signal,
              checkpoint: async (point) => {
                if (point !== "after-copy-file") return;
                copied += 1;
                if (copied === 2) interrupt(controller);
              },
            }),
          );
          expect(result.reason).toBe("failed");
          expect(blockerCodes(result)).toEqual([code]);
          await expectLandedOnSource(h, result, "copying", {
            code,
            digest: null,
          });
        },
      );

      it("stops failed/cancelled before anything is planned when the signal is already aborted", async () => {
        const h = await scope.create();
        const controller = new AbortController();
        controller.abort();
        const result = assertStopped(
          await start(h, { signal: controller.signal }),
        );
        expect(result.reason).toBe("failed");
        expect(blockerCodes(result)).toEqual(["cancelled"]);
        expect(result.journal?.phase).toBe("planned");
        expect(h.gate().kind).toBe("open");
      });

      it("rolls back as a conflict, overwriting nothing, when a source file changes after the freeze", async () => {
        const h = await scope.create();
        const halted = crashAtCheckpoint({
          target: "after-journal:copying",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(
          h,
          start(h, { checkpoint: halted.checkpoint }),
          halted,
        );
        await appendFile(
          underRoot(h.sourceRoot, PROVIDER_FILE),
          '{"turn":3}\n',
        );

        const result = assertStopped(await resume(h, null, {}));
        expect(result.reason).toBe("conflict");
        expect(blockerCodes(result)).toEqual(["source-modified"]);
        expect(result.blockers[0]?.object).toBe(PROVIDER_FILE);
        expect(result.journal?.rollbackFromPhase).toBe("copying");
        expect(h.services.starts).toEqual([hostStartAt(h.sourceRoot)]);
        expect(await h.destinationContent()).toEqual(new Map());
        expect(readLocation(h.bootstrapDir)).toBeNull();
      });
    });

    describe("diagnosis", () => {
      it("reports no migration, then a rollbackable one, then a settled one", async () => {
        const h = await scope.create();
        const none = await diagnoseMigration(h.makeDeps({}));
        if (none.kind !== "diagnosis") throw new Error("expected a diagnosis");
        expect(none.diagnosis).toEqual({
          journal: null,
          pointer: "not-applicable",
          rollbackAllowed: false,
          resumable: false,
        });

        await haltAt(h, "quiescing");
        const blocked = await diagnoseMigration(h.makeDeps({}));
        if (blocked.kind !== "diagnosis")
          throw new Error("expected a diagnosis");
        expect(blocked.diagnosis).toMatchObject({
          pointer: "previous",
          rollbackAllowed: true,
          resumable: true,
        });
        expect(blocked.diagnosis.journal?.phase).toBe("quiescing");

        assertDone(await resume(h, null, {}));
        const settled = await diagnoseMigration(h.makeDeps({}));
        if (settled.kind !== "diagnosis")
          throw new Error("expected a diagnosis");
        expect(settled.diagnosis).toMatchObject({
          pointer: "migration",
          rollbackAllowed: false,
          resumable: false,
        });
      });
    });

    describe("endings after the host stopped", () => {
      it("E6: a refusal after the task was retargeted restores its definition, enables it and starts the old host", async () => {
        const h = await scope.create();
        const retargeted: string[] = [];
        const result = assertStopped(
          await start(h, {
            checkpoint: async (point) => {
              // The rollback reaches the same checkpoint when it undoes the action.
              if (
                retargeted.length > 0 ||
                h.normalizeCheckpoint(point) !==
                  "after-action:prepare:definition"
              )
                return;
              retargeted.push(
                await h.readTaskState(),
                await h.readTaskDefinition(),
              );
              h.maintenance.blockers = {
                "verify-copy": [
                  {
                    code: "integrity-mismatch",
                    storeKey: "host/db",
                    message: "refused",
                  },
                ],
              };
            },
          }),
        );
        expect(retargeted).toEqual([
          STATE_DISABLED,
          definitionFor(h.destinationRoot),
        ]);
        expect(result.reason).toBe("conflict");
        expect(blockerCodes(result)).toEqual(["integrity-mismatch"]);
        await expectLandedOnSource(h, result, "preparing-external", {
          code: "integrity-mismatch",
          digest: null,
        });
      });

      it("E7: a failure right after the pointer switch restores the old pointer and starts the old host", async () => {
        const h = await scope.create();
        const roots: (string | undefined)[] = [];
        const result = assertStopped(
          await start(h, {
            checkpoint: (point) => {
              if (point !== "after-pointer-switch") return Promise.resolve();
              roots.push(readLocation(h.bootstrapDir)?.root);
              return Promise.reject(new Error("the switch was not confirmed"));
            },
          }),
        );
        expect(roots).toEqual([h.destinationRoot]);
        expect(result.reason).toBe("failed");
        expect(blockerCodes(result)).toEqual(["move-failed"]);
        await expectLandedOnSource(h, result, "switching", {
          code: "move-failed",
          digest: null,
        });
      });

      it("E7: a recovery run from the destination still starts the host from the folder the restored pointer selects", async () => {
        const h = await scope.create();
        const crash = crashAtCheckpoint({
          target: "after-journal:switched",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(h, start(h, { checkpoint: crash.checkpoint }), crash);
        h.maintenance.blockers = {
          "verify-copy": [
            {
              code: "integrity-mismatch",
              storeKey: "host/db",
              message: "refused",
            },
          ],
        };

        const result = assertStopped(
          await resumeMigration(h.makeDestinationDeps({}), {
            acceptedSessionImpactDigest: null,
            reviewImpact: false,
          }),
        );
        expect(blockerCodes(result)).toEqual(["integrity-mismatch"]);
        await expectLandedOnSource(h, result, "switched", {
          code: "integrity-mismatch",
          digest: null,
        });
      });

      it("E8: replays an activation that failed after its effect, waits once and starts the new host", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const clock = new RetryClock();
        const atFailure: string[] = [];
        let attempts = 0;
        const journal = assertDone(
          await start(h, {
            moveTask,
            now: clock.now,
            waitForRetry: clock.waitForRetry,
            checkpoint: async (point) => {
              if (
                h.normalizeCheckpoint(point) !== "after-action:activate:state"
              )
                return;
              attempts += 1;
              if (attempts > 1) return;
              atFailure.push(await h.readTaskState());
              throw new Error("the task was enabled but not confirmed");
            },
          }),
        );
        expect(atFailure).toEqual([STATE_ENABLED]);
        expect(attempts).toBe(2);
        expect(clock.waits).toEqual([2_000]);
        await expectCompleted(h, journal, h.initial);
        expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toBeNull();
        expect(moveTask.removals).toEqual([
          { id: journal.id, startsBefore: 1 },
        ]);
      });

      it("E8: an externally replaced task stays closed without a retry: activated, reason kept, recovery task kept, nothing started or undone", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const clock = new RetryClock();
        const theirs = "replaced by someone else\n";
        let attempts = 0;
        const result = assertStopped(
          await start(h, {
            moveTask,
            now: clock.now,
            waitForRetry: clock.waitForRetry,
            checkpoint: async (point) => {
              const name = h.normalizeCheckpoint(point);
              if (name === "after-journal:activated")
                await writeFile(h.services.statePath, theirs);
              if (name === "before-action:activate:state") attempts += 1;
            },
          }),
        );
        expect(attempts).toBe(1);
        expect(clock.waits).toEqual([]);
        expect(result.reason).toBe("conflict");
        expect(blockerCodes(result)).toEqual(["external-conflict"]);
        const journal = readActiveJournal(h.bootstrapDir);
        expect(result.journal).toEqual(journal);
        expect(journal.phase).toBe("activated");
        expect(journal.rollbackFromPhase).toBeNull();
        expect(readLocation(h.bootstrapDir)?.root).toBe(h.destinationRoot);
        expect(await h.readTaskState()).toBe(theirs);
        expect(await h.readTaskDefinition()).toBe(
          definitionFor(h.destinationRoot),
        );
        expect(h.services.starts).toEqual([]);
        const reason = {
          code: "external-conflict",
          message: result.blockers[0]?.message,
          digest: null,
        };
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual(reason);
        expect([...moveTask.armed]).toEqual([journal.id]);

        // The task's next run is refused the same way and keeps saying why.
        assertStopped(
          await recoverAutomatic(h.makeDeps({ moveTask }), journal.id),
        );
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual(reason);
        expect([...moveTask.armed]).toEqual([journal.id]);
        expect(h.services.starts).toEqual([]);
      });

      it("E9: a finished move starts the new host and only then removes its recovery task", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const journal = assertDone(await start(h, { moveTask }));
        await expectCompleted(h, journal, h.initial);
        expect(h.services.starts).toEqual([hostStartAt(h.destinationRoot)]);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toBeNull();
        expect(moveTask.removals).toEqual([
          { id: journal.id, startsBefore: 1 },
        ]);
      });

      it("a rollback refused by a real inverse conflict stays closed: reason kept, recovery task kept, nothing started", async () => {
        const h = await scope.create();
        const moveTask = new FakeMoveTask(h.services);
        const theirs = "someone else rewrote this task definition\n";
        const result = assertStopped(
          await start(h, {
            moveTask,
            checkpoint: async (point) => {
              if (point === "after-journal:ready")
                await writeFile(h.services.definitionPath, theirs);
            },
          }),
        );
        expect(result.reason).toBe("conflict");
        expect(blockerCodes(result)).toEqual([
          "external-state-mismatch",
          "external-conflict",
        ]);
        const journal = readActiveJournal(h.bootstrapDir);
        expect(result.journal).toEqual(journal);
        expect(journal.phase).toBe("rollback-requested");
        expect(journal.rollbackFromPhase).toBe("ready");
        expect(readLocation(h.bootstrapDir)).toBeNull();
        expect(await h.readTaskDefinition()).toBe(theirs);
        expect(await h.readTaskState()).toBe(STATE_DISABLED);
        expect(h.gate().kind).toBe("blocked");
        expect(h.services.starts).toEqual([]);
        const reason = {
          code: "external-conflict",
          message: result.blockers[1]?.message,
          digest: null,
        };
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual(reason);
        expect([...moveTask.armed]).toEqual([journal.id]);

        // The task's next run is refused the same way and keeps saying why.
        assertStopped(
          await recoverAutomatic(h.makeDeps({ moveTask }), journal.id),
        );
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual(reason);
        expect([...moveTask.armed]).toEqual([journal.id]);
        expect(h.services.starts).toEqual([]);
      });
    });

    describe("a landing whose host is left parked", () => {
      it.each([
        { landing: "a finished move", rolledBack: false },
        { landing: "a rollback", rolledBack: true },
      ])(
        "removes the move's task after $landing, claiming no running host",
        async ({ rolledBack }) => {
          const h = await scope.create();
          h.services.confirmsRunning = false;
          const moveTask = new FakeMoveTask(h.services);

          const result = await start(h, {
            moveTask,
            checkpoint: (point) =>
              rolledBack && point === "after-journal:copying"
                ? Promise.reject(new Error("the copy could not begin"))
                : Promise.resolve(),
          });

          const journal = readActiveJournal(h.bootstrapDir);
          expect(journal.phase).toBe(rolledBack ? "rolled-back" : "complete");
          expect(result.kind).toBe(rolledBack ? "stopped" : "done");
          expect(result.hostRunning).toBeUndefined();
          expect(moveTask.removals).toEqual([
            { id: journal.id, startsBefore: 1 },
          ]);
          expect([...moveTask.armed]).toEqual([]);
        },
      );
    });

    describe("a fatal abort against a cancel", () => {
      /** What forward I/O throws once the signal is aborted. */
      const ioCancelled = (): Error =>
        stopWith("failed", "cancelled", null, "the copy was cancelled");

      it.each([
        {
          when: "a fatal abort while forward I/O reports cancellation",
          reason: new UnexpectedDataAbort(
            Object.assign(new Error("lost"), { code: "EIO" }),
          ),
          thrown: ioCancelled(),
          blocker: {
            code: "move-failed",
            object: null,
            message: "The move hit an unexpected error (EIO) and was stopped.",
          },
        },
        {
          when: "an AbortError nobody asked for",
          reason: null,
          thrown: Object.assign(new Error("a socket closed"), {
            name: "AbortError",
          }),
          blocker: {
            code: "move-failed",
            object: null,
            message:
              "The move hit an unexpected error (AbortError) and was stopped.",
          },
        },
        {
          when: "an AbortError after the user cancelled",
          reason: "user",
          thrown: Object.assign(new Error("a socket closed"), {
            name: "AbortError",
          }),
          blocker: {
            code: "cancelled",
            object: null,
            message: "The move was cancelled.",
          },
        },
      ])(
        "lands $when with its own reason",
        async ({ reason, thrown, blocker }) => {
          const h = await scope.create();
          const controller = new AbortController();

          const result = assertStopped(
            await start(h, {
              signal: controller.signal,
              checkpoint: (point) => {
                if (point !== "after-journal:copying") return Promise.resolve();
                if (reason === "user") controller.abort();
                else if (reason !== null) controller.abort(reason);
                return Promise.reject(thrown);
              },
            }),
          );

          expect(result.blockers).toEqual([blocker]);
          await expectLandedOnSource(h, result, "copying", {
            code: blocker.code,
            digest: null,
          });
        },
      );
    });

    describe("retrying a landing that failed without a conflict", () => {
      const paths: readonly {
        readonly path: string;
        /** The checkpoint every attempt at this landing reaches once. */
        readonly point: string;
        readonly stuckAt: MigrationPhase;
        readonly landedDefinition: (h: EngineHarness) => string;
        readonly landedRoot: (h: EngineHarness) => string;
        readonly prepare: (h: EngineHarness) => Promise<void>;
        readonly run: (
          h: EngineHarness,
          overrides: Partial<MigrationEngineDeps>,
        ) => Promise<EngineResult>;
      }[] = [
        {
          path: "activation",
          point: "before-action:activate:state",
          stuckAt: "activated",
          landedDefinition: (h) => definitionFor(h.destinationRoot),
          landedRoot: (h) => h.destinationRoot,
          prepare: () => Promise.resolve(),
          run: start,
        },
        {
          path: "rollback",
          point: "before-action:quiesce:state",
          stuckAt: "rollback-requested",
          landedDefinition: (h) => definitionFor(h.sourceRoot),
          landedRoot: (h) => h.sourceRoot,
          prepare: (h) => haltAt(h, "ready"),
          run: (h, overrides) => rollbackMigration(h.makeDeps(overrides)),
        },
      ];

      describe.each(paths)(
        "$path",
        ({ point, stuckAt, landedDefinition, landedRoot, prepare, run }) => {
          async function landing(failures: number) {
            const h = await scope.create();
            await prepare(h);
            const clock = new RetryClock();
            const moveTask = new FakeMoveTask(h.services);
            const seen = {
              attempts: 0,
              onAttempt: (): void => undefined,
              atFailure: new Array<string>(),
            };
            const overrides: Partial<MigrationEngineDeps> = {
              moveTask,
              now: clock.now,
              waitForRetry: clock.waitForRetry,
              checkpoint: async (reached) => {
                if (h.normalizeCheckpoint(reached) !== point) return;
                seen.attempts += 1;
                seen.onAttempt();
                if (seen.attempts > failures) return;
                seen.atFailure = [
                  await h.readTaskState(),
                  await h.readTaskDefinition(),
                ];
                throw new Error("the task could not be written");
              },
            };
            return {
              h,
              clock,
              moveTask,
              seen,
              run: () => run(h, overrides),
            };
          }

          function expectStuck(
            h: EngineHarness,
            result: StoppedResult,
            code: string,
          ): void {
            const journal = readActiveJournal(h.bootstrapDir);
            expect(journal.phase).toBe(stuckAt);
            expect(result.journal).toEqual(journal);
            expect(h.services.starts).toEqual([]);
            expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual({
              code,
              message: result.blockers.at(-1)?.message,
              digest: null,
            });
          }

          it("succeeds on the first retry over the progress already made, then starts the host", async () => {
            const { h, clock, seen, run: land } = await landing(1);
            assertDone(await land());
            expect(seen.atFailure).toEqual([
              STATE_DISABLED,
              landedDefinition(h),
            ]);
            expect(seen.attempts).toBe(2);
            expect(clock.waits).toEqual([2_000]);
            expect(h.services.starts).toEqual([hostStartAt(landedRoot(h))]);
          });

          it("gives up after five attempts, keeping the progress, the reason and nothing started", async () => {
            const {
              h,
              clock,
              seen,
              run: land,
            } = await landing(Number.POSITIVE_INFINITY);
            const result = assertStopped(await land());
            expect(seen.attempts).toBe(5);
            expect(clock.waits).toEqual([2_000, 4_000, 8_000, 16_000]);
            expect(result.reason).toBe("failed");
            expect(result.blockers.at(-1)).toEqual({
              code: "move-failed",
              object: null,
              message:
                "The move hit an unexpected error (Error) and was stopped.",
            });
            expectStuck(h, result, "move-failed");
            expect(await h.readTaskDefinition()).toBe(landedDefinition(h));
          });

          it("skips the remaining waits once a later attempt finds a conflict", async () => {
            const { h, clock, run: land } = await landing(1);
            clock.onWait = () =>
              writeFile(h.services.statePath, "replaced by someone else\n");
            const result = assertStopped(await land());
            expect(clock.waits).toEqual([2_000]);
            expect(result.reason).toBe("conflict");
            expectStuck(h, result, "external-conflict");
          });

          it("attempts nothing once a wait ran past the deadline", async () => {
            const {
              h,
              clock,
              seen,
              run: land,
            } = await landing(Number.POSITIVE_INFINITY);
            clock.onWait = () => {
              clock.advance(60_000);
              return Promise.resolve();
            };
            const result = assertStopped(await land());
            expect(seen.attempts).toBe(1);
            expect(clock.waits).toEqual([2_000]);
            expectStuck(h, result, "move-failed");
          });

          it("does not even wait when the next attempt would begin past the deadline", async () => {
            const {
              h,
              clock,
              seen,
              run: land,
            } = await landing(Number.POSITIVE_INFINITY);
            // The second attempt itself uses up the time the next wait would need.
            seen.onAttempt = () => {
              if (seen.attempts === 2) clock.advance(55_000);
            };
            const result = assertStopped(await land());
            expect(seen.attempts).toBe(2);
            expect(clock.waits).toEqual([2_000]);
            expectStuck(h, result, "move-failed");
          });
        },
      );
    });

    describe("the kept reason", () => {
      /** A move refused after quiescence and put back; the cause is cleared afterwards. */
      async function refusedByCensus(h: EngineHarness): Promise<MigrationId> {
        h.census.result = {
          kind: "users",
          users: [{ pid: 555, name: "zsh", evidence: "cwd" }],
        };
        assertStopped(await start(h, {}));
        h.census.result = { kind: "clear" };
        return readActiveJournal(h.bootstrapDir).id;
      }

      const INTERRUPTED = {
        code: "interrupted",
        message: "The move was interrupted.",
        digest: null,
      };

      it("keeps the changed sessions and their digest when the task's run finishes the rollback", async () => {
        const h = await scope.create();
        const quiesced = [NATIVE_HOLD("s3")];
        h.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? [] : quiesced;
        const crash = crashAtCheckpoint({
          target: "after-journal:rollback-requested",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expectCrash(h, start(h, { checkpoint: crash.checkpoint }), crash);
        const { id } = readActiveJournal(h.bootstrapDir);
        const changed = {
          code: "session-impact-changed",
          message:
            "The sessions affected by the move changed while Traycer was stopping.",
          digest: digestOf(quiesced, h),
        };
        expect(readMoveReason(h.bootstrapDir, id)).toEqual(changed);

        const journal = assertDone(await recoverAutomatic(h.makeDeps({}), id));
        expect(journal.phase).toBe("rolled-back");
        expect(readMoveReason(h.bootstrapDir, id)).toEqual(changed);
      });

      it.each([
        {
          landing: "an activation",
          phase: "activated",
          edited: (h: EngineHarness) => h.services.statePath,
        },
        {
          landing: "a rollback",
          phase: "ready",
          edited: (h: EngineHarness) => h.services.definitionPath,
        },
      ])(
        "replaces 'interrupted' with the refusal of $landing",
        async ({ phase, edited }) => {
          const h = await scope.create();
          await haltAt(h, phase);
          const { id } = readActiveJournal(h.bootstrapDir);
          await writeFile(edited(h), "someone else wrote this\n");
          const whileLanding: unknown[] = [];

          const result = assertStopped(
            await recoverAutomatic(
              h.makeDeps({
                checkpoint: (point) => {
                  if (point.startsWith("before-action:"))
                    whileLanding.push(readMoveReason(h.bootstrapDir, id));
                  return Promise.resolve();
                },
              }),
              id,
            ),
          );

          expect(whileLanding[0]).toEqual(INTERRUPTED);
          expect(blockerCodes(result)).toEqual(["external-conflict"]);
          expect(readMoveReason(h.bootstrapDir, id)).toEqual({
            code: "external-conflict",
            message: result.blockers[0]?.message,
            digest: null,
          });
        },
      );

      it("stays while a later plan is unaccepted, and is removed once that plan is accepted and armed", async () => {
        const h = await scope.create();
        const earlier = await refusedByCensus(h);
        const kept = readMoveReason(h.bootstrapDir, earlier);
        expect(kept?.code).toBe("process-using-data-folder");
        h.maintenance.impacts = () => [freshContextImpact("s1")];

        const unaccepted = assertStopped(
          await startMigration(h.makeDeps({}), {
            destination: join(h.destinationParent, "second"),
            acceptedSessionImpactDigest: null,
            reviewImpact: false,
          }),
        );
        expect(unaccepted.reason).toBe("acceptance-required");
        expect(readMoveReason(h.bootstrapDir, earlier)).toEqual(kept);

        assertDone(
          await resume(h, unaccepted.journal?.sessionImpactDigest ?? null, {}),
        );
        expect(readMoveReason(h.bootstrapDir, earlier)).toBeNull();
      });

      it("stays when arming the later plan is refused", async () => {
        const h = await scope.create();
        const earlier = await refusedByCensus(h);
        const kept = readMoveReason(h.bootstrapDir, earlier);
        class RefusingMoveTask extends FakeMoveTask {
          override arm(): Promise<void> {
            return Promise.reject(
              stopWith("blocked", "move-task-arm-failed", null, "refused"),
            );
          }
        }

        const result = assertStopped(
          await startMigration(
            h.makeDeps({ moveTask: new RefusingMoveTask(h.services) }),
            {
              destination: join(h.destinationParent, "second"),
              acceptedSessionImpactDigest: null,
              reviewImpact: false,
            },
          ),
        );
        expect(blockerCodes(result)).toEqual(["move-task-arm-failed"]);
        expect(readMoveReason(h.bootstrapDir, earlier)).toEqual(kept);
      });

      const REMOVAL_REFUSED = {
        code: "move-task-delete-failed",
        object: null,
        message: "the task stayed",
      };

      class UndeletableMoveTask extends FakeMoveTask {
        override remove(): Promise<void> {
          return Promise.reject(
            stopWith(
              "blocked",
              REMOVAL_REFUSED.code,
              REMOVAL_REFUSED.object,
              REMOVAL_REFUSED.message,
            ),
          );
        }
      }

      it("records a refused task removal as the reason of a finished move that has none", async () => {
        const h = await scope.create();
        const result = assertStopped(
          await start(h, { moveTask: new UndeletableMoveTask(h.services) }),
        );
        const journal = readActiveJournal(h.bootstrapDir);
        expect(journal.phase).toBe("complete");
        expect(result.blockers).toEqual([REMOVAL_REFUSED]);
        expect(result.hostRunning).toBe(true);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual({
          code: REMOVAL_REFUSED.code,
          message: REMOVAL_REFUSED.message,
          digest: null,
        });
      });

      it("keeps the changed sessions and their digest as the reason when the task removal is refused too", async () => {
        const h = await scope.create();
        const quiesced = [NATIVE_HOLD("s3")];
        h.maintenance.impacts = ({ phase }) =>
          phase === "planned" ? [] : quiesced;

        const result = assertStopped(
          await start(h, { moveTask: new UndeletableMoveTask(h.services) }),
        );
        const journal = readActiveJournal(h.bootstrapDir);
        expect(journal.phase).toBe("rolled-back");
        expect(blockerCodes(result)).toEqual([
          "session-impact-changed",
          REMOVAL_REFUSED.code,
        ]);
        expect(readMoveReason(h.bootstrapDir, journal.id)).toEqual({
          code: "session-impact-changed",
          message:
            "The sessions affected by the move changed while Traycer was stopping.",
          digest: digestOf(quiesced, h),
        });
      });

      it.each([
        { side: "the old folder after a finished move", finished: true },
        { side: "the unused copy after a rollback", finished: false },
      ])("stays when cleanup deletes $side", async ({ finished }) => {
        const h = await scope.create();
        const moveTask = new UndeletableMoveTask(h.services);
        assertStopped(
          await start(h, {
            moveTask: finished ? moveTask : null,
            checkpoint: (point) =>
              !finished && point === "after-journal:repairing"
                ? Promise.reject(new Error("the repair could not begin"))
                : Promise.resolve(),
          }),
        );
        const { id } = readActiveJournal(h.bootstrapDir);
        const kept = readMoveReason(h.bootstrapDir, id);
        expect(kept?.code).toBe(
          finished ? REMOVAL_REFUSED.code : "move-failed",
        );

        if (!finished) await removeRetainedFolders(h, id);
        assertDone(
          finished
            ? await cleanupSource(h.makeDestinationDeps({}), {
                migrationId: id,
              })
            : await discardRolledBackDestination(h.makeDeps({}), {
                migrationId: id,
              }),
        );
        expect(existsSync(finished ? h.sourceRoot : h.destinationRoot)).toBe(
          false,
        );
        expect(readMoveReason(h.bootstrapDir, id)).toEqual(kept);
      });

      it("removes the move's task before a resumed cleanup that finds the old folder gone completes", async () => {
        const h = await scope.create();
        const { id } = assertDone(await start(h, {}));
        const crash = crashAtCheckpoint({
          target: "after-journal:cleaning",
          occurrence: 1,
          normalize: h.normalizeCheckpoint,
        });
        await expect(
          cleanupSource(
            h.makeDestinationDeps({ checkpoint: crash.checkpoint }),
            { migrationId: id },
          ),
        ).rejects.toBeInstanceOf(CrashError);
        await rm(h.sourceRoot, { recursive: true });
        const phaseAtRemoval: MigrationPhase[] = [];
        class RecordingMoveTask extends FakeMoveTask {
          override remove(
            lock: MigrationCoordinatorLock,
            removed: MigrationId,
          ): Promise<void> {
            phaseAtRemoval.push(readActiveJournal(h.bootstrapDir).phase);
            return super.remove(lock, removed);
          }
        }
        const moveTask = new RecordingMoveTask(h.services);
        moveTask.armed.add(id);

        const journal = assertDone(
          await cleanupSource(h.makeDestinationDeps({ moveTask }), {
            migrationId: id,
          }),
        );
        expect(journal.phase).toBe("complete");
        expect(phaseAtRemoval).toEqual(["cleaning"]);
        expect([...moveTask.armed]).toEqual([]);
      });
    });

    describe("the startup barrier follows the phase", () => {
      it("is down from quiescing through switched, and open before it and from activation on", async () => {
        const barrier = [
          "quiescing",
          "copying",
          "repairing",
          "preparing-external",
          "ready",
          "switching",
          "switched",
        ];
        for (const phase of barrier) {
          const h = await scope.create();
          const halted = crashAtCheckpoint({
            target: `after-journal:${phase}`,
            occurrence: 1,
            normalize: h.normalizeCheckpoint,
          });
          await expectCrash(
            h,
            start(h, { checkpoint: halted.checkpoint }),
            halted,
          );
          expect(readActiveJournal(h.bootstrapDir).phase).toBe(phase);
          expect(h.gate(), `gate in ${phase}`).toMatchObject({
            kind: "blocked",
            code: "migration-in-progress",
          });
        }
        for (const phase of ["planned", "activated", "complete"]) {
          const h = await scope.create();
          const halted = crashAtCheckpoint({
            target: `after-journal:${phase}`,
            occurrence: 1,
            normalize: h.normalizeCheckpoint,
          });
          await expectCrash(
            h,
            start(h, { checkpoint: halted.checkpoint }),
            halted,
          );
          expect(readActiveJournal(h.bootstrapDir).phase).toBe(phase);
          expect(h.gate().kind, `gate in ${phase}`).toBe("open");
        }
      });

      it("never affects an installation that never migrated", async () => {
        const h = await scope.create();
        expect(h.gate()).toEqual({ kind: "open", generation: null });
        expect(existsSync(h.bootstrapDir)).toBe(false);
      });
    });
  },
);
