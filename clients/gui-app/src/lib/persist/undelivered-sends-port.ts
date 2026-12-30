import {
  markSandboxCreate,
  recordLandingWrite,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  undeliveredSendStoreOf,
  type UndeliveredSendWrite,
  type UndeliveredSendWriteOutcome,
  type UndeliveredSendsRequest,
  type UndeliveredSendsResponse,
} from "@traycer-clients/shared/undelivered-sends-operations";

import {
  pendingLandingReturnPreparedSchema,
  pendingLandingReturnFinishSchema,
  pendingLandingSourceRemoveResultSchema,
  pendingLandingSourceRetireResultSchema,
  pendingLandingConfirmExistingResultSchema,
  type PendingLandingConfirmExistingRequest,
  type PendingLandingConfirmExistingResult,
  type PendingLandingSourceRetireRequest,
  pendingLandingConfirmSourceResultSchema,
  pendingLandingDriverProofResultSchema,
  pendingLandingDriverClaimResultSchema,
  pendingLandingDriverReceiptResultSchema,
  pendingLandingDriverOutcomeResultSchema,
  pendingLandingDriverObservationResultSchema,
  type PendingLandingDriverObservationResult,
  type PendingLandingDriverClaimResult,
  type PendingLandingDriverReceiptResult,
  type PendingLandingDriverOutcomeResult,
  type PendingLandingDriverProofResult,
  type PendingLandingConfirmSourceResult,
  type PendingLandingReturnRequest,
  type PendingLandingPrepareCommand,
  type PendingLandingSourceRemoveRequest,
  type PendingLandingSourceRemoveResult,
  type PendingLandingReturnPrepared,
  type PendingLandingReturnSync,
  type PendingLandingReturnFinish,
} from "@traycer-clients/shared/pending-landing-return-operations";

/**
 * The desktop main process's store of messages sent before they were
 * delivered (`window.runnerHost.undeliveredSends`). Every call is
 * synchronous. A write answered `written` is on disk; after an `undecided`
 * answer, a value read back is not proof that it was saved.
 */
export interface UndeliveredSendsBridge {
  call(request: UndeliveredSendsRequest): UndeliveredSendsResponse;
  onChange(handler: (keys: readonly string[]) => void): {
    dispose(): void;
  };
  prepareLandingReturn?(
    request: PendingLandingPrepareCommand,
  ): Promise<unknown>;
  finishLandingReturn?(request: PendingLandingReturnSync): unknown;
}

export interface PendingLandingReturnPort {
  readonly prepare: (
    request: PendingLandingReturnRequest,
  ) => Promise<PendingLandingReturnPrepared>;
  readonly finish: (
    request: PendingLandingReturnSync,
  ) => PendingLandingReturnFinish | "cancelled";
  readonly removeSource: (
    request: PendingLandingSourceRemoveRequest,
  ) => Promise<PendingLandingSourceRemoveResult>;
  readonly retireSource: (
    request: PendingLandingSourceRetireRequest,
  ) => Promise<boolean>;
  /** A reply main could not give, or this window could not read, may still have been written. */
  readonly confirmExisting: (
    request: PendingLandingConfirmExistingRequest,
  ) => Promise<PendingLandingConfirmExistingResult>;
  readonly sourceCurrent: (pendingId: string, token: string) => boolean;
  readonly sourceRetired: (
    request: Extract<PendingLandingReturnSync, { kind: "source-retired" }>,
  ) => boolean;
  readonly unclaimedSourceAbsent: (
    request: Extract<
      PendingLandingReturnSync,
      { kind: "unclaimed-source-absence" }
    >,
  ) => boolean;
  readonly confirmSource: (
    request: Extract<PendingLandingReturnSync, { kind: "confirm-source" }>,
  ) => PendingLandingConfirmSourceResult;
  readonly prepareDriver: (
    request: Extract<PendingLandingReturnSync, { kind: "prepare-driver" }>,
  ) => PendingLandingDriverProofResult;
  readonly checkDriver: (pendingId: string, token: string) => boolean;
  readonly claimDriver: (
    pendingId: string,
    token: string,
    claimedRaw: string,
  ) => PendingLandingDriverClaimResult;
  readonly observeDriver: (
    pendingId: string,
    token: string,
    strict: boolean,
  ) => PendingLandingDriverObservationResult;
  readonly presenceDriver: (
    pendingId: string,
    token: string,
    sandboxId: string,
    rowSeen: boolean,
  ) => PendingLandingDriverOutcomeResult;
  readonly recordDriverReceipt: (
    pendingId: string,
    token: string,
  ) => PendingLandingDriverReceiptResult;
  readonly refuseDriver: (
    pendingId: string,
    token: string,
  ) => PendingLandingDriverOutcomeResult;
  readonly markDriverUncertain: (
    pendingId: string,
    token: string,
  ) => PendingLandingDriverOutcomeResult;
  readonly markDriverWakeFailed: (
    pendingId: string,
    token: string,
    failureCode: string | null,
  ) => PendingLandingDriverOutcomeResult;
  readonly retryDriver: (
    pendingId: string,
    token: string,
    requestId: string,
  ) => PendingLandingDriverOutcomeResult;
  readonly returnDriver: (
    pendingId: string,
    token: string,
    reason: "cancel" | "sandbox-ended" | "task-deleted",
    returnedRaw: string,
  ) => PendingLandingDriverOutcomeResult;
  readonly stopDriver: (
    pendingId: string,
    token: string,
  ) => PendingLandingDriverOutcomeResult;
}

