import { describe, expect, it } from "vitest";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { EpicCloudSyncStatus } from "@traycer/protocol/host/epic/subscribe";
import {
  createCommandQueue,
  type CommandRecord,
  type CommandResolution,
  type CommandSendFailure,
  type RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import {
  deriveEpicSyncPillState,
  deriveEpicWriteCommandAlert,
  NO_OUTSTANDING_WRITE_COMMANDS,
  summarizeEpicWriteCommands,
  type EpicHostDirtyState,
  type EpicSyncPillInputs,
  type EpicSyncPillState,
  type EpicWriteCommandSummary,
} from "@/lib/epic-sync-pill-state";
import { UNCONFIRMED_WRITE_EXPIRY } from "@/stores/epics/open-epic/runtime/epic-write-command";

type Intent = { readonly value: string };

function makeEnvironment(now: () => number): RuntimeEnvironment {
  return {
    clock: { now },
    scheduler: {
      schedule: () => ({ cancel: () => undefined }),
      scheduleMicrotask: (callback) => callback(),
    },
    logger: {
      debug: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  };
}

function makeQueue(
  send: (command: CommandRecord<Intent>) => Promise<CommandResolution>,
  classifyFailure: (error: unknown) => CommandSendFailure,
) {
  let nextId = 0;
  return createCommandQueue<Intent>({
    environment: makeEnvironment(() => 123),
    idFactory: { next: () => `command-${++nextId}` },
    send,
    classifyFailure,
    accept: () => true,
    onEnqueued: () => true,
    onUnknownOutcome: () => undefined,
    onResolved: () => undefined,
  });
}

async function settleQueueMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function committed(hostId: string): CommandResolution {
  return { kind: "committed", hostId, entityVersion: 4 };
}

const HEALTHY_INPUTS: EpicSyncPillInputs = {
  servedByPool: false,
  hasPendingPoolCommentWrite: false,
  hostTransportStatus: "open",
  cloudSyncStatus: "connected",
  hasFreshCloudSyncStatus: true,
  hostDirtyState: "clean",
  hasUnsyncedDocClassChanges: false,
  writeCommands: NO_OUTSTANDING_WRITE_COMMANDS,
  hasConnectedOnce: true,
  // Legacy peers omit protection and never negotiated the @1.6 legs.
  durability: undefined,
  localProtection: undefined,
  durabilityLegsNegotiated: false,
  cloudFreshness: undefined,
  artifactSync: undefined,
};

const REJECTED_SUMMARY: EpicWriteCommandSummary = {
  pendingCount: 0,
  unknownOutcomeCount: 0,
  rejectedCount: 1,
  supersededCount: 0,
};

const SUPERSEDED_SUMMARY: EpicWriteCommandSummary = {
  pendingCount: 0,
  unknownOutcomeCount: 0,
  rejectedCount: 0,
  supersededCount: 1,
};

const UNKNOWN_OUTCOME_SUMMARY: EpicWriteCommandSummary = {
  pendingCount: 0,
  unknownOutcomeCount: 1,
  rejectedCount: 0,
  supersededCount: 0,
};

const PENDING_SUMMARY: EpicWriteCommandSummary = {
  pendingCount: 1,
  unknownOutcomeCount: 0,
  rejectedCount: 0,
  supersededCount: 0,
};

const HOST_TRANSPORT_STATUSES: readonly StreamConnectionStatus[] = [
  "connecting",
  "open",
  "reconnecting",
  "closed",
];
const CLOUD_SYNC_STATUSES: readonly EpicCloudSyncStatus[] = [
  "connected",
  "reconnecting",
  "disconnected",
];
const HOST_DIRTY_STATES: readonly EpicHostDirtyState[] = [
  "unknown",
  "clean",
  "dirty",
];
const BOOLEANS: readonly boolean[] = [false, true];
const WRITE_COMMAND_SUMMARIES: readonly EpicWriteCommandSummary[] = [
  NO_OUTSTANDING_WRITE_COMMANDS,
  PENDING_SUMMARY,
  UNKNOWN_OUTCOME_SUMMARY,
  REJECTED_SUMMARY,
  SUPERSEDED_SUMMARY,
];

function allCombinations(): readonly EpicSyncPillInputs[] {
  return HOST_TRANSPORT_STATUSES.flatMap((hostTransportStatus) =>
    CLOUD_SYNC_STATUSES.flatMap((cloudSyncStatus) =>
      BOOLEANS.flatMap((hasFreshCloudSyncStatus) =>
        HOST_DIRTY_STATES.flatMap((hostDirtyState) =>
          BOOLEANS.flatMap((hasUnsyncedDocClassChanges) =>
            WRITE_COMMAND_SUMMARIES.flatMap((writeCommands) =>
              BOOLEANS.map((hasConnectedOnce): EpicSyncPillInputs => ({
                servedByPool: false,
                hasPendingPoolCommentWrite: false,
                hostTransportStatus,
                cloudSyncStatus,
                hasFreshCloudSyncStatus,
                hostDirtyState,
                hasUnsyncedDocClassChanges,
                writeCommands,
                hasConnectedOnce,
                durability: undefined,
                localProtection: undefined,
                durabilityLegsNegotiated: false,
                cloudFreshness: undefined,
                artifactSync: undefined,
              })),
            ),
          ),
        ),
      ),
    ),
  );
}

const DURABILITY_CLAIMS: ReadonlySet<EpicSyncPillState> = new Set([
  "synced",
  "offlineChangesSavedLocally",
]);

describe("summarizeEpicWriteCommands", () => {
  it("counts a real pending record", async () => {
    const queue = makeQueue(
      () => new Promise<CommandResolution>(() => undefined),
      () => ({
        kind: "queued",
        reason: "offline",
        boundedRetry: false,
        retryAfterMs: null,
      }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();

    expect(summarizeEpicWriteCommands(queue.list())).toEqual({
      pendingCount: 1,
      unknownOutcomeCount: 0,
      rejectedCount: 0,
      supersededCount: 0,
    });
  });

  it("counts a real unknown-outcome record", async () => {
    const queue = makeQueue(
      () => Promise.reject(new Error("connection dropped after send")),
      () => ({
        kind: "unknown-outcome",
        reason: "connection dropped after send",
      }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();

    expect(summarizeEpicWriteCommands(queue.list())).toEqual({
      pendingCount: 0,
      unknownOutcomeCount: 1,
      rejectedCount: 0,
      supersededCount: 0,
    });
  });

  it("counts a retry of a write that may have run as both pending and of unknown outcome", async () => {
    let attempts = 0;
    const queue = makeQueue(
      (command) => {
        attempts += 1;
        if (attempts > 1) return new Promise(() => undefined);
        queue.noteMayHaveRun(command.commandId);
        return Promise.reject(new Error("connection dropped after send"));
      },
      () => ({
        kind: "unknown-outcome",
        reason: "connection dropped after send",
      }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();
    // Waiting on the person, it is not being delivered.
    expect(summarizeEpicWriteCommands(queue.list())).toMatchObject({
      pendingCount: 0,
      unknownOutcomeCount: 1,
    });

    queue.retry(record.commandId);

    const summary = summarizeEpicWriteCommands(queue.list());
    expect(summary).toEqual({
      pendingCount: 1,
      unknownOutcomeCount: 1,
      rejectedCount: 0,
      supersededCount: 0,
    });
    expect(deriveEpicWriteCommandAlert(summary)).toBe("outcomeUnknown");
  });

  it("counts a real rejected record", async () => {
    const resolution: CommandResolution = {
      kind: "rejected",
      code: "PRECONDITION_FAILED",
      reason: "The artifact changed on the host",
      retryable: true,
    };
    const queue = makeQueue(
      () => Promise.resolve(resolution),
      () => ({ kind: "rejected", resolution }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: 3,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();

    expect(summarizeEpicWriteCommands(queue.list())).toEqual({
      pendingCount: 0,
      unknownOutcomeCount: 0,
      rejectedCount: 1,
      supersededCount: 0,
    });
  });

  it("counts a real superseded record", async () => {
    const queue = makeQueue(
      () => Promise.resolve(committed("host-1")),
      () => ({
        kind: "queued",
        reason: "offline",
        boundedRetry: false,
        retryAfterMs: null,
      }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();
    expect(queue.list()[0]?.state).toBe("committed");

    queue.resolve(record.commandId, {
      kind: "superseded",
      observedAtMs: 456,
      via: "record-lane",
    });

    expect(summarizeEpicWriteCommands(queue.list())).toEqual({
      pendingCount: 0,
      unknownOutcomeCount: 0,
      rejectedCount: 0,
      supersededCount: 1,
    });
  });

  it("keeps an expired unknown outcome out of the replaced count and the sync pill", async () => {
    const queue = makeQueue(
      () => Promise.reject(new Error("answer lost")),
      () => ({ kind: "unknown-outcome", reason: "answer lost" }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();
    expect(queue.list()[0]?.delivery).toBe("unknown-outcome");

    queue.resolve(record.commandId, {
      kind: "superseded",
      observedAtMs: 30_123,
      via: UNCONFIRMED_WRITE_EXPIRY,
    });

    const summary = summarizeEpicWriteCommands(queue.list());
    expect(summary).toEqual({
      pendingCount: 0,
      unknownOutcomeCount: 0,
      hasExpiredUnknownOutcome: true,
      rejectedCount: 0,
      supersededCount: 0,
    });
    expect(deriveEpicWriteCommandAlert(summary)).toBe("expiredOutcomeUnknown");
    expect(
      deriveEpicSyncPillState({ ...HEALTHY_INPUTS, writeCommands: summary }),
    ).toBe("connected");
  });

  // Counting committed but unacknowledged writes would pin the saving pill.
  it("counts a committed record as NOTHING, and the pill still reads synced with it present", async () => {
    const queue = makeQueue(
      () => Promise.resolve(committed("host-1")),
      () => ({
        kind: "queued",
        reason: "offline",
        boundedRetry: false,
        retryAfterMs: null,
      }),
    );
    const record = queue.enqueue({
      intent: { value: "rename" },
      expectedEntityVersion: null,
    });
    if (record === null) throw new Error("expected command");
    await settleQueueMicrotasks();
    expect(queue.list()[0]?.state).toBe("committed");

    const summary = summarizeEpicWriteCommands(queue.list());
    expect(summary).toEqual(NO_OUTSTANDING_WRITE_COMMANDS);
    expect(
      deriveEpicSyncPillState({ ...HEALTHY_INPUTS, writeCommands: summary }),
    ).toBe("synced");
  });
});

describe("deriveEpicWriteCommandAlert", () => {
  it("returns null on an empty summary", () => {
    expect(deriveEpicWriteCommandAlert(NO_OUTSTANDING_WRITE_COMMANDS)).toBe(
      null,
    );
  });

  it("prefers rejected over superseded and outcomeUnknown", () => {
    expect(
      deriveEpicWriteCommandAlert({
        pendingCount: 0,
        unknownOutcomeCount: 1,
        rejectedCount: 1,
        supersededCount: 1,
      }),
    ).toBe("rejected");
  });

  it("prefers superseded over outcomeUnknown when nothing is rejected", () => {
    expect(
      deriveEpicWriteCommandAlert({
        pendingCount: 0,
        unknownOutcomeCount: 1,
        rejectedCount: 0,
        supersededCount: 1,
      }),
    ).toBe("superseded");
  });

  it("falls back to outcomeUnknown when nothing terminal is outstanding", () => {
    expect(deriveEpicWriteCommandAlert(UNKNOWN_OUTCOME_SUMMARY)).toBe(
      "outcomeUnknown",
    );
  });
});

describe("deriveEpicSyncPillState", () => {
  it.each<{
    readonly name: string;
    readonly overrides: Partial<EpicSyncPillInputs>;
    readonly current: EpicSyncPillState;
    readonly reloading: EpicSyncPillState;
  }>([
    {
      name: "synced",
      overrides: {},
      current: "synced",
      reloading: "reloading",
    },
    {
      name: "stored locally",
      overrides: { durability: "local", localProtection: "armed" },
      current: "storedLocally",
      reloading: "reloading",
    },
    {
      name: "unsaved work",
      overrides: { hasUnsyncedDocClassChanges: true },
      current: "syncing",
      reloading: "syncing",
    },
    {
      name: "unprotected",
      overrides: { durability: "local", localProtection: "unavailable" },
      current: "unprotected",
      reloading: "unprotected",
    },
    {
      name: "a link that is down",
      overrides: { hostTransportStatus: "closed" },
      current: "offline",
      reloading: "offline",
    },
    {
      name: "a refused change",
      overrides: { hasRefusedChanges: true },
      current: "connected",
      reloading: "connected",
    },
  ])(
    "while the task loads again, $name reads $reloading",
    ({ overrides, current, reloading }) => {
      const inputs = { ...HEALTHY_INPUTS, ...overrides };
      expect(deriveEpicSyncPillState(inputs)).toBe(current);
      expect(deriveEpicSyncPillState({ ...inputs, reloading: true })).toBe(
        reloading,
      );
    },
  );

  it("a blocked outbound sync drops synced to the neutral connected", () => {
    expect(
      deriveEpicSyncPillState({ ...HEALTHY_INPUTS, outboundSyncBlocked: true }),
    ).toBe("connected");
  });

  it("a change refused after the fact drops synced to the neutral connected", () => {
    expect(
      deriveEpicSyncPillState({ ...HEALTHY_INPUTS, hasRefusedChanges: true }),
    ).toBe("connected");
    expect(
      deriveEpicSyncPillState({ ...HEALTHY_INPUTS, hasRefusedChanges: false }),
    ).toBe("synced");
  });

  it("distinguishes host-durable cloud-pending work from renderer-only work", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      hostDirtyState: "dirty",
    });
    expect(result).toBe("hostPending");
  });

  it("a pending write command alone forces syncing, same as a doc-class change", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      writeCommands: PENDING_SUMMARY,
    });
    expect(result).toBe("syncing");
  });

  it("an unknown-outcome write command alone forces syncing", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      writeCommands: UNKNOWN_OUTCOME_SUMMARY,
    });
    expect(result).toBe("syncing");
  });

  it("cloud disconnected with aggregate host-pending work makes no durability claim", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      cloudSyncStatus: "disconnected",
      hostDirtyState: "dirty",
    });
    expect(result).toBe("offlineWithHostPending");
  });

  it("cloud reconnecting with host-pending work makes no durability claim on a pre-@1.6 peer", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      cloudSyncStatus: "reconnecting",
      hostDirtyState: "dirty",
    });
    expect(result).toBe("offlineWithHostPending");
  });

  it("an ARMED session with the cloud down claims local durability", () => {
    // With the cloud down, only an armed WAL proves dirty work is saved.
    expect(
      deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        cloudSyncStatus: "disconnected",
        hostDirtyState: "dirty",
        localProtection: "armed",
      }),
    ).toBe("offlineChangesSavedLocally");
  });

  it("keeps unknown protection on the no-claim state", () => {
    expect(
      deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        cloudSyncStatus: "disconnected",
        hostDirtyState: "dirty",
        localProtection: "unknown",
      }),
    ).toBe("offlineWithHostPending");
  });

  it("warns immediately without calling renderer-only work saved locally while the cloud is down", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      cloudSyncStatus: "disconnected",
      hostDirtyState: "dirty",
      hasUnsyncedDocClassChanges: true,
    });
    expect(result).toBe("offlineWithUnsavedChanges");
  });

  it("uses neutral connected while the host-dirty snapshot is unknown", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      hostDirtyState: "unknown",
    });
    expect(result).toBe("connected");
  });

  it("uses neutral connected until this open cycle receives a cloud-status frame", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      hasFreshCloudSyncStatus: false,
    });
    expect(result).toBe("connected");
  });

  it("cloud disconnected with nothing outstanding falls back to reconnecting", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      cloudSyncStatus: "disconnected",
    });
    expect(result).toBe("reconnecting");
  });

  it("cloud disconnected with nothing outstanding falls back to connecting when never connected before", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      cloudSyncStatus: "disconnected",
      hasConnectedOnce: false,
    });
    expect(result).toBe("connecting");
  });

  it("host transport closed reads offline regardless of hasConnectedOnce", () => {
    expect(
      deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        hostTransportStatus: "closed",
      }),
    ).toBe("offline");
    expect(
      deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        hostTransportStatus: "closed",
        hasConnectedOnce: false,
      }),
    ).toBe("offline");
  });

  it("host transport connecting reads connecting when never connected before", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      hostTransportStatus: "connecting",
      hasConnectedOnce: false,
    });
    expect(result).toBe("connecting");
  });

  it("host transport connecting reads reconnecting once already connected before", () => {
    const result = deriveEpicSyncPillState({
      ...HEALTHY_INPUTS,
      hostTransportStatus: "connecting",
      hasConnectedOnce: true,
    });
    expect(result).toBe("reconnecting");
  });

  describe("a rejected or superseded write is never absorbed into a green claim", () => {
    it("a rejected write drops synced to connected while everything else is healthy", () => {
      const result = deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        writeCommands: REJECTED_SUMMARY,
      });
      expect(result).not.toBe("synced");
      expect(deriveEpicWriteCommandAlert(REJECTED_SUMMARY)).toBe("rejected");
    });

    it("a superseded write drops synced to connected while everything else is healthy", () => {
      const result = deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        writeCommands: SUPERSEDED_SUMMARY,
      });
      expect(result).not.toBe("synced");
      expect(deriveEpicWriteCommandAlert(SUPERSEDED_SUMMARY)).toBe(
        "superseded",
      );
    });
  });

  describe("no unestablished input ever renders as synced", () => {
    it("transport not open", () => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          hostTransportStatus: "reconnecting",
        }),
      ).not.toBe("synced");
    });

    it("cloud-sync status not fresh", () => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          hasFreshCloudSyncStatus: false,
        }),
      ).not.toBe("synced");
    });
  });

  // This matrix lacks `armed`. Host dirtiness alone cannot prove local storage.
  it("offlineChangesSavedLocally is never returned by any combination", () => {
    const combos = allCombinations();
    for (const inputs of combos) {
      expect(deriveEpicSyncPillState(inputs)).not.toBe(
        "offlineChangesSavedLocally",
      );
    }
  });

  describe("exhaustive invariants over all combinations, including the write-command dimension", () => {
    const combos = allCombinations();

    it("the enumerated matrix has exactly 1440 combinations", () => {
      expect(combos.length).toBe(1440);
    });

    it("synced is returned iff transport and cloud status are fresh/connected, host dirtiness is clean, no doc-class divergence, and the write-command summary is entirely empty", () => {
      for (const inputs of combos) {
        const result = deriveEpicSyncPillState(inputs);
        const expectedSynced =
          inputs.hostTransportStatus === "open" &&
          inputs.cloudSyncStatus === "connected" &&
          inputs.hasFreshCloudSyncStatus &&
          inputs.hostDirtyState === "clean" &&
          !inputs.hasUnsyncedDocClassChanges &&
          inputs.writeCommands.pendingCount === 0 &&
          inputs.writeCommands.unknownOutcomeCount === 0 &&
          inputs.writeCommands.rejectedCount === 0 &&
          inputs.writeCommands.supersededCount === 0;
        if (expectedSynced) {
          expect(result).toBe("synced");
        } else {
          expect(result).not.toBe("synced");
        }
      }
    });

    it("never claims durability while the host transport is not open", () => {
      for (const inputs of combos) {
        if (inputs.hostTransportStatus === "open") continue;
        const result = deriveEpicSyncPillState(inputs);
        expect(DURABILITY_CLAIMS.has(result)).toBe(false);
      }
    });
  });

  describe("old-host compatibility (host dirtiness stays unknown)", () => {
    it("warns about renderer-only work when the known cloud link is down", () => {
      const result = deriveEpicSyncPillState({
        ...HEALTHY_INPUTS,
        cloudSyncStatus: "disconnected",
        hostDirtyState: "unknown",
        hasUnsyncedDocClassChanges: true,
      });
      expect(result).toBe("offlineWithUnsavedChanges");
    });
  });

  // ── `s5-status-truthfulness` instance 1 ─────────────────────────────────
  //
  // Local rooms can report connected and clean without ever reaching the
  // cloud. The pill must agree with the adjacent durability badge.
  describe("the synced claim needs a cloud durability fact behind it", () => {
    it("keeps a negotiated @1.6 peer's omitted legs indeterminate", () => {
      // Negotiation distinguishes unknown @1.6 legs from a legacy peer.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: undefined,
          localProtection: undefined,
          durabilityLegsNegotiated: true,
        }),
      ).toBe("connected");
    });

    it("still claims synced for a genuinely pre-@1.6 peer", () => {
      expect(deriveEpicSyncPillState(HEALTHY_INPUTS)).toBe("synced");
    });

    it("does not claim synced when a pre-@1.6 peer STATES a non-cloud durability", () => {
      // @1.4 and @1.5 omit durability for cloud storage and cannot report
      // protection. A stated value proves neither cloud nor local safety.
      for (const durability of [
        "local",
        "promoting",
        "paused",
        "offline",
      ] as const) {
        expect(
          deriveEpicSyncPillState({ ...HEALTHY_INPUTS, durability }),
          durability,
        ).toBe("connected");
      }
    });

    it("does not claim synced while an epic is still promoting", () => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "promoting",
          localProtection: "armed",
        }),
      ).toBe("storedLocally");
    });

    it("does not claim saved-on-device when a NEGOTIATED peer omits the protection key", () => {
      // An omitted @1.6 protection key leaves disk persistence unknown.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "local",
          localProtection: undefined,
          durabilityLegsNegotiated: true,
        }),
      ).toBe("connected");
    });

    it("does not claim saved-on-device while protection is UNAVAILABLE", () => {
      // A connected local room can lose edits even on graceful exit.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "local",
          localProtection: "unavailable",
        }),
      ).toBe("unprotected");
    });

    it("claims nothing on a local epic whose protection is UNKNOWN", () => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "local",
          localProtection: "unknown",
        }),
      ).toBe("connected");
    });

    it("does not claim synced when the host says durability is unknown", () => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "unknown",
          localProtection: "unknown",
        }),
      ).toBe("connected");
    });

    it("does not claim synced on an absent durability key alone", () => {
      // An omitted @1.6 durability key leaves cloud storage unknown.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: undefined,
          localProtection: "unknown",
        }),
      ).toBe("connected");
    });

    it("claims synced only on the POSITIVE cloud member, never on an absence", () => {
      // Even `armed` needs explicit cloud durability to claim sync.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "cloud",
          localProtection: "armed",
        }),
      ).toBe("synced");
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: undefined,
          localProtection: "armed",
        }),
      ).not.toBe("synced");
    });
  });

  // ── `s5-unarmed-session`, rendering half ────────────────────────────────
  describe("an unprotected session may not read as offline-but-saved", () => {
    it("warns when the cloud is down and there is no local WAL", () => {
      // A pending label would imply the work was held somewhere.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          cloudSyncStatus: "disconnected",
          hostDirtyState: "dirty",
          durability: undefined,
          localProtection: "unavailable",
        }),
      ).toBe("unprotected");
    });

    it("warns over pending work for a LOCAL-homed session with no WAL, even while its local room reads connected", () => {
      // A local room can report connected with no cloud target or WAL.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          hostDirtyState: "dirty",
          durability: "local",
          localProtection: "unavailable",
          durabilityLegsNegotiated: true,
        }),
      ).toBe("unprotected");
      // The armed WAL keeps the same pending work.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          hostDirtyState: "dirty",
          durability: "local",
          localProtection: "armed",
          durabilityLegsNegotiated: true,
        }),
      ).toBe("hostPending");
    });

    it("stays quiet about protection while the cloud IS connected", () => {
      // The work is reaching the cloud, so the pill has nothing alarming to
      // say; the durability badge carries the protection warning instead.
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: undefined,
          localProtection: "unavailable",
        }),
      ).toBe("connected");
    });
  });
});

