import type { PendingLandingWakeChange } from "@traycer-clients/shared/pending-landing-return-operations";
import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  currentDesktopClearRevision,
  desktopWriteAdmission,
} from "@/lib/persist/preference-storage";
import {
  captureDesktopStagedLandingRemovalCapability,
  desktopPendingLandingReturn,
  readUndeliveredSendAt,
  type PendingLandingReturnPort,
} from "@/lib/persist/undelivered-sends-port";
import { captureRecordedReturnAuthority } from "@/lib/sandboxes/pending-landing-return-client";
import { capturePendingSandboxSendReservation } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  readStagedSandbox,
  stagedSandboxRecordMatches,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSandboxSendRecordMatches,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/** Why a marked record goes back: a Cancel, its claimed sandbox ended, or its task was deleted. */
export type MarkedReturnReason = "cancel" | "sandbox-ended" | "task-deleted";

/** A Cancel returns an unclaimed record, an ended sandbox a claim, a deleted task either. */
function returnProofState(
  reason: MarkedReturnReason,
  proved: "unclaimed" | "claimed",
): "unclaimed" | "claimed" {
  if (reason === "cancel") return "unclaimed";
  if (reason === "sandbox-ended") return "claimed";
  return proved;
}

/** One main-proved snapshot. Writes consume it; every subsequent action needs a fresh proof. */
interface MarkedPendingDriverProof {
  readonly state: "unclaimed" | "claimed";
  readonly raw: string;
  readonly current: () => boolean;
  readonly claim: (claimedRaw: string) => "claimed" | "held" | "uncertain";
  readonly observe: () =>
    | { readonly kind: "observed"; readonly raw: string }
    | "held"
    | "uncertain";
  /** Only after the host accepted this proof's exact claimed request. */
  readonly receipt: () => "recorded" | "held" | "uncertain";
  /** Only after the host definitely refused this proof's exact claimed request. */
  readonly refuse: () => "recorded" | "held" | "uncertain";
  /** Only after this proof's claimed request failed or its receipt was not recorded. */
  readonly uncertain: () => "recorded" | "held" | "uncertain";
  /** Only for the person's Retry `requestId` of this proof's uncertain claim. */
  readonly retry: (requestId: string) => "recorded" | "held" | "uncertain";
  readonly updateWake: (
    change: PendingLandingWakeChange,
  ) => "recorded" | "held" | "uncertain";
  /** Only after the wake this proof's claim asked for was refused. */
  readonly wakeFailed: (
    failureCode: string | null,
  ) => "recorded" | "held" | "uncertain";
  /**
   * Record this record's give-back intent: a Cancel of a record proved for its
   * return, or a claim whose sandbox the authoritative row says ended.
   */
  readonly returnIntent: (
    reason: MarkedReturnReason,
    returnedRaw: string,
  ) => "recorded" | "held" | "uncertain";
  /** The person's Stop of this unclaimed record's sandbox: its durable intent. */
  readonly stop: () => "recorded" | "held" | "uncertain";
  /**
   * An observation boundary main stamps: `strict` (a dispatch-phase wake)
   * strictly after the last, otherwise the legacy stage-run boundary, which
   * keeps the last one within its millisecond and holds a clock gone back.
   */
  readonly boundary: (
    strict: boolean,
  ) =>
    | { readonly kind: "observed"; readonly raw: string }
    | "held"
    | "uncertain";
  /** The created sandbox a stage run names, and whether a list read showed it. */
  readonly presence: (
    sandboxId: string,
    rowSeen: boolean,
  ) => "recorded" | "held" | "uncertain";
  readonly release: () => void;
}

/**
 * The proof that may claim and issue: its `current` is the issue fence's, under
 * the caller's reservation and live client.
 */
export interface MarkedIssueProof {
  readonly state: "unclaimed" | "claimed";
  readonly raw: string;
  readonly current: () => boolean;
  readonly claim: MarkedPendingDriverProof["claim"];
  readonly observe: MarkedPendingDriverProof["observe"];
  readonly release: () => void;
}

/**
 * The proof that records what already happened, under the reservation alone.
 * It can neither claim nor observe, and its check is not an issue fence.
 */
export interface MarkedRecordProof {
  readonly state: "unclaimed" | "claimed";
  readonly raw: string;
  /** For kernel facts only; never an issue fence. */
  readonly proved: () => boolean;
  readonly receipt: MarkedPendingDriverProof["receipt"];
  readonly refuse: MarkedPendingDriverProof["refuse"];
  readonly uncertain: MarkedPendingDriverProof["uncertain"];
  readonly retry: MarkedPendingDriverProof["retry"];
  readonly updateWake: MarkedPendingDriverProof["updateWake"];
  readonly wakeFailed: MarkedPendingDriverProof["wakeFailed"];
  readonly returnIntent: MarkedPendingDriverProof["returnIntent"];
  readonly stop: MarkedPendingDriverProof["stop"];
  readonly release: () => void;
}

