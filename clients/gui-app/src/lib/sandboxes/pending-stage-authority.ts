import {
  logLandingSendStop,
  type LandingSendStopFields,
} from "@/lib/sandboxes/landing-send-log";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { readUndeliveredSendAt } from "@/lib/persist/undelivered-sends-port";
import { captureMarkedStageProof } from "@/lib/sandboxes/marked-pending-driver-proof";
import { pendingDispatchInFlight } from "@/lib/sandboxes/pending-sandbox-dispatch";
import type { PendingSandboxObservation } from "@/lib/sandboxes/pending-sandbox-observation";
import { capturePendingSandboxSendReservation } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  PENDING_SEND_SURFACE_PREFIX,
  readStagedSandbox,
  type StagedSandboxFailure,
} from "@/stores/composer/staged-sandbox-store";
import {
  holdPendingSandboxStageObservation as holdLegacyStageObservation,
  markedPendingSendFacts,
  markPendingSandboxStageRowSeen as markLegacyStageRowSeen,
  pendingSandboxStageObservation,
  pendingSandboxStageRunAllowed as legacyStageRunAllowed,
  readPendingSandboxSend,
  recordPendingSandboxStageCreated as recordLegacyStageCreated,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

export { pendingSandboxStageObservation };

/**
 * The stage runner's hooks into its pending send. A legacy send goes to the
 * store exactly as before. A marked send's record is written only by main:
 * the boundary and presence a stage run records go through a fresh stage
 * proof under the send's reservation, and the run is gated on the record
 * main serves.
 */
function markedSendFor(surfaceKey: string): PendingSandboxSend | null {
  if (!surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)) return null;
  const send = readPendingSandboxSend(
    surfaceKey.slice(PENDING_SEND_SURFACE_PREFIX.length),
  );
  return send !== null && Object.hasOwn(send, "landingSource") ? send : null;
}

/** The pending stage owns a pre-dispatch repeat. A refused or stale stage
 * write cannot authorize a verb, even if memory shows the spent press. */
export function markedStageWakeRepeatSaved(
  surfaceKey: string,
  failure: StagedSandboxFailure,
): boolean {
  if (!surfaceKey.startsWith(PENDING_SEND_SURFACE_PREFIX)) return true;
  const send = readPendingSandboxSend(
    surfaceKey.slice(PENDING_SEND_SURFACE_PREFIX.length),
  );
  if (send === null) return false;
  if (!Object.hasOwn(send, "landingSource")) return true;
  if (
    failure.kind !== "unconfirmed" ||
    !failure.resent ||
    readStagedSandbox(surfaceKey)?.failure !== failure ||
    send.returnRequested !== undefined ||
    send.stopRequested ||
    !send.epicConfirmed ||
    send.dispatch !== null ||
    send.delivery !== null ||
    pendingDispatchInFlight(send.id)
  )
    return false;
  return unclaimedStageProved(send);
}

function unclaimedStageProved(send: PendingSandboxSend): boolean {
  const reservation = capturePendingSandboxSendReservation(send.id);
  if (reservation === null) return false;
  const proof = captureMarkedStageProof(send, reservation);
  if (proof === null) return false;
  try {
    return proof.state === "unclaimed" && proof.proved();
  } finally {
    proof.release();
  }
}

/** The kernel's stage-run decision for a marked send, on the record main serves. */
function markedStagePlan(
  send: PendingSandboxSend,
  surfaceKey: string,
  clientReady: boolean,
): PendingSendTransition {
  const stage = readStagedSandbox(surfaceKey);
  return transitionPendingSend(
    pendingSendState(send, "none"),
    "observe",
    markedPendingSendFacts(
      send.id,
      {
        ...UNKNOWN_PENDING_SEND_FACTS,
        observation: { kind: "intent" },
        clientReady,
        stageStatus: stage?.phase ?? "missing",
      },
      "served",
    ),
  );
}

export function pendingSandboxStageRunAllowed(surfaceKey: string): boolean {
  const send = markedSendFor(surfaceKey);
  if (send === null) return legacyStageRunAllowed(surfaceKey);
  if (send.returnRequested !== undefined) return false;
  return markedStagePlan(send, surfaceKey, true).effects.includes("run-stage");
}

/**
 * A marked send's wake or create boundary, written by main strictly after
 * the last one, as the legacy `holdObservation` writes its own: only for a
 * decision that asks for a wake, a stage run, a dispatch or a Retry.
 */
export function holdMarkedPendingObservation(
  send: PendingSandboxSend,
  plan: PendingSendTransition,
): number | null {
  if (
    !plan.effects.some(
      (effect) =>
        effect === "wake" ||
        effect === "run-stage" ||
        effect === "dispatch" ||
        effect === "retry",
    )
  )
    return null;
  return holdMarkedBoundary(send, false);
}

/**
 * The dispatch-phase wake's boundary, strictly after the last, for a caller
 * whose own decision asked for the wake: the person's Retry of a resting
 * claim, after main recorded that Retry.
 */
export function holdMarkedWakeBoundary(
  send: PendingSandboxSend,
): number | null {
  return holdMarkedBoundary(send, true);
}

/** Log a boundary main did not write, and answer none. */
function boundaryHeld(pendingId: string, fields: LandingSendStopFields): null {
  logLandingSendStop("boundary-held", { pendingId, ...fields });
  return null;
}

