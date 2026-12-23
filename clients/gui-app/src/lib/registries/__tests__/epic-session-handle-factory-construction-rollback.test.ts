/**
 * Pins the construction-rollback span in `createEpicSessionHandle`
 * (`epic-session-handle-factory.ts`'s `try { ... } catch (error: unknown) { ... }`):
 * once the runtime worker spawn has succeeded, a LATER throw inside the same
 * `try` (here, store construction) must still leave the run clean - the
 * spawned worker disposed exactly once, the transport this construction
 * opened closed with a `construction-failed` reason, and the original error
 * propagating unchanged. A regression here leaks a live worker thread and a
 * dialling socket for the life of the window; see the factory's own comment
 * on the `try` span for why the rollback covers the whole window rather than
 * one call inside it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistry,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/**
 * Counts real `dispose()` calls on the runtime worker handle this run spawns.
 * A `vi.hoisted` cell rather than a module-level `let`: the `vi.mock` factory
 * below runs hoisted, above this file's other declarations, so it cannot
 * close over a plain variable declared after it - both the factory and the
 * test body have to reach the same cell through this.
 */
const disposeTracking = vi.hoisted((): { count: number } => ({ count: 0 }));

/**
 * Pass-through spy on `spawnEpicRuntimeWorker`: the REAL spawn still runs
 * underneath - a stubbed handle would let the rollback's own `dispose()` call
 * no-op the exact behaviour this suite pins - and only the returned handle's
 * `dispose` is wrapped to count calls. Mirrors the `spawnedRuntimeOptions`
 * pass-through idiom in `providers/__tests__/epic-session-provider.test.tsx`.
 */
vi.mock(
  "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker")
      >();
    return {
      ...actual,
      spawnEpicRuntimeWorker: (
        options: Parameters<typeof actual.spawnEpicRuntimeWorker>[0],
      ) => {
        const handle = actual.spawnEpicRuntimeWorker(options);
        return {
          ...handle,
          dispose: (): void => {
            disposeTracking.count += 1;
            handle.dispose();
          },
        };
      },
    };
  },
);

/**
 * The sentinel `createOpenEpicStore` throws below, and the exact value this
 * suite asserts propagates out of `createEpicSessionHandle` unchanged - an
 * identity check, not a message match, so a rollback that wraps or rebuilds
 * the error would still be caught.
 */
const storeConstructionFailure = vi.hoisted(
  (): Error => new Error("store construction sentinel failure"),
);
const storeConstruction = vi.hoisted(() => ({ fail: false }));

/**
 * Only `createOpenEpicStore` is replaced. Every other export stays real:
 * `isProjectionPatch` and the `OpenEpicState` / `OpenEpicStoreHandle` types
 * are imported by the factory from this same module, and a mock that dropped
 * them would break the factory's own imports instead of exercising the
 * rollback this suite is about.
 */
vi.mock("@/stores/epics/open-epic/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/open-epic/store")>();
  return {
    ...actual,
    createOpenEpicStore: (
      options: Parameters<typeof actual.createOpenEpicStore>[0],
    ) => {
      if (storeConstruction.fail) throw storeConstructionFailure;
      return actual.createOpenEpicStore(options);
    },
  };
});

import {
  createEpicSessionHandle,
  type EpicSessionHandleSpec,
  type EpicSessionRequesterTarget,
} from "@/lib/registries/epic-session-handle-factory";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

/**
 * Inert `RuntimeWorkerLike`: never delivers a message, never faults, never
 * throws. jsdom has no `Worker`, so this is the seam the real
 * `spawnEpicRuntimeWorker` needs in order to return a real handle
 * synchronously - this suite is about what happens to that handle AFTER it
 * exists, not about anything the worker itself reports.
 */
function createInertRuntimeWorker(): RuntimeWorkerLike {
  return {
    postMessage: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    terminate: () => undefined,
    onWorkerFault: () => undefined,
  };
}