/** Capture a proof that may claim or issue, under `operationCurrent`. */
export function captureMarkedIssueProof(
  send: PendingSandboxSend,
  operationCurrent: () => boolean,
): MarkedIssueProof | null {
  const proof = captureMarkedPendingDriverProof(send, operationCurrent, false);
  if (proof === null) return null;
  const { state, raw, current, claim, observe, release } = proof;
  return { state, raw, current, claim, observe, release };
}

/**
 * Capture a proof that only records, under `recordCurrent`. `unissued`
 * proves an unclaimed record for writes that never claim: its stage may have failed.
 */
export function captureMarkedRecordProof(
  send: PendingSandboxSend,
  recordCurrent: () => boolean,
  unissued: boolean,
): MarkedRecordProof | null {
  const proof = captureMarkedPendingDriverProof(send, recordCurrent, unissued);
  if (proof === null) return null;
  const {
    state,
    raw,
    current,
    receipt,
    refuse,
    uncertain,
    retry,
    updateWake,
    wakeFailed,
    returnIntent,
    stop,
    release,
  } = proof;
  return {
    state,
    raw,
    proved: current,
    receipt,
    refuse,
    uncertain,
    retry,
    updateWake,
    wakeFailed,
    returnIntent,
    stop,
    release,
  };
}

/**
 * The proof a stage run or wake writes its boundary and presence under, with
 * the reservation alone: an unclaimed record is proved unissued (its stage
 * may have failed), a claimed one as claimed. It neither claims nor issues.
 */
export interface MarkedStageProof {
  readonly state: "unclaimed" | "claimed";
  readonly raw: string;
  /** For kernel facts only; never an issue fence. */
  readonly proved: () => boolean;
  readonly boundary: MarkedPendingDriverProof["boundary"];
  readonly presence: MarkedPendingDriverProof["presence"];
  readonly release: () => void;
}

export function captureMarkedStageProof(
  send: PendingSandboxSend,
  reservation: () => boolean,
): MarkedStageProof | null {
  const proof = captureMarkedPendingDriverProof(
    send,
    reservation,
    (send.dispatch ?? null) === null,
  );
  if (proof === null) return null;
  const { state, raw, current, boundary, presence, release } = proof;
  return { state, raw, proved: current, boundary, presence, release };
}

interface DriverAuthority {
  readonly accountId: string;
  readonly revision: number;
  readonly writeId: number;
  readonly port: PendingLandingReturnPort;
  readonly current: () => boolean;
}

/** The account, write admission, bridge and reservation a driver proof stays under. */
function captureDriverAuthority(
  send: PendingSandboxSend,
  operationCurrent: () => boolean,
): DriverAuthority | null {
  if (send.landingSource === undefined || send.userId === null) return null;
  const accountId = send.userId;
  const revision = send.landingSource.clearRevision;
  const admission = desktopWriteAdmission();
  const writeId = admission?.writeAdmissionId ?? admission?.admissionId;
  const bridgeCurrent = captureDesktopStagedLandingRemovalCapability();
  const port = desktopPendingLandingReturn();
  const reservation = capturePendingSandboxSendReservation(send.id);
  const accountCurrent = captureRecordedReturnAuthority(accountId, revision);
  if (
    admission?.accountId !== accountId ||
    !validWriteId(writeId) ||
    bridgeCurrent === null ||
    port === null ||
    reservation === null ||
    accountCurrent === null
  ) {
    logLandingSendStop("driver-proof-null", {
      pendingId: send.id,
      check: "authority",
      admissionForAccount: admission?.accountId === accountId,
      writeAdmission: validWriteId(writeId),
      removalCapability: bridgeCurrent !== null,
      returnPort: port !== null,
      reservation: reservation !== null,
      recordedAuthority: accountCurrent !== null,
    });
    return null;
  }
  const current = (): boolean => {
    const now = desktopWriteAdmission();
    return (
      operationCurrent() &&
      reservation() &&
      bridgeCurrent() &&
      accountCurrent() &&
      now?.accountId === accountId &&
      (now.writeAdmissionId ?? now.admissionId) === writeId &&
      currentDesktopClearRevision() === revision
    );
  };
  return { accountId, revision, writeId, port, current };
}

function validWriteId(writeId: number | undefined): writeId is number {
  return writeId !== undefined && Number.isSafeInteger(writeId) && writeId >= 1;
}