// The ninth leg - `s5-mirror-first-serving`.
// The host can show a WAL copy before reconciliation. A healthy link and
// empty queue cannot establish that the displayed copy is current.
describe("cloud freshness gates the synced claim", () => {
  // This cloud-durable baseline reads synced without a freshness statement.
  const CLOUD_DURABLE_ARMED: EpicSyncPillInputs = {
    ...HEALTHY_INPUTS,
    durability: "cloud",
    localProtection: "armed",
    cloudFreshness: undefined,
  };

  it("still claims synced when the host states the document is current", () => {
    expect(
      deriveEpicSyncPillState({
        ...CLOUD_DURABLE_ARMED,
        cloudFreshness: {
          kind: "lastCloudSyncAt",
          reconciledAtEpochMs: 1_700_000_000_000,
          state: "current",
        },
      }),
    ).toBe("synced");
  });

  it("keeps its exact pre-@1.6 answer when the host says nothing about freshness", () => {
    // Older peers cannot send freshness. Hosts also omit it when inapplicable.
    expect(deriveEpicSyncPillState(CLOUD_DURABLE_ARMED)).toBe("synced");
  });

  it("keeps an unknown pool command visible without claiming saving or synced", () => {
    const pool: EpicSyncPillInputs = {
      ...CLOUD_DURABLE_ARMED,
      servedByPool: true,
      hostDirtyState: "unknown",
      writeCommands: UNKNOWN_OUTCOME_SUMMARY,
    };

    expect(deriveEpicWriteCommandAlert(pool.writeCommands)).toBe(
      "outcomeUnknown",
    );
    expect(deriveEpicSyncPillState(pool)).toBe("connected");
    expect(
      deriveEpicSyncPillState({ ...pool, hasPendingPoolCommentWrite: true }),
    ).toBe("syncing");
  });

  it("claims saving for a pool command of unknown outcome whose retry is under way", () => {
    expect(
      deriveEpicSyncPillState({
        ...CLOUD_DURABLE_ARMED,
        servedByPool: true,
        hostDirtyState: "unknown",
        writeCommands: { ...UNKNOWN_OUTCOME_SUMMARY, pendingCount: 1 },
      }),
    ).toBe("syncing");
  });

  it.each([
    { state: "local-copy" as const },
    { state: "syncing" as const },
    { state: "stale" as const },
  ])(
    "refuses the synced claim over a document the host calls $state",
    ({ state }) => {
      const result = deriveEpicSyncPillState({
        ...CLOUD_DURABLE_ARMED,
        cloudFreshness: { kind: "freshnessUnknown", state },
      });
      // Work is safe in the cloud. The badge reports document staleness.
      expect(result).toBe("connected");
    },
  );

  it("refuses it for a TIMESTAMPED non-current document too, so the stamp is not mistaken for currency", () => {
    // A timestamp proves a past reconciliation, not current freshness.
    expect(
      deriveEpicSyncPillState({
        ...CLOUD_DURABLE_ARMED,
        cloudFreshness: {
          kind: "lastCloudSyncAt",
          reconciledAtEpochMs: 1_700_000_000_000,
          state: "stale",
        },
      }),
    ).toBe("connected");
  });
});

describe("artifact sync gates the synced claim", () => {
  it.each([
    { artifactSync: undefined, expected: "synced" },
    {
      artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
      expected: "synced",
    },
    {
      artifactSync: { rooms: "retrying", waitingNewArtifacts: 0 },
      expected: "hostPending",
    },
    {
      artifactSync: { rooms: "stopped", waitingNewArtifacts: 0 },
      expected: "hostPending",
    },
    {
      artifactSync: { rooms: "current", waitingNewArtifacts: 1 },
      expected: "hostPending",
    },
  ] as const)(
    "derives $expected for $artifactSync",
    ({ artifactSync, expected }) => {
      expect(
        deriveEpicSyncPillState({
          ...HEALTHY_INPUTS,
          durability: "cloud",
          localProtection: "armed",
          artifactSync,
        }),
      ).toBe(expected);
    },
  );
});
