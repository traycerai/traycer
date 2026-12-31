/**
 * With no core, nothing is available and demotion is refused.
 * Keep the base map total so a new protocol call without a handler
 * breaks the build in every suite using this stub.
 */
import type { RuntimeWorkerCallHandlers } from "../bridge-endpoint";
import { inertMutationResult } from "../bridge-protocol";
import { NO_TRANSFER } from "../transferable-bytes";

export function stubRuntimeWorkerCallHandlers(
  overrides: Partial<RuntimeWorkerCallHandlers>,
): RuntimeWorkerCallHandlers {
  const base: RuntimeWorkerCallHandlers = {
    // Never claim a change or stamp. Follow-on writes would act on a
    // mutation that never happened.
    "mutation/apply": (request) =>
      Promise.resolve({
        value: inertMutationResult(request),
        transfer: NO_TRANSFER,
      }),
    "artifact-membership/refresh": () =>
      Promise.resolve({ value: { applied: false }, transfer: NO_TRANSFER }),
    "command/adopt-replacement": () =>
      Promise.resolve({ value: { accepted: false }, transfer: NO_TRANSFER }),
    // Refuse enqueue or callers will wait forever on an unqueued command.
    "command/enqueue": () =>
      Promise.resolve({
        value: { outcome: "refused" as const },
        transfer: NO_TRANSFER,
      }),
    "chat-creations/read": () =>
      Promise.resolve({ value: { creations: [] }, transfer: NO_TRANSFER }),
    "body/materialize": () =>
      Promise.resolve({
        value: {
          docKey: null,
          update: null,
          docGuid: null,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
        },
        transfer: NO_TRANSFER,
      }),
    "body/accept-carry": () =>
      Promise.resolve({ value: { covered: false }, transfer: NO_TRANSFER }),
    "body/takeover-seed": () =>
      Promise.resolve({ value: { seed: null }, transfer: NO_TRANSFER }),
    "body/session-records": () =>
      Promise.resolve({ value: { records: [] }, transfer: NO_TRANSFER }),
    "body/pause-sending": () =>
      Promise.resolve({ value: {}, transfer: NO_TRANSFER }),
    "body/read-carry": () =>
      Promise.resolve({
        value: { bodies: [], complete: false },
        transfer: NO_TRANSFER,
      }),
    // Accepting release or demotion would tell the main thread to drop a
    // document no core holds.
    "body/release": () =>
      Promise.resolve({
        value: { released: false, reason: "not-held" as const },
        transfer: NO_TRANSFER,
      }),
    "body/demote": () =>
      Promise.resolve({
        value: { accepted: false, settledBytes: 0, reason: "not-held" },
        transfer: NO_TRANSFER,
      }),
    "body/update": () =>
      Promise.resolve({
        value: {
          outcome: { kind: "dropped", reason: "no runtime in this fixture" },
        },
        transfer: NO_TRANSFER,
      }),
  };
  return { ...base, ...overrides };
}