interface ProvedRecords {
  readonly surface: string;
  readonly stage: StagedSandbox | null;
  readonly raw: string;
  readonly stageRaw: string;
}

/** Main's stored record and stage, read back exactly as this window holds them. */
function readProvedRecords(
  send: PendingSandboxSend,
  revision: number,
  unissued: boolean,
): ProvedRecords | null {
  const surface = pendingSendSurfaceKey(send.id);
  const stage = readStagedSandbox(surface);
  // A stage that is gone is proved by its tombstone, and only for a return.
  if (stage === null && !unissued) return null;
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    send.id,
  );
  const stageKey = recordMapStorageKey(
    persistKey(STORE_KEYS.stagedSandboxSend),
    surface,
  );
  const pending = readUndeliveredSendAt(key);
  const storedStage = readUndeliveredSendAt(stageKey);
  // Main serves a removed stage as its tombstone; a key it never held cannot be proved gone.
  const stageGone = storedStage.value === UNDELIVERED_SEND_TOMBSTONE;
  if (
    pending.value === null ||
    pending.value === UNDELIVERED_SEND_TOMBSTONE ||
    storedStage.value === null ||
    stageGone !== (stage === null) ||
    pending.revision !== revision ||
    storedStage.revision !== revision ||
    !pendingSandboxSendRecordMatches(pending.value, send)
  ) {
    logLandingSendStop("driver-proof-null", {
      pendingId: send.id,
      check: "records",
      recordServed:
        pending.value !== null && pending.value !== UNDELIVERED_SEND_TOMBSTONE,
      stageServed: storedStage.value !== null,
      stageGoneAgrees: stageGone === (stage === null),
      recordRevision: pending.revision === revision,
      stageRevision: storedStage.revision === revision,
      recordMatches: pendingSandboxSendRecordMatches(pending.value, send),
    });
    return null;
  }
  if (stage !== null && !stagedSandboxRecordMatches(storedStage.value, stage)) {
    logLandingSendStop("driver-proof-null", {
      pendingId: send.id,
      check: "stage-differs",
    });
    return null;
  }
  return { surface, stage, raw: pending.value, stageRaw: storedStage.value };
}

/**
 * Capture only after the original exclusive reservation has hydrated both
 * records. `unissued` proves an unclaimed record for writes that never
 * claim: its stage may have failed.
 */
