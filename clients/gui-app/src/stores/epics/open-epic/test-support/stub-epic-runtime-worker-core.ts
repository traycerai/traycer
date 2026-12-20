import { inertMutationResult } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicRuntimeWorkerCore } from "../runtime/worker/epic-runtime-worker-host";

/**
 * A core with the fail-closed no-core answers, overridable per test.
 *
 * One helper rather than a literal per test, and that is the point:
 * `EpicRuntimeWorkerCore` MIRRORS the protocol's call kinds, so it grows every
 * time a call is added — and five separate literals meant five separate
 * compile errors the moment `body/*` landed. A single construction site turns
 * the next such addition into one failure in one place.
 */
export function stubCore(
  overrides: Partial<EpicRuntimeWorkerCore>,
): EpicRuntimeWorkerCore {
  const base: EpicRuntimeWorkerCore = {
    readAttachmentBytes: () => Promise.resolve(null),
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
    awaitAttachmentBytes: () => Promise.resolve(null),
    cancelAttachmentAwait: () => false,
    readPendingChatCreations: () => [],
    applyScopedChatRecords: () => null,
    settleScopedChatRefresh: () => [],
    applyArchivePage: () => null,
    encodeRootState: () => Promise.resolve(new Uint8Array()),
    applyRootUpdate: () => Promise.resolve(false),
    dispose: () => {},
  };
  return { ...base, ...overrides };
}
