import { inertMutationResult } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicRuntimeWorkerCore } from "../runtime/worker/epic-runtime-worker-host";

/**
 * A core with the fail-closed no-core answers, overridable per test.
 * Keep one stub because EpicRuntimeWorkerCore grows with the protocol.
 */
export function stubCore(
  overrides: Partial<EpicRuntimeWorkerCore>,
): EpicRuntimeWorkerCore {
  const base: EpicRuntimeWorkerCore = {
    refreshArtifactMembership: () => Promise.resolve(false),
    materializeBody: () => Promise.resolve(null),
    applyBodyAwareness: () => {},
    releaseBody: () => ({ released: true, reason: null }),
    heldBodyDocKeysForTests: () => [],
    // Refused, never accepted: an unowned `true` tells the main thread to drop
    // a document whose bytes nothing stored.
    demoteBody: () =>
      Promise.resolve({
        accepted: false,
        settledBytes: 0,
        reason: "not-held" as const,
      }),
    updateBody: () =>
      Promise.resolve({
        outcome: { kind: "dropped", reason: "no lane in this fixture" },
      }),
    applyMutation: (mutation) => Promise.resolve(inertMutationResult(mutation)),
    applyCommand: () => {},
    enqueueWriteCommand: () => Promise.resolve({ outcome: "refused" as const }),
    adoptReplacementWrites: () => false,
    readPendingChatCreations: () => [],
    dispose: () => {},
  };
  return { ...base, ...overrides };
}
