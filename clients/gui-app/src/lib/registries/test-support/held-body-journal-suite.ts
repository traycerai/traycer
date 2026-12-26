/**
 * The shared harness of the held-body journal suites (the files named
 * `epic-session-held-body-journal-<concern>.test.ts`): words no server
 * confirmed are kept on the device, per account, and come back once, where they
 * were typed, the next time that account opens the task there.
 *
 * One "world" is one app instance: fresh modules, so a fresh registry,
 * controller, stores and journal. A process end abandons a world without
 * running any of its teardown, keeps the IndexedDB, and lets go of the locks
 * the world held. The servers' frames are scripted (see
 * `epic-session-held-body-release-rig.ts`).
 */
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect } from "vitest";
import * as Y from "yjs";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import type { FaultyIndexedDb } from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import { installSharedStorageEventBridge } from "@/lib/persist/test-support/shared-storage-events";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import type { ReleaseRig } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  loadWorldModules,
  restoreLastWorld,
  startWorld,
  type World,
  type WorldOptions,
} from "@/lib/registries/test-support/held-body-worlds";

export const WORDS = "vn2b";
export const MORE = "vn2c";

/** The bound on how long a body's install waits for the device copy. */
export const RESTORE_HOLD_MS = 5_000;

let installedLocks: FakeWebLocks | null = null;
let restoreStorageEvents: (() => void) | null = null;

/** What a file's cases share; the hooks installed by `installHeldBodyJournalSuiteHooks` reset it for every case. */
export const suite: {
  /** The fake Web Locks of the case. */
  readonly locks: FakeWebLocks;
  timeouts: CapturedTimeouts | null;
  faulty: FaultyIndexedDb | null;
  serial: number;
} = {
  get locks(): FakeWebLocks {
    if (installedLocks === null)
      throw new Error("the suite's hooks have not installed the locks");
    return installedLocks;
  },
  timeouts: null,
  faulty: null,
  serial: 0,
};

/** What the first world of a file may take to load on a busy machine. */
const FIRST_LOAD_LIMIT_MS = 120_000;

/** Installs the hooks of the file that calls it. */
export function installHeldBodyJournalSuiteHooks(): void {
  // Every world loads the app anew, and the first load also transforms it.
  // That is not part of what the file's first case shows, nor of its limit.
  beforeAll(loadWorldModules, FIRST_LOAD_LIMIT_MS);

  beforeEach(() => {
    installFreshIndexedDb();
    installedLocks = installFakeWebLocks();
    restoreStorageEvents = installSharedStorageEventBridge(
      "traycer-gui-app:held-body-journal",
    );
  });

  afterEach(() => {
    cleanup();
    restoreLastWorld();
    suite.locks.releaseAll();
    suite.locks.restore();
    suite.timeouts?.restore();
    suite.timeouts = null;
    suite.faulty?.restore();
    suite.faulty = null;
    restoreStorageEvents?.();
    restoreStorageEvents = null;
  });
}

/**
 * A world whose journal is held from its start by `hold` (its answer lets the
 * journal go). The bodies' install wait is ended at its bound, so the task
 * opens without what the journal has not yet given.
 */
export async function startWorldWhileJournalHeld(
  options: WorldOptions,
  hold: () => () => void,
): Promise<{ readonly world: World; readonly release: () => void }> {
  const release = hold();
  const held = (suite.timeouts ??= captureTimeouts(
    [RESTORE_HOLD_MS],
    "open-epic/session-registry.ts",
  ));
  const opening = startWorld(options);
  await held.firstCaptured;
  expect(held.pending(RESTORE_HOLD_MS)).toBeGreaterThan(0);
  held.fire(RESTORE_HOLD_MS);
  return { world: await opening, release };
}

export function nextName(): string {
  suite.serial += 1;
  return `journal-${String(suite.serial)}`;
}

/** What the world's pool lanes were sent, merged. */
export function sentToPool(rig: ReleaseRig): Uint8Array {
  const pool = rig.transportSpy.sessions.at(1);
  if (pool === undefined) throw new Error("expected the pool's session");
  return Y.mergeUpdates(
    pool.bodyLanes.flatMap((lane) => lane.updates.map(({ update }) => update)),
  );
}

/** The window types words and the pool never confirms them. */
export async function typeAndNeverConfirm(world: World): Promise<void> {
  await world.rig.type(world.edits.append(0, WORDS));
  expect(world.rig.poolDelivery()).toMatchObject({
    inFlight: true,
    owed: true,
  });
  await waitFor(async () =>
    expect((await journalKeys()).length).toBeGreaterThan(0),
  );
}

/** Holds every body install of the world's workers, and every frame after it, until the answer. */
export function holdInstalls(world: World): () => void {
  const answers = world.rig.transportSpy.workers.map((worker) =>
    worker.holdMainFramesFrom(
      (message) =>
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "body/materialize",
    ),
  );
  return () => {
    for (const answer of answers) answer();
  };
}

/** The app ends: nothing of its teardown runs, and its locks are let go. */
export function endProcess(): void {
  suite.locks.releaseAll();
}