function captureMarkedPendingDriverProof(
  send: PendingSandboxSend,
  operationCurrent: () => boolean,
  unissued: boolean,
): MarkedPendingDriverProof | null {
  let cancel: (() => void) | null = null;
  try {
    const captured = captureDriverAuthority(send, operationCurrent);
    if (captured === null) return null;
    const { accountId, revision, writeId, port, current: authority } = captured;
    const records = readProvedRecords(send, revision, unissued);
    if (records === null) return null;
    const { surface, stage, raw, stageRaw } = records;
    const selectedStageRaw = JSON.stringify(stage);
    const selected = (): boolean =>
      usePendingSandboxSendStore.getState().sends[send.id] === send &&
      readStagedSandbox(surface) === stage &&
      pendingSandboxSendRecordMatches(raw, send) &&
      JSON.stringify(stage) === selectedStageRaw;
    if (!authority() || !selected()) {
      logLandingSendStop("driver-proof-null", {
        pendingId: send.id,
        check: "selection",
        authority: authority(),
      });
      return null;
    }
    const prepared = port.prepareDriver({
      kind: "prepare-driver",
      pendingId: send.id,
      accountId,
      clearRevision: revision,
      expectedRaw: raw,
      expectedStageRaw: stageRaw,
      writeAdmissionId: writeId,
      ...(unissued ? { unissued: true as const } : {}),
    });
    if (
      prepared.kind !== "driver-ready" ||
      (unissued && prepared.state !== "unclaimed")
    ) {
      if (prepared.kind === "driver-ready")
        port.finish({
          kind: "cancel",
          pendingId: send.id,
          token: prepared.token,
        });
      logLandingSendStop("driver-proof-null", {
        pendingId: send.id,
        check: "prepare-driver",
        answer: prepared.kind,
        unissued,
      });
      return null;
    }
    let token: string | null = prepared.token;
    const release = (): void => {
      const owned = token;
      token = null;
      if (owned !== null)
        port.finish({ kind: "cancel", pendingId: send.id, token: owned });
    };
    cancel = release;
    const current = (): boolean => {
      try {
        const owned = token;
        if (
          owned === null ||
          !authority() ||
          !selected() ||
          !port.checkDriver(send.id, owned)
        )
          return false;
        return token === owned && authority() && selected();
      } catch {
        return false;
      }
    };
    if (!current()) return null;
    const claim = (claimedRaw: string): "claimed" | "held" | "uncertain" => {
      if (
        prepared.state !== "unclaimed" ||
        unissued ||
        !current() ||
        token === null
      )
        return "held";
      const owned = token;
      token = null;
      try {
        const result = port.claimDriver(send.id, owned, claimedRaw);
        return result === "claimed" && !authority() ? "uncertain" : result;
      } finally {
        port.finish({ kind: "cancel", pendingId: send.id, token: owned });
      }
    };
    const observe = ():
      | { readonly kind: "observed"; readonly raw: string }
      | "held"
      | "uncertain" => {
      if (prepared.state !== "claimed" || !current() || token === null)
        return "held";
      const owned = token;
      token = null;
      try {
        const result = port.observeDriver(send.id, owned, false);
        return typeof result !== "string" && !authority()
          ? "uncertain"
          : result;
      } finally {
        port.finish({ kind: "cancel", pendingId: send.id, token: owned });
      }
    };
    // Each write consumes the token, as the receipt does.
    const record = (
      write: (owned: string) => "recorded" | "held" | "uncertain",
      state: "unclaimed" | "claimed",
    ): "recorded" | "held" | "uncertain" => {
      if (
        prepared.state !== state ||
        unissued !== (state === "unclaimed") ||
        !current() ||
        token === null
      )
        return "held";
      const owned = token;
      token = null;
      try {
        const result = write(owned);
        return result === "recorded" && !authority() ? "uncertain" : result;
      } finally {
        port.finish({ kind: "cancel", pendingId: send.id, token: owned });
      }
    };
    const receipt = (): "recorded" | "held" | "uncertain" =>
      record((owned) => port.recordDriverReceipt(send.id, owned), "claimed");
    const refuse = (): "recorded" | "held" | "uncertain" =>
      record((owned) => port.refuseDriver(send.id, owned), "claimed");
    const uncertain = (): "recorded" | "held" | "uncertain" =>
      record((owned) => port.markDriverUncertain(send.id, owned), "claimed");
    const retry = (requestId: string): "recorded" | "held" | "uncertain" =>
      record((owned) => port.retryDriver(send.id, owned, requestId), "claimed");
    const updateWake = (
      change: PendingLandingWakeChange,
    ): "recorded" | "held" | "uncertain" =>
      record(
        (owned) => port.updateDriverWake(send.id, owned, change),
        "claimed",
      );
    const wakeFailed = (
      failureCode: string | null,
    ): "recorded" | "held" | "uncertain" =>
      record(
        (owned) => port.markDriverWakeFailed(send.id, owned, failureCode),
        "claimed",
      );
    const returnIntent = (
      reason: MarkedReturnReason,
      returnedRaw: string,
    ): "recorded" | "held" | "uncertain" =>
      record(
        (owned) => port.returnDriver(send.id, owned, reason, returnedRaw),
        returnProofState(reason, prepared.state),
      );
    const stop = (): "recorded" | "held" | "uncertain" =>
      record((owned) => port.stopDriver(send.id, owned), "unclaimed");
    // Stage writes take a claimed proof or an unissued proof of an unclaimed record.
    const stageWrite = <T>(write: (owned: string) => T): T | "held" => {
      if (
        unissued !== (prepared.state === "unclaimed") ||
        !current() ||
        token === null
      )
        return "held";
      const owned = token;
      token = null;
      try {
        return write(owned);
      } finally {
        port.finish({ kind: "cancel", pendingId: send.id, token: owned });
      }
    };
    const boundary = (
      strict: boolean,
    ):
      | { readonly kind: "observed"; readonly raw: string }
      | "held"
      | "uncertain" => {
      const result = stageWrite((owned) =>
        port.observeDriver(send.id, owned, strict),
      );
      return typeof result !== "string" && !authority() ? "uncertain" : result;
    };
    const presence = (
      sandboxId: string,
      rowSeen: boolean,
    ): "recorded" | "held" | "uncertain" => {
      const result = stageWrite((owned) =>
        port.presenceDriver(send.id, owned, sandboxId, rowSeen),
      );
      return result === "recorded" && !authority() ? "uncertain" : result;
    };
    cancel = null;
    return {
      state: prepared.state,
      raw,
      current,
      claim,
      observe,
      receipt,
      refuse,
      uncertain,
      retry,
      updateWake,
      wakeFailed,
      returnIntent,
      stop,
      boundary,
      presence,
      release,
    };
  } catch {
    return null;
  } finally {
    cancel?.();
  }
}