/**
 * A requester target with nobody pointed anywhere. Nothing in this run ever
 * dispatches a write command or a lane unary - the throw happens before the
 * store (and therefore before any caller of the factory's own
 * `requesterForHandleHost`) exists - so every field can be the "no session,
 * no target" answer.
 */
function unresolvedRequesterTarget(): EpicSessionRequesterTarget {
  return {
    targetHostId: null,
    targetHostClient: null,
    sessionHostId: null,
    sessionHostClient: null,
  };
}

function buildSpec(): EpicSessionHandleSpec {
  return {
    epicId: "epic-construction-rollback",
    hostId: "host-construction-rollback",
    // `null` so the factory skips `adoptLegacyPersistKey` entirely - this
    // suite is not about the legacy-persist-bucket adoption path.
    userId: null,
    openTransport: fakeDurableStreamTransports().opener,
    readRequesterTarget: unresolvedRequesterTarget,
    onAuthError: () => undefined,
    adoptLegacyPersistKey: () => undefined,
    markHealthy: () => undefined,
    onRuntimeFatal: () => undefined,
  };
}

describe("createEpicSessionHandle construction rollback", () => {
  beforeEach(() => {
    resetFakeDurableStreamTransports();
    __setEpicRuntimeWorkerFactoryForTests(createInertRuntimeWorker);
    disposeTracking.count = 0;
    storeConstruction.fail = false;
  });

  afterEach(() => {
    __setEpicRuntimeWorkerFactoryForTests(null);
    resetHostConnectionRegistry();
    resetNegotiatedManifests();
  });

  it("disposes the spawned worker exactly once, closes the transport as construction-failed, and rethrows the original error", () => {
    const spec = buildSpec();
    storeConstruction.fail = true;

    let thrown: unknown;
    try {
      createEpicSessionHandle(spec);
    } catch (error: unknown) {
      thrown = error;
    }

    // The exact thrown VALUE, not a message match.
    expect(thrown).toBe(storeConstructionFailure);

    expect(disposeTracking.count).toBe(1);

    // ONE transport, and it was closed once with the rollback's own reason.
    // The length assertion is half the claim: a rollback that reopened rather
    // than closed would satisfy the reason check on a second record.
    const records = fakeDurableStreamTransports().records;
    expect(records).toHaveLength(1);
    expect(records[0].closeReasons).toEqual([
      "durable-transport-closed:construction-failed",
    ]);
  });

  it("follows bound-host qualification and releases it on detach", () => {
    const spec = buildSpec();
    const personal: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: spec.hostId,
    };
    const team: HostDirectoryEntry = {
      ...personal,
      owner: { kind: "team", id: "team-census", name: "Team" },
    };
    let row = personal;
    const listeners = new Set<() => void>();
    const replaceRow = (next: HostDirectoryEntry): void => {
      row = next;
      for (const notify of listeners) notify();
    };
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === spec.hostId ? row : null),
        onDirectoryChanged: (notify) => {
          listeners.add(notify);
          return {
            dispose: () => {
              listeners.delete(notify);
            },
          };
        },
      },
      leases: null,
    });
    const setListMinor = (minor: number): void => {
      recordNegotiatedHostManifest(spec.hostId, {
        "epic.listChatRecords": { major: 1, minor },
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });
    };
    setListMinor(13);
    const session = createEpicSessionHandle(spec);
    const qualifiedHost = () =>
      session.store.getState().ordinaryTeamCensusHostId;
    try {
      expect(qualifiedHost()).toBeNull();
      replaceRow(team);
      expect(qualifiedHost()).toBe(spec.hostId);
      setListMinor(12);
      expect(qualifiedHost()).toBeNull();
      setListMinor(13);
      expect(qualifiedHost()).toBe(spec.hostId);

      session.detachTransport();
      expect(qualifiedHost()).toBeNull();
      replaceRow(personal);
      replaceRow(team);
      setListMinor(12);
      setListMinor(13);
      expect(qualifiedHost()).toBeNull();
    } finally {
      session.dispose();
    }
  });
});