function holdMarkedBoundary(
  send: PendingSandboxSend,
  strict: boolean,
): number | null {
  try {
    if (send.returnRequested !== undefined || pendingDispatchInFlight(send.id))
      return boundaryHeld(send.id, { check: "returning-or-dispatching" });
    const facts = markedPendingSendFacts(
      send.id,
      UNKNOWN_PENDING_SEND_FACTS,
      "served",
    );
    if (!facts.current || !facts.accountActive || !facts.owns)
      return boundaryHeld(send.id, {
        check: "facts",
        current: facts.current,
        accountActive: facts.accountActive,
        owns: facts.owns,
      });
    const reservation = capturePendingSandboxSendReservation(send.id);
    if (reservation === null)
      return boundaryHeld(send.id, { check: "reservation" });
    const proof = captureMarkedStageProof(send, reservation);
    if (proof === null) return boundaryHeld(send.id, { check: "proof" });
    let observed:
      | { readonly kind: "observed"; readonly raw: string }
      | "held"
      | "uncertain";
    try {
      observed = proof.boundary(strict);
    } finally {
      proof.release();
    }
    // A held boundary wrote nothing; reloading for it could only ask again.
    if (observed === "held") return boundaryHeld(send.id, { check: "held" });
    void usePendingSandboxSendStore.persist.rehydrate();
    if (typeof observed === "string")
      return boundaryHeld(send.id, { check: observed });
    const written: unknown = JSON.parse(observed.raw);
    return isFieldRecord(written) &&
      typeof written.observationRequestedAt === "number"
      ? written.observationRequestedAt
      : boundaryHeld(send.id, { check: "no-boundary" });
  } catch {
    return boundaryHeld(send.id, { check: "threw" });
  }
}

export function holdPendingSandboxStageObservation(
  surfaceKey: string,
): number | null {
  const send = markedSendFor(surfaceKey);
  if (send === null) return holdLegacyStageObservation(surfaceKey);
  return holdMarkedPendingObservation(
    send,
    markedStagePlan(send, surfaceKey, false),
  );
}

/** The presence main serves for a marked send now. */
function servedPresence(
  id: string,
): { readonly sandboxId: string; readonly rowSeen: boolean } | null {
  const read = readUndeliveredSendAt(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id),
  );
  if (read.value === null) return null;
  const served: unknown = JSON.parse(read.value);
  if (!isFieldRecord(served) || !isFieldRecord(served.createdSandbox))
    return null;
  const { sandboxId, rowSeen } = served.createdSandbox;
  return typeof sandboxId === "string" && typeof rowSeen === "boolean"
    ? { sandboxId, rowSeen }
    : null;
}

/** Write a marked send's presence through main; the writer reloads its own write. */
function writeMarkedPresence(
  send: PendingSandboxSend,
  sandboxId: string,
  rowSeen: boolean,
): boolean {
  if (send.returnRequested !== undefined || pendingDispatchInFlight(send.id))
    return false;
  const facts = markedPendingSendFacts(
    send.id,
    UNKNOWN_PENDING_SEND_FACTS,
    "served",
  );
  if (!facts.current || !facts.accountActive || !facts.owns) return false;
  const reservation = capturePendingSandboxSendReservation(send.id);
  if (reservation === null) return false;
  const proof = captureMarkedStageProof(send, reservation);
  if (proof === null) return false;
  let written: "recorded" | "held" | "uncertain";
  try {
    written = proof.presence(sandboxId, rowSeen);
  } finally {
    proof.release();
  }
  if (written !== "held") void usePendingSandboxSendStore.persist.rehydrate();
  return written === "recorded";
}

export function recordPendingSandboxStageCreated(
  surfaceKey: string,
  sandboxId: string,
): boolean {
  const send = markedSendFor(surfaceKey);
  if (send === null) return recordLegacyStageCreated(surfaceKey, sandboxId);
  try {
    if (servedPresence(send.id)?.sandboxId === sandboxId) return true;
    return writeMarkedPresence(send, sandboxId, false);
  } catch {
    return false;
  }
}

/**
 * A list read that showed a marked send's created row, as the legacy
 * `markSandboxRowSeen` records it: only for the presence already named, or
 * the stage's own created sandbox, and only from a fresh list read.
 */
export function markPendingSandboxRowSeen(
  id: string,
  sandboxId: string,
  observation: PendingSandboxObservation,
): boolean {
  const send = readPendingSandboxSend(id);
  if (send === null || !Object.hasOwn(send, "landingSource"))
    return usePendingSandboxSendStore
      .getState()
      .markSandboxRowSeen(id, sandboxId, observation);
  try {
    const surfaceKey = `${PENDING_SEND_SURFACE_PREFIX}${id}`;
    const stage = readStagedSandbox(surfaceKey);
    const prior =
      servedPresence(id) ??
      (stage?.phase === "creating" &&
      stage.target.kind === "new" &&
      stage.createdSandboxId !== null
        ? { sandboxId: stage.createdSandboxId, rowSeen: false }
        : null);
    if (prior === null || prior.sandboxId !== sandboxId) return false;
    if (prior.rowSeen) return true;
    if (
      observation.kind !== "list" ||
      observation.missingSandboxId !== undefined ||
      pendingSandboxStageObservation(surfaceKey, "awake", observation) ===
        "unknown"
    )
      return false;
    return writeMarkedPresence(send, sandboxId, true);
  } catch {
    return false;
  }
}

export function markPendingSandboxStageRowSeen(
  surfaceKey: string,
  sandboxId: string,
  observation: PendingSandboxObservation,
): boolean {
  const send = markedSendFor(surfaceKey);
  if (send === null)
    return markLegacyStageRowSeen(surfaceKey, sandboxId, observation);
  // As legacy: nothing to mark until a presence is named.
  const stage = readStagedSandbox(surfaceKey);
  if (
    servedPresence(send.id) === null &&
    !(
      stage?.phase === "creating" &&
      stage.target.kind === "new" &&
      stage.createdSandboxId !== null
    )
  )
    return true;
  return markPendingSandboxRowSeen(send.id, sandboxId, observation);
}