/** Capture the exact main bridge that proved it can remove a staged source. */
export function captureDesktopStagedLandingRemovalCapability():
  | (() => boolean)
  | null {
  const current = bridge;
  if (
    current?.prepareLandingReturn === undefined ||
    current.finishLandingReturn === undefined
  )
    return null;
  try {
    if (
      current.finishLandingReturn({ kind: "source-removal-capability" }) !==
        "source-removal-v1" ||
      bridge !== current
    )
      return null;
    return () => bridge === current;
  } catch {
    return null;
  }
}

/** Older desktop bridges hold this recovery until the main proof is available. */
export function desktopPendingLandingReturn(): PendingLandingReturnPort | null {
  const current = bridge;
  if (
    current?.prepareLandingReturn === undefined ||
    current.finishLandingReturn === undefined
  )
    return null;
  const prepare = current.prepareLandingReturn.bind(current);
  const finish = current.finishLandingReturn.bind(current);
  return {
    async prepare(request) {
      try {
        const result = pendingLandingReturnPreparedSchema.safeParse(
          await prepare(request),
        );
        return result.success ? result.data : { kind: "held" };
      } catch {
        return { kind: "held" };
      }
    },
    async confirmExisting(request) {
      if (bridge !== current) return { kind: "held" };
      try {
        const result = pendingLandingConfirmExistingResultSchema.safeParse(
          await prepare(request),
        );
        return result.success && bridge === current
          ? result.data
          : { kind: "uncertain" };
      } catch {
        return { kind: "uncertain" };
      }
    },
    async retireSource(request) {
      try {
        if (bridge !== current) return false;
        markSandboxCreate(request.pendingId, "retireIpc");
        const result = pendingLandingSourceRetireResultSchema.safeParse(
          await prepare(request),
        );
        markSandboxCreate(request.pendingId, "retireReturned");
        if (result.success && result.data.kind === "source-retired")
          recordLandingWrite(request.pendingId, "retire", result.data.timing);
        return (
          bridge === current &&
          result.success &&
          result.data.kind === "source-retired"
        );
      } catch {
        return false;
      }
    },
    sourceCurrent(pendingId, token) {
      try {
        return (
          bridge === current &&
          finish({ kind: "source-current", pendingId, token }) ===
            "source-current" &&
          bridge === current
        );
      } catch {
        return false;
      }
    },
    sourceRetired(request) {
      try {
        return (
          bridge === current &&
          finish(request) === "source-retired" &&
          bridge === current
        );
      } catch {
        return false;
      }
    },
    unclaimedSourceAbsent(request) {
      try {
        return (
          bridge === current &&
          finish(request) === "source-absent" &&
          bridge === current
        );
      } catch {
        return false;
      }
    },
    prepareDriver(request) {
      try {
        if (bridge !== current) return { kind: "held" };
        const result = pendingLandingDriverProofResultSchema.safeParse(
          finish(request),
        );
        if (!result.success) return { kind: "held" };
        if (bridge !== current) {
          if (result.data.kind === "driver-ready") {
            try {
              finish({
                kind: "cancel",
                pendingId: request.pendingId,
                token: result.data.token,
              });
            } catch {
              /* The old document owns the slot. */
            }
          }
          return { kind: "held" };
        }
        return result.data;
      } catch {
        return { kind: "held" };
      }
    },
    checkDriver(pendingId, token) {
      try {
        return (
          bridge === current &&
          finish({ kind: "check-driver", pendingId, token }) ===
            "driver-current" &&
          bridge === current
        );
      } catch {
        return false;
      }
    },
    recordDriverReceipt(pendingId, token) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverReceiptResultSchema.safeParse(
          finish({ kind: "record-driver-receipt", pendingId, token }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    refuseDriver(pendingId, token) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({ kind: "refuse-driver", pendingId, token }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    markDriverUncertain(pendingId, token) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({ kind: "uncertain-driver", pendingId, token }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    markDriverWakeFailed(pendingId, token, failureCode) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({ kind: "wake-failed-driver", pendingId, token, failureCode }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    retryDriver(pendingId, token, requestId) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({ kind: "retry-driver", pendingId, token, requestId }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    returnDriver(pendingId, token, reason, returnedRaw) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({
            kind: "return-driver",
            pendingId,
            token,
            reason,
            returnedRaw,
          }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    stopDriver(pendingId, token) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({ kind: "stop-driver", pendingId, token }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    observeDriver(pendingId, token, strict) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverObservationResultSchema.safeParse(
          finish({
            kind: "observe-driver",
            pendingId,
            token,
            ...(strict ? { strict: true as const } : {}),
          }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    presenceDriver(pendingId, token, sandboxId, rowSeen) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverOutcomeResultSchema.safeParse(
          finish({
            kind: "presence-driver",
            pendingId,
            token,
            sandboxId,
            rowSeen,
          }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    claimDriver(pendingId, token, claimedRaw) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingDriverClaimResultSchema.safeParse(
          finish({ kind: "claim-driver", pendingId, token, claimedRaw }),
        );
        return bridge === current && result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
    confirmSource(request) {
      try {
        if (bridge !== current) return "held";
        const result = pendingLandingConfirmSourceResultSchema.safeParse(
          finish(request),
        );
        if (!result.success) return "uncertain";
        if (bridge !== current) {
          if (typeof result.data !== "string") {
            try {
              finish({
                kind: "cancel",
                pendingId: request.pendingId,
                token: result.data.token,
              });
            } catch {
              /* The old document owns the slot. */
            }
          }
          return "uncertain";
        }
        return result.data;
      } catch {
        return "uncertain";
      }
    },
    async removeSource(request) {
      try {
        if (bridge !== current) return { kind: "held" };
        markSandboxCreate(request.pendingId, "removeIpc");
        const result = pendingLandingSourceRemoveResultSchema.safeParse(
          await prepare(request),
        );
        markSandboxCreate(request.pendingId, "removeReturned");
        if (result.success && result.data.kind === "source-removed")
          recordLandingWrite(request.pendingId, "remove", result.data.timing);
        if (!result.success) return { kind: "held" };
        if (bridge !== current) {
          if (result.data.kind === "source-removed") {
            try {
              finish({
                kind: "cancel",
                pendingId: request.pendingId,
                token: result.data.token,
              });
            } catch {
              /* The old document owns the slot. */
            }
          }
          return { kind: "held" };
        }
        return result.data;
      } catch {
        return { kind: "held" };
      }
    },
    finish(request) {
      try {
        const result = pendingLandingReturnFinishSchema.safeParse(
          finish(request),
        );
        return result.success ? result.data : "uncertain";
      } catch {
        return "uncertain";
      }
    },
  };
}

/** Main cannot serve the store, or did not save the change. */
export class UndeliveredSendsUnavailableError extends Error {
  constructor(reason: string) {
    super(`undelivered sends unavailable: ${reason}`);
    this.name = "UndeliveredSendsUnavailableError";
  }
}

/**
 * Main did not prove the change saved. When it kept the change in place, it
 * serves the change and tells every window; otherwise it puts back what
 * windows were last told before it serves anything. Either way nothing is
 * built on it, and a value read back is no proof.
 */
export class UndeliveredSendsUndecidedError extends UndeliveredSendsUnavailableError {
  constructor(reason: string) {
    super(reason);
    this.name = "UndeliveredSendsUndecidedError";
  }
}

let bridge: UndeliveredSendsBridge | null = null;
const loadedStores = new Set<string>();
const changeListeners = new Set<(keys: readonly string[]) => void>();
const reloadListeners = new Set<(name: string) => void>();
/**
 * Serve the three stores from main in this window. The desktop entry calls
 * it before the app loads, after the sends an earlier build kept in Local
 * Storage were offered to main (`importLegacySends`).
 */
export function installDesktopUndeliveredSends(
  next: UndeliveredSendsBridge,
): void {
  bridge = next;
  next.onChange((keys) => {
    for (const listener of changeListeners) listener(keys);
  });
}

/** Whether this window keeps the undelivered sends in main (the desktop). */
export function desktopUndeliveredSends(): boolean {
  return bridge !== null;
}

function requireBridge(): UndeliveredSendsBridge {
  if (bridge === null) {
    throw new Error("undelivered sends are kept in Local Storage here");
  }
  return bridge;
}

function unavailable(
  answer: UndeliveredSendsResponse,
): UndeliveredSendsUnavailableError {
  if (answer.kind === "undecided")
    return new UndeliveredSendsUndecidedError(answer.reason);
  return new UndeliveredSendsUnavailableError(
    answer.kind === "unavailable" ? answer.reason : `answered ${answer.kind}`,
  );
}

export interface UndeliveredSendsListing {
  /** The clear revision these entries were read under. */
  readonly revision: number;
  readonly entries: Readonly<Record<string, string>>;
}

/** A store's header and records. Throws while main cannot serve it. */
export function listUndeliveredSends(name: string): UndeliveredSendsListing {
  const store = undeliveredSendStoreOf(name);
  if (store !== name) throw new Error(`not an undelivered send store: ${name}`);
  const answer = requireBridge().call({ kind: "list", name: store });
  if (answer.kind !== "list") throw unavailable(answer);
  return answer;
}

/** One key's live text. Throws while main cannot serve it. */
export function readUndeliveredSend(key: string): string | null {
  return readUndeliveredSendAt(key).value;
}

/** One key's live text and the clear revision it was read under. */
export function readUndeliveredSendAt(key: string): {
  readonly value: string | null;
  readonly revision: number;
} {
  const answer = requireBridge().call({ kind: "get", key });
  if (answer.kind !== "value") throw unavailable(answer);
  return answer;
}

export type UndeliveredSendsWriteResult =
  | {
      readonly kind: "written";
      readonly revision: number;
      readonly outcomes: readonly UndeliveredSendWriteOutcome[];
    }
  /** Begun under a clear main has since accepted: nothing changed. */
  | { readonly kind: "fenced" };

/** Apply `writes` in main. Throws when main did not save them. */
export function writeUndeliveredSends(
  writes: readonly UndeliveredSendWrite[],
  clearRevision: number,
): UndeliveredSendsWriteResult {
  const answer = requireBridge().call({
    kind: "write",
    clearRevision,
    writes: [...writes],
  });
  if (answer.kind === "written") return answer;
  if (answer.kind === "fenced") return { kind: "fenced" };
  throw unavailable(answer);
}

/** Keys of the sends another window, a clear or a recovery changed. */
export function onUndeliveredSendsChange(
  listener: (keys: readonly string[]) => void,
): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * A store's memory no longer matches main: a write of its was refused,
 * fenced or not saved. Its listener loads it again from main.
 */
export function requestUndeliveredSendsReload(name: string): void {
  queueMicrotask(() => {
    for (const listener of reloadListeners) listener(name);
  });
}

export function onUndeliveredSendsReload(
  listener: (name: string) => void,
): () => void {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}

/** The store has read its records from main this session. */
export function markUndeliveredSendsLoaded(name: string): void {
  loadedStores.add(name);
}

/**
 * Throws while this window's copy of the store has not been read from main:
 * an image root source reports "unknown" then, so cleanup holds.
 */
export function requireUndeliveredSendsLoaded(name: string): void {
  if (bridge !== null && !loadedStores.has(name)) {
    throw new UndeliveredSendsUnavailableError(`${name} is not loaded`);
  }
}

/** Forget the bridge; for tests that model a fresh window. */
export function resetUndeliveredSendsForTests(): void {
  bridge = null;
  loadedStores.clear();
  changeListeners.clear();
  reloadListeners.clear();
}
