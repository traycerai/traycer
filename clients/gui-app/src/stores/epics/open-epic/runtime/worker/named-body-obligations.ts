import type {
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  Admission,
  BodyTarget,
  BodyCutAcknowledgement,
  BodyCutCoverage,
  BodyOffered,
  AttachmentId,
  CompletionId,
  HoldId,
  OwedSource,
  ReplayCompletion,
  RuntimeWorkerCallResponse,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  ArtifactBodyGrant,
  ArtifactBodyRetention,
  HotBodyBudget,
  MainThreadBodyDocs,
} from "./artifact-body-lease-bridge";
import type { PlacementReceipts } from "./owed-body-work";
import { heldSince, type SessionRecords } from "../session-records";
import { bodyOwesWork, type BodyWorkHolders } from "../body-work-custody";
import type { MainThreadBodyDocStore } from "./main-thread-body-docs";
import * as Y from "yjs";
import { findUndeclaredBodyContent } from "./stage-artifact-body-replay";
import {
  AcknowledgedBodyCutReader,
  captureRendererBodyCut,
  type CapturedRendererBodyCut,
  type RendererBodyBasis,
  type RendererBodyCutEvent,
  type RendererBodyCutRef,
  type RendererBodyCutState,
} from "./renderer-body-cut";

export type BodyProof = Pick<BodyTarget, "attachment" | "docGuid">;

export interface OwedRendererEdit {
  readonly bindDeviceCopy?: (cut: RendererBodyCutRef) => void;
  readonly placedIn?: readonly string[];
  readonly cut?: RendererBodyCutRef | undefined;
  readonly source: BodyProof;
  readonly sequence: number;
  readonly update: Uint8Array;
}

/** A renderer edit an earlier run of the app owed and kept on the device. */
export interface RestoredRendererEdit {
  readonly bindDeviceCopy?: (cut: RendererBodyCutRef) => void;
  readonly source: BodyProof;
  readonly basis: RendererBodyBasis;
  readonly update: Uint8Array;
  /** The documents that run placed it in. */
  readonly placedIn?: readonly string[];
}

/** Edits restored into a room, and whether an install places them. */
export interface RestoredBodyEdits {
  /** Each edit's cut, or null for one this binding cannot owe. */
  readonly cuts: readonly (RendererBodyCutRef | null)[];
  /**
   * True once one of the room's installs has staged every one of them; false
   * when the room ends, or an edit is retired, before that.
   */
  readonly placed: Promise<boolean>;
}

export interface StagedBodySettlement {
  readonly receipts?: PlacementReceipts;
  readonly update: Uint8Array;
  readonly completion: ReplayCompletion;
}

type AcceptedAdmission = Exclude<Admission, { kind: "refused" }>;
type SendAdmission =
  | AcceptedAdmission
  | { readonly kind: "refused"; readonly grantSuperseded?: true };
type Materialize = RuntimeWorkerCallResponse<"body/materialize"> & {
  readonly settledCompletions?: readonly Readonly<{
    id: CompletionId;
    admission: AcceptedAdmission;
  }>[];
  readonly records?: SessionRecords;
};

type Frame = {
  readonly source: BodyProof;
  readonly kind: "update" | "awareness";
  readonly bytes: Uint8Array;
};

interface Attempt {
  readonly binding: WriteBinding;
  readonly demandContinuity: object;
  readonly proof: BodyProof | null;
  readonly cursor: number;
  readonly frames: Frame[];
  completionIds: readonly CompletionId[];
  /** The answer was refused when it came: it is not installed. */
  refused: boolean;
  /** An install was started for this attempt (succeeded or failed). */
  installed: boolean;
}

interface RendererPlacement {
  readonly target: BodyTarget;
  readonly cutSequences: ReadonlySet<number>;
}

interface PendingSettlement extends RendererPlacement {
  readonly staged: StagedBodySettlement;
  readonly sequence: number;
  dirtyRevision: number | null;
  cursor: number;
  sending: boolean;
  awaitingSubmission: boolean;
}

interface RendererEdit extends OwedRendererEdit {
  readonly cut: RendererBodyCutRef | undefined;
  readonly basis: RendererBodyBasis | undefined;
  readonly releaseCut: (() => void) | undefined;
  inFlight: boolean;
  workerAttachment: AttachmentId | null;
  dirtyRevision: number | null;
}

/** Restored edits waiting for an install to stage them. */
interface Placement {
  readonly unstaged: Set<RendererEdit>;
  readonly settle: (placed: boolean) => void;
}

interface AcknowledgedEdit {
  readonly binding: WriteBinding;
  readonly attachment: AttachmentId;
  readonly docGuid: string;
  readonly basis: RendererBodyBasis;
  readonly update: Uint8Array;
  readonly cutId: string;
  readonly sequence: number;
  /**
   * The highest chain position the entry's acknowledgements named, or null
   * when any edit in it was acknowledged without one. A server ends that by
   * naming the edit in a saved version ({@link coverSavedEdits}), or with any
   * later position when its positions cover its earlier acknowledgements
   * (`positionsCoverEarlierAcks`).
   */
  publishedSeq: number | null;
}

export interface AcknowledgedBodyCarry {
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly attachment: AttachmentId;
  readonly cutId: string;
  readonly source: CapturedRendererBodyCut;
  /**
   * The chain position every edit of this entry is in, at or below; null when
   * the position is unknown for any of them. A seed whose position is at or
   * past it holds the entry.
   */
  readonly publishedSeq: number | null;
}

function acknowledgedSource(
  edit: AcknowledgedEdit,
  reader: AcknowledgedBodyCutReader,
): CapturedRendererBodyCut {
  let captured: CapturedRendererBodyCut | undefined;
  const read = () =>
    (captured ??= reader.capture(
      edit.docGuid,
      edit.sequence,
      edit.basis,
      edit.update,
    ));
  return {
    sourceDocGuid: edit.docGuid,
    includedLocalSequence: edit.sequence,
    rawUpdate: edit.update,
    restored: edit.basis.restored,
    knownSeq: edit.basis.knownSeq,
    get baseUpdate() {
      return read().baseUpdate;
    },
    get localUpdate() {
      return read().localUpdate;
    },
  };
}

/**
 * Where this window's edits of one document stand with the session's server.
 */
export interface BodyDelivery {
  /**
   * The server may have been given an edit it has not answered, a batch its
   * lane lost included. False only when every edit sent so far was answered.
   */
  readonly inFlight: boolean;
  /** An edit of this document is not answered, whether or not it was sent. */
  readonly owed: boolean;
  /**
   * The edits of this window the server confirmed, or null when it confirmed
   * none. `publishedSeq` is the chain position that holds them all, or null
   * when one has no position. `revision` moves with each confirmation.
   */
  readonly confirmed: {
    readonly publishedSeq: number | null;
    readonly revision: number;
  } | null;
}

/**
 * The position an acknowledgement names for an edit of the same document: only
 * one delivered on the lane and attachment generation of the display the edit
 * was typed in, unless the server's positions cover its earlier
 * acknowledgements (`positionsCoverEarlierAcks`).
 */
function acknowledgedPosition(
  source: BodyProof,
  acknowledgement: BodyCutAcknowledgement | undefined,
  coversEarlierAcks: boolean,
): number | null {
  if (
    acknowledgement?.publishedSeq === undefined ||
    acknowledgement.docGuid !== source.docGuid ||
    (!coversEarlierAcks && acknowledgement.attachment !== source.attachment)
  )
    return null;
  return acknowledgement.publishedSeq;
}

type BindingEnd = "replace" | "revoke" | "dispose";

interface Room {
  readonly key: string;
  readonly holders: Set<symbol>;
  readonly edits: Map<number, RendererEdit>;
  readonly submissions: Map<CompletionId, RendererPlacement>;
  readonly acquires: Set<
    (grant: "granted" | "awaiting-seed" | "unavailable") => void
  >;
  desired: BodyProof | null;
  displayed: BodyTarget | null;
  hold: HoldId | null;
  adoptedHold: HoldId | null;
  ending: HoldId | null;
  attempt: Attempt | null;
  pending: PendingSettlement | null;
  installing: RendererPlacement | null;
  transferRevision: number | null;
  /** The documents shown since the last install that owed nothing. */
  readonly shown: Set<string>;
  /** How many changes others made to the document since it was opened. */
  changes: number;
  cursor: number;
  attempted: number;
  rank: number;
  linger: RuntimeTimer | null;
  /**
   * The worker answered this room's last end that the body is still needed
   * elsewhere: a peer is present in it, or the worker holds local edits for
   * it that the host has not acknowledged. Until an end succeeds, the binding
   * is fenced or the worker is lost, the room follows its proof like a held
   * one, so its display is never left behind the proof.
   */
  retained: boolean;
  /**
   * What the last seed offered to this room holds that this app version
   * cannot read, when its install was refused for it; null otherwise. The
   * room waits for the next seed either way. This names the wait.
   */
  unreadable: string | null;
  /**
   * What this room last told the registry a refused install left unreadable
   * while owed body work stayed here, or null. The registry keeps an owner
   * record for that work until an install succeeds or the binding ends.
   */
  reportedUnreadable: string | null;
  /** Restored edits this room's installs have still to stage. */
  placements: Placement[];
}

type InstallSeed = NonNullable<Materialize["update"]>;

/**
 * The worker's answer to ending a grant: it let the grant go, it keeps the
 * body for someone else (`pinned`), or it refused for any other reason.
 */
export type GrantEndAnswer = "ended" | "pinned" | "refused";

interface Options {
  readonly docs: MainThreadBodyDocs &
    Pick<
      MainThreadBodyDocStore,
      "applyRemote" | "awareness" | "settleCutBasis"
    >;
  readonly budget: HotBodyBudget;
  readonly scheduler: RuntimeScheduler;
  readonly lingerMs: number;
  readonly maxHotDocs: number;
  readonly readCarryWork: (
    key: string,
  ) => Pick<BodyWorkHolders, "incomingCarry" | "outgoingCarry">;
  readonly retainsProgressDemand?: (key: string) => boolean;
  /** Whether the worker has said that it starts no batch for this document. */
  readonly isSendingStopped: (key: string) => boolean;
  /**
   * Whether a position this session's server states on a document covers every
   * edit it acknowledged there before. The pool lands an edit on the chain
   * before it acknowledges it, and states no position while its copy is only
   * partly in one. A computer acknowledges an edit it holds on its disk, so
   * its later position can come from a revision without that edit.
   */
  readonly positionsCoverEarlierAcks: boolean;
  readonly readProof: (key: string) => BodyProof | null;
  readonly isRoomUnavailable: (key: string) => boolean;
  readonly materialize: (input: {
    readonly key: string;
    readonly binding: WriteBinding;
    readonly previousHold: HoldId | null;
    readonly sourceGuid: string | null;
    readonly completionIds: readonly CompletionId[];
    /**
     * The documents this room's held edits were made in or placed in since,
     * those of the worker's `sources` included. None when it holds no edit.
     */
    readonly heldSessions: (sources: readonly OwedSource[]) => string[];
    /** A saved version from before all of those edits; see `heldSince`. */
    readonly heldSince: (sources: readonly OwedSource[]) => number | undefined;
    /**
     * Checks whether `seed`, the worker's answer to this attempt, is
     * installable. Refusing it is final for this attempt: a refused answer is
     * never installed. Accepting it returns the opening's live state: whether
     * this answer is still on its way to install, or has already reached
     * install.
     */
    readonly accept: (seed: Materialize) => {
      readonly stillOpening: () => boolean;
      readonly installed: () => boolean;
    } | null;
  }) => Promise<Materialize>;
  readonly endGrant: (
    key: string,
    binding: WriteBinding,
    hold: HoldId,
    displayed: BodyTarget | null,
  ) => Promise<GrantEndAnswer>;
  readonly send: (input: {
    readonly key: string;
    readonly binding: WriteBinding;
    readonly target: BodyTarget;
    readonly edit: {
      readonly sequence: number;
      readonly update: Uint8Array;
      readonly cut?: RendererBodyCutRef | undefined;
    };
    readonly completion: ReplayCompletion | undefined;
  }) => Promise<SendAdmission>;
  readonly install: (input: {
    readonly key: string;
    readonly target: BodyTarget;
    readonly seed: Materialize & { readonly update: InstallSeed };
    readonly remoteUpdates: readonly Uint8Array[];
    readonly edits: readonly OwedRendererEdit[];
    readonly previous: StagedBodySettlement | null;
    readonly owesBodyWork: boolean;
  }) => StagedBodySettlement | null;
  readonly nextSequence: () => number;
  readonly onDirtyChange: () => void;
  readonly reportEditFailure: (key: string, error: unknown) => void;
  readonly reportFailure: (key: string, error: unknown) => void;
}

function sameProof(left: BodyProof | null, right: BodyProof | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.attachment === right.attachment &&
      left.docGuid === right.docGuid)
  );
}

function usableDisplay(room: Room): BodyTarget | null {
  const display = room.displayed;
  return display !== null &&
    display.hold === room.hold &&
    room.ending === null &&
    sameProof(display, room.desired)
    ? display
    : null;
}

/**
 * The connection is away, and the display's grant still takes what is typed.
 * A new grant could bring no body yet, and it would end that one, so the
 * worker would refuse the words. The next proof asks for a new grant.
 */
function showsSuspendedGrant(room: Room): boolean {
  return (
    room.desired === null &&
    room.displayed !== null &&
    room.displayed.hold === room.hold &&
    room.ending === null
  );
}

function hasUnadmittedEdits(room: Room): boolean {
  for (const edit of room.edits.values()) {
    if (edit.dirtyRevision === null) return true;
  }
  return false;
}

/** Custody and grant lifetime for named bodies, keyed by canonical artifact ID. */
export function createNamedBodyObligations(options: Options) {
  const rooms = new Map<string, Room>();
  const acknowledgedEdits = new Map<string, AcknowledgedEdit[]>();
  const acknowledgedRevisions = new Map<string, number>();
  /** The documents whose server holds an unanswered batch, as the worker said. */
  const offeredKeys = new Set<string>();
  const deliveryListeners = new Set<() => void>();
  let acknowledgedRevision = 0;
  const cutObservers = new Set<(event: RendererBodyCutEvent) => void>();
  const progressListeners = new Map<string, Set<() => void>>();
  const bindingListeners = new Set<() => void>();
  let binding: WriteBinding = crypto.randomUUID();
  let demandContinuity = {};
  let appliedDirtyRevision = -1;
  let rank = 0;
  let active = true;
  let attached = true;
  let workerAlive = true;

  function publishRoomProgress(key: string): void {
    for (const listener of progressListeners.get(key) ?? []) listener();
  }

  function publishBindingProgress(): void {
    for (const listener of bindingListeners) listener();
  }

  function publishDelivery(): void {
    for (const listener of [...deliveryListeners]) listener();
  }

  function workChanged(): void {
    options.onDirtyChange();
    publishDelivery();
  }

  function owesDelivery(key: string): boolean {
    const room = rooms.get(key);
    return room !== undefined && hasOwedWork(room, undefined);
  }

  function readConfirmed(key: string): BodyDelivery["confirmed"] {
    const edits = acknowledgedEdits.get(key);
    if (edits === undefined) return null;
    const positions = edits.flatMap(({ publishedSeq }) =>
      publishedSeq === null ? [] : [publishedSeq],
    );
    return {
      publishedSeq:
        positions.length === edits.length ? Math.max(...positions) : null,
      revision: acknowledgedRevisions.get(key) ?? 0,
    };
  }

  function hasOwedWork(room: Room, seed: Materialize | undefined): boolean {
    return bodyOwesWork({
      rendererTail: room.edits.size > 0,
      rendererReplay: room.pending !== null,
      rendererTransfer: room.transferRevision !== null,
      archivedSource: (seed?.sources?.length ?? 0) > 0,
      workerReadCut: seed?.workerOwesBodyWork === true,
      ...options.readCarryWork(room.key),
    });
  }

  function heldSessions(room: Room, sources: readonly OwedSource[]): string[] {
    if (sources.length === 0 && room.edits.size === 0) return [];
    return [
      ...room.shown,
      ...sources.map(({ sourceDocGuid }) => sourceDocGuid),
      ...[...room.edits.values()].flatMap(({ source, placedIn }) => [
        source.docGuid,
        ...(placedIn ?? []),
      ]),
    ];
  }

  /** Whether the room materializes its current proof when the proof moves. */
  function followsProof(room: Room): boolean {
    return (
      room.holders.size > 0 ||
      (room.retained && room.displayed !== null) ||
      hasOwedWork(room, undefined)
    );
  }

  function canEnd(room: Room): boolean {
    return (
      room.holders.size === 0 &&
      room.hold !== null &&
      room.ending === null &&
      room.attempt === null &&
      !hasOwedWork(room, undefined)
    );
  }

  function canEvict(room: Room): boolean {
    return (
      canEnd(room) &&
      room.displayed?.hold === room.hold &&
      sameProof(room.displayed, room.desired)
    );
  }

  function roomIsCurrent(room: Room, expected: WriteBinding): boolean {
    return active && expected === binding && rooms.get(room.key) === room;
  }

  function isAwaited(room: Room, attempt: Attempt): boolean {
    return roomIsCurrent(room, attempt.binding) && room.attempt === attempt;
  }

  function cancelLinger(room: Room): void {
    room.linger?.cancel();
    room.linger = null;
  }

  function dropDisplay(room: Room): void {
    if (room.displayed === null) return;
    room.displayed = null;
    room.adoptedHold = null;
    options.budget.settleCold(room.key, 0);
    options.docs.drop(room.key);
  }

  function removeEmpty(room: Room): void {
    if (
      room.holders.size > 0 ||
      room.hold !== null ||
      room.attempt !== null ||
      room.ending !== null ||
      hasOwedWork(room, undefined)
    )
      return;
    cancelLinger(room);
    rooms.delete(room.key);
    dropDisplay(room);
  }

  function endGrant(room: Room): void {
    const hold = room.hold;
    if (!active || !attached || !canEnd(room) || hold === null) return;
    cancelLinger(room);
    const display = canEvict(room) ? room.displayed : null;
    room.ending = hold;
    const expected = binding;
    void options
      .endGrant(room.key, expected, hold, display)
      .then((answer) => {
        if (!roomIsCurrent(room, expected) || room.ending !== hold) return;
        room.ending = null;
        if (answer !== "ended") {
          handBackGrant(room, hold, display, answer);
          return;
        }
        room.retained = false;
        if (room.hold !== hold) return;
        room.hold = null;
        // A newer acquire may still be installing. Keep its old display
        // available until that exact acquire decides what to install.
        if (hasOwedWork(room, undefined)) {
          room.cursor += 1;
          drive(room);
        } else if (room.holders.size === 0 && room.attempt === null) {
          dropDisplay(room);
        }
        removeEmpty(room);
      })
      .catch((error: unknown) => {
        if (!roomIsCurrent(room, expected) || room.ending !== hold) return;
        room.ending = null;
        options.reportFailure(room.key, error);
        handBackGrant(room, hold, display, "failed");
      });
  }

  /**
   * The worker still holds a grant this room asked to end. A demote refused
   * because the worker's body moved past its display is followed at once by a
   * release, which cannot come back here as another demote. Otherwise a room
   * with no holder asks again after the linger, and a retained one meanwhile
   * follows its proof: a display that is not usable is re-seeded at the
   * current proof. Only the answer that starts the retention re-asks at an
   * unchanged proof; a later one re-seeds only after the proof moves, so a
   * re-seed that cannot install is not repeated.
   */
  function handBackGrant(
    room: Room,
    hold: HoldId,
    demoted: BodyTarget | null,
    answer: "pinned" | "refused" | "failed",
  ): void {
    if (!attached || room.hold !== hold) return;
    const retaining = answer === "pinned" && !room.retained;
    if (answer === "pinned") room.retained = true;
    if (room.holders.size > 0) return;
    if (
      answer === "refused" &&
      demoted !== null &&
      canEnd(room) &&
      !canEvict(room)
    ) {
      endGrant(room);
      return;
    }
    armLinger(room);
    if (room.displayed !== null && usableDisplay(room) === null)
      repairOrDropDisplay(room, retaining);
  }

  /**
   * A holderless room's display is not usable. A retained room re-seeds it
   * at its proof; one that nothing in flight can make usable is dropped: no
   * window shows it, and it would only keep the body reading as reconnecting
   * while the grant waits to end.
   */
  function repairOrDropDisplay(room: Room, retaining: boolean): void {
    if (room.retained && room.desired !== null) {
      if (retaining) room.cursor += 1;
      drive(room);
    }
    if (room.attempt === null && !hasOwedWork(room, undefined))
      dropDisplay(room);
  }

  function enforceCap(): void {
    const displayed = [...rooms.values()].filter(
      (room) => room.displayed !== null && room.ending === null,
    );
    let excess = displayed.length - options.maxHotDocs;
    if (excess <= 0) return;
    for (const room of displayed
      .filter(canEvict)
      .sort((a, b) => a.rank - b.rank)) {
      endGrant(room);
      excess -= 1;
      if (excess === 0) return;
    }
  }

  function afterLastHolder(room: Room, retention: ArtifactBodyRetention): void {
    removeEmpty(room);
    if (!canEnd(room)) return;
    // Keep the adopted grant resident while the successor editor rebinds.
    const adopted = room.adoptedHold === room.hold;
    if (!canEvict(room) || (retention === "immediate" && !adopted)) {
      endGrant(room);
      return;
    }
    armLinger(room);
  }

  function armLinger(room: Room): void {
    if (room.linger !== null) return;
    room.linger = options.scheduler.schedule(options.lingerMs, () => {
      room.linger = null;
      endGrant(room);
    });
  }

  function proveTransfer(room: Room, receipt: Admission): boolean {
    if (receipt.kind === "refused") return false;
    if (
      receipt.kind === "worker-owned" &&
      receipt.dirtyRevision > appliedDirtyRevision
    ) {
      room.transferRevision = Math.max(
        room.transferRevision ?? -1,
        receipt.dirtyRevision,
      );
    }
    return true;
  }

  function publishCut(event: RendererBodyCutEvent): void {
    for (const observer of [...cutObservers]) observer(event);
  }

  function wakeCapture(room: Room, proofChanged: boolean): void {
    publishCut({
      kind: "capture-ready",
      artifactId: room.key,
      binding,
      ...(proofChanged ? { proofChanged: true } : {}),
    });
  }

  /**
   * A refused install leaves the room with no write target. When the room
   * still owes body work (owed edits, a replay, or the archive the seed was
   * to prove), the registry must own that work under the body's record. A
   * null `content` ends the report.
   */
  function reportUnreadable(room: Room, content: string | null): void {
    if (room.reportedUnreadable === content) return;
    room.reportedUnreadable = content;
    publishCut({ kind: "unreadable", artifactId: room.key, binding, content });
  }

  function replayAttachment(room: Room, sequence: number): AttachmentId | null {
    const pending = room.pending;
    const placement =
      room.installing ??
      (pending?.sending === true || pending?.awaitingSubmission === true
        ? pending
        : null);
    return placement !== null &&
      room.hold === placement.target.hold &&
      sameProof(room.desired, placement.target) &&
      placement.cutSequences.has(sequence)
      ? placement.target.attachment
      : null;
  }

  function rememberEdit(
    room: Room,
    edit: OwedRendererEdit,
    basis: RendererBodyBasis | undefined,
    sending: boolean,
  ): RendererBodyCutRef | undefined {
    let held = basis === undefined ? undefined : { basis, update: edit.update };
    const { docGuid } = edit.source;
    const { sequence } = edit;
    const cut: RendererBodyCutRef | undefined =
      held === undefined
        ? undefined
        : {
            artifactId: room.key,
            binding,
            cutId: `${binding}:${sequence}`,
            attachment: edit.source.attachment,
            sequence,
            capture: () =>
              held === undefined
                ? null
                : captureRendererBodyCut(
                    docGuid,
                    sequence,
                    held.basis,
                    held.update,
                  ),
            captureWith: (reader) =>
              held === undefined
                ? null
                : reader.capture(docGuid, sequence, held.basis, held.update),
            readHeld: () =>
              held === undefined
                ? null
                : { docGuid, basis: held.basis, update: held.update },
            isOwed: () => held !== undefined,
            state: (): RendererBodyCutState => {
              if (held === undefined) return "retired";
              const current = room.edits.get(sequence);
              if (!workerAlive || current === undefined) return "recoverable";
              if (current.inFlight || replayAttachment(room, sequence) !== null)
                return "pending";
              return current.dirtyRevision === null
                ? "recoverable"
                : "worker-owned";
            },
            workerAttachment: () =>
              held === undefined || !workerAlive
                ? null
                : (replayAttachment(room, sequence) ??
                  room.edits.get(sequence)?.workerAttachment ??
                  null),
            retire: () => {
              if (room.edits.get(sequence)?.cut === cut) {
                retireEdit(room, sequence);
                workChanged();
                if (room.holders.size === 0) afterLastHolder(room, "linger");
              } else {
                held = undefined;
              }
            },
          };
    room.edits.set(edit.sequence, {
      ...edit,
      cut,
      basis,
      releaseCut:
        cut === undefined
          ? undefined
          : () => {
              held = undefined;
            },
      inFlight: workerAlive && sending,
      workerAttachment: null,
      dirtyRevision: null,
    });
    if (cut !== undefined) {
      edit.bindDeviceCopy?.(cut);
      publishCut({ kind: "owed", cut });
    }
    return cut;
  }

  /**
   * Whether the display in `room` holds work: owed and typed edits, a replay
   * or transfer not yet observed, or words the host acknowledged that were
   * typed into this display (its document and attachment). Acknowledged edits
   * typed into an earlier display of the same artifact are not in this one;
   * they are proved against the successor's seed on their own. Work the
   * worker archived replays into the successor, not into this display.
   */
  function displayOwesWork(room: Room): boolean {
    if (displayOwesUnacknowledgedWork(room)) return true;
    const shown = room.displayed;
    return (
      shown !== null &&
      (acknowledgedEdits.get(room.key) ?? []).some(
        (edit) =>
          edit.docGuid === shown.docGuid &&
          edit.attachment === shown.attachment,
      )
    );
  }

  /**
   * Whether the display in `room` holds work the host has not acknowledged:
   * owed and typed edits, or a replay or transfer not yet observed.
   */
  function displayOwesUnacknowledgedWork(room: Room): boolean {
    return (
      room.edits.size > 0 ||
      room.pending !== null ||
      room.transferRevision !== null
    );
  }

  /**
   * Gives the entries acknowledged without a position the one the server has
   * now stated on the same document. Whether any entry took it.
   */
  function coverEarlierAcks(
    key: string,
    acknowledgement: BodyCutAcknowledgement | undefined,
  ): boolean {
    const publishedSeq = acknowledgement?.publishedSeq;
    if (!options.positionsCoverEarlierAcks || publishedSeq === undefined)
      return false;
    return positionEdits(
      key,
      publishedSeq,
      ({ docGuid }) => docGuid === acknowledgement?.docGuid,
    );
  }

  /**
   * Gives the entries a saved version is proven to hold that version's
   * position, whichever attachment they were typed in. Whether any took it.
   */
  function coverSavedEdits({
    docKey,
    binding: typedUnder,
    savedSequences,
    acknowledgement,
  }: BodyCutCoverage): boolean {
    const publishedSeq = acknowledgement?.publishedSeq;
    if (savedSequences === undefined || publishedSeq === undefined)
      return false;
    const saved = new Set(savedSequences);
    return positionEdits(
      docKey,
      publishedSeq,
      (edit) =>
        edit.docGuid === acknowledgement?.docGuid &&
        edit.binding === typedUnder &&
        saved.has(edit.sequence),
    );
  }

  function positionEdits(
    key: string,
    publishedSeq: number,
    isCovered: (edit: AcknowledgedEdit) => boolean,
  ): boolean {
    const uncovered = (acknowledgedEdits.get(key) ?? []).filter(
      (edit) => edit.publishedSeq === null && isCovered(edit),
    );
    for (const edit of uncovered) edit.publishedSeq = publishedSeq;
    if (uncovered.length > 0) {
      acknowledgedRevision += 1;
      acknowledgedRevisions.set(key, acknowledgedRevision);
    }
    return uncovered.length > 0;
  }

  function acknowledgeEdit(
    room: Room,
    edit: RendererEdit,
    acknowledgement: BodyCutAcknowledgement | undefined,
  ): void {
    const { basis, cut, sequence, source, update } = edit;
    if (basis === undefined || cut === undefined) return;
    const publishedSeq = acknowledgedPosition(
      source,
      acknowledgement,
      options.positionsCoverEarlierAcks,
    );
    const retained = acknowledgedEdits.get(room.key) ?? [];
    retained.push({
      binding: cut.binding,
      attachment: source.attachment,
      docGuid: source.docGuid,
      cutId: cut.cutId,
      sequence,
      basis,
      update,
      publishedSeq,
    });
    acknowledgedEdits.set(room.key, retained);
    acknowledgedRevision += 1;
    acknowledgedRevisions.set(room.key, acknowledgedRevision);
  }

  function retireEdit(room: Room, sequence: number): boolean {
    const edit = room.edits.get(sequence);
    if (edit === undefined) return false;
    room.edits.delete(sequence);
    // A restored edit retired before any install staged it was not placed.
    for (const placement of room.placements.filter((at) =>
      at.unstaged.has(edit),
    )) {
      endPlacement(room, placement, false);
      if (
        !room.displayed &&
        !room.placements.length &&
        room.holders.size &&
        room.desired !== null
      ) {
        // Retry the readable first seed after the unplaced edits are withdrawn.
        room.cursor++;
        drive(room);
      }
    }
    edit.releaseCut?.();
    options.docs.settleCutBasis(room.key, room.edits.size === 0);
    if (edit.cut !== undefined) publishCut({ kind: "covered", cut: edit.cut });
    return true;
  }

  function confirmEdits(
    room: Room,
    sequences: Iterable<number>,
    receipt: Admission,
    attachment: AttachmentId,
  ): void {
    if (!proveTransfer(room, receipt)) return;
    const desiredAttachment = room.desired?.attachment;
    for (const sequence of sequences) {
      const edit = room.edits.get(sequence);
      if (edit === undefined) continue;
      if (
        receipt.kind === "worker-owned" &&
        (edit.cut !== undefined || receipt.dirtyRevision > appliedDirtyRevision)
      ) {
        edit.dirtyRevision = receipt.dirtyRevision;
        if (
          edit.workerAttachment !== desiredAttachment ||
          attachment === desiredAttachment
        )
          edit.workerAttachment = attachment;
      } else {
        retireEdit(room, sequence);
      }
    }
    if (room.holders.size === 0) afterLastHolder(room, "linger");
  }

  // A subsequent edit can depend on the identities in this settlement.
  // Keep the order even if the journal transaction is still in flight.
  const writing = new WeakMap<PendingSettlement, Promise<boolean>>();
  function submitSettlement(room: Room, pending: PendingSettlement): void {
    const { receipts } = pending.staged;
    const written = receipts?.pending();
    if (!written || !receipts) {
      dispatchSettlement(room, pending);
      return;
    }
    pending.sending = true;
    const expected = binding;
    const sent = written.then(() => {
      if (!roomIsCurrent(room, expected) || room.pending !== pending)
        return false;
      if (
        !receipts.current() ||
        !workerAlive ||
        usableDisplay(room) !== pending.target
      ) {
        pending.sending = false;
        pending.awaitingSubmission = false;
        wakeCapture(room, false);
        return false;
      }
      dispatchSettlement(room, pending);
      return true;
    });
    writing.set(pending, sent);
  }

  function dispatchSettlement(room: Room, pending: PendingSettlement): void {
    const { completion, update } = pending.staged;
    const expected = binding;
    pending.sending = true;
    pending.awaitingSubmission = false;
    pending.cursor = room.cursor;
    room.submissions.set(completion.id, pending);
    void options
      .send({
        key: room.key,
        binding: expected,
        target: completion.target,
        edit: { sequence: pending.sequence, update },
        completion,
      })
      .then(
        (receipt) => finishSettlement(room, pending, expected, receipt),
        (error: unknown) => {
          if (roomIsCurrent(room, expected))
            options.reportFailure(room.key, error);
          finishSettlement(room, pending, expected, null);
        },
      );
  }

  function finishSettlement(
    room: Room,
    pending: PendingSettlement,
    expected: WriteBinding,
    receipt: SendAdmission | null,
  ): void {
    if (!roomIsCurrent(room, expected)) return;
    const current = room.pending === pending;
    if (receipt !== null)
      observeSettlement(room, pending.staged.completion.id, receipt);
    if (current) {
      pending.sending = false;
      if (receipt === null || receipt.kind === "refused") {
        if (
          receipt?.kind === "refused" &&
          receipt.grantSuperseded &&
          room.hold === pending.target.hold
        ) {
          // This grant cannot admit the settlement. Keep the displayed body
          // and its cuts until materialization installs the current grant.
          room.hold = null;
          room.cursor += 1;
        }
        if (room.cursor > pending.cursor) drive(room);
      } else if (room.pending === null) {
        drive(room);
      }
    }
    workChanged();
    wakeCapture(room, false);
    if (room.holders.size === 0) afterLastHolder(room, "linger");
  }

  function observeSettlement(
    room: Room,
    id: CompletionId,
    receipt: Admission,
  ): void {
    const placement = room.submissions.get(id);
    if (placement === undefined) return;
    room.submissions.delete(id);
    confirmEdits(
      room,
      placement.cutSequences,
      receipt,
      placement.target.attachment,
    );
    const pending = room.pending;
    if (pending?.staged.completion.id !== id || receipt.kind === "refused")
      return;
    if (
      receipt.kind === "worker-owned" &&
      receipt.dirtyRevision > appliedDirtyRevision
    ) {
      pending.dirtyRevision = receipt.dirtyRevision;
    } else {
      room.pending = null;
    }
  }

  function observeMaterializedReceipts(
    room: Room,
    attempt: Attempt,
    seed: Materialize,
  ): void {
    if (seed.settledCompletions === undefined || seed.hold === undefined)
      return;
    const requested = new Set(attempt.completionIds);
    for (const { id, admission } of seed.settledCompletions) {
      if (requested.has(id)) observeSettlement(room, id, admission);
    }
    // A fresh exact grant has now superseded these attempts. A requested ID
    // with no admission cannot be accepted under the old hold afterwards.
    for (const id of requested) room.submissions.delete(id);
  }

  function settleAcquires(
    room: Room,
    grant: "granted" | "awaiting-seed" | "unavailable",
  ): void {
    const acquires = [...room.acquires];
    room.acquires.clear();
    for (const resolve of acquires) resolve(grant);
  }

  /** Whether the frame changed the document shown. */
  function applyFrame(room: Room, frame: Frame): boolean {
    if (frame.kind === "update")
      return options.docs.applyRemote(room.key, frame.bytes);
    options.docs.applyRemoteAwareness(room.key, frame.bytes);
    return false;
  }

  function releaseOrphan(
    hold: HoldId | undefined,
    room: Room,
    attempt: Attempt,
  ): void {
    if (
      hold === undefined ||
      !workerAlive ||
      rooms.get(room.key)?.hold === hold
    ) {
      return;
    }
    // Only a continuing discard transfers the worker's still-held demand.
    // A terminal fence leaves the late result scoped to its origin.
    const expected =
      attempt.demandContinuity === demandContinuity ? binding : attempt.binding;
    void options
      .endGrant(room.key, expected, hold, null)
      .catch((error: unknown) => {
        if (roomIsCurrent(room, expected))
          options.reportFailure(room.key, error);
      });
  }

  /**
   * What a refused install held that this app cannot read: in the seed and
   * the frames that arrived with it, or else in an archived source it was to
   * replay. Content in an archived source does not change with a later seed,
   * so it stays named while that source is owed.
   */
  function undeclaredInstallContent(
    key: string,
    seed: Materialize & { readonly update: Uint8Array },
    frames: readonly Frame[],
  ): string | null {
    const offered = findUndeclaredBodyContent(
      key,
      Y.mergeUpdates([
        seed.update,
        ...frames.flatMap((frame) =>
          frame.kind === "update" ? [frame.bytes] : [],
        ),
      ]),
    );
    if (offered !== null) return offered;
    for (const source of seed.sources ?? []) {
      for (const update of [source.baseUpdate, source.localUpdate]) {
        const archived = findUndeclaredBodyContent(key, update);
        if (archived !== null) return archived;
      }
    }
    return null;
  }

  /**
   * A first install can fail after its document became resident (a subscriber
   * of the residency change threw). Nothing displays that document, so a word
   * typed into it would be kept nowhere: the answer drops it, and the next
   * install starts from none. It leaves a document that was resident before
   * the install: that one can hold words only the window has. Ask before the
   * install; a document the install put in place has an awareness of its own.
   */
  function undoOfFirstInstall(room: Room): () => void {
    if (room.displayed !== null) return () => {};
    const residentBefore = options.docs.awareness(room.key);
    return () => {
      if (options.docs.awareness(room.key) === residentBefore) return;
      try {
        options.docs.drop(room.key);
      } catch (error: unknown) {
        options.reportFailure(room.key, error);
      }
    };
  }

  function installGrant(
    room: Room,
    attempt: Attempt,
    seed: Materialize & { readonly update: Uint8Array },
    target: BodyTarget,
  ): void {
    attempt.installed = true;
    const previous = room.displayed;
    const undoFirstInstall = undoOfFirstInstall(room);
    const frames = attempt.frames.filter((frame) =>
      sameProof(frame.source, target),
    );
    room.displayed = target;
    let rendererTail: readonly RendererEdit[] = [];
    try {
      const edits = [...room.edits.values()];
      const archived = new Set(
        (seed.sources ?? []).flatMap((source) =>
          edits
            .filter(
              (edit) =>
                edit.cut === undefined &&
                edit.dirtyRevision !== null &&
                edit.sequence === source.includedLocalSequence &&
                edit.source.attachment === source.sourceAttachment,
            )
            .map((edit) => edit.sequence),
        ),
      );
      rendererTail = edits.filter(
        (edit) => edit.cut !== undefined || edit.dirtyRevision === null,
      );
      const sourceAttachments = new Set(
        seed.sources?.map((source) => source.sourceAttachment),
      );
      room.installing = {
        target,
        cutSequences: new Set([
          ...archived,
          ...rendererTail
            .filter(
              (edit) =>
                edit.cut !== undefined ||
                edit.source.attachment === target.attachment ||
                sourceAttachments.has(edit.source.attachment),
            )
            .map((edit) => edit.sequence),
        ]),
      };
      const staged = options.install({
        key: room.key,
        target,
        seed,
        remoteUpdates: frames
          .filter((frame) => frame.kind === "update")
          .map((frame) => frame.bytes),
        edits: rendererTail,
        previous: room.pending?.staged ?? null,
        owesBodyWork: hasOwedWork(room, seed),
      });
      room.pending =
        staged === null
          ? null
          : {
              staged,
              target,
              cutSequences: new Set([
                ...archived,
                ...staged.completion.rendererSequences,
              ]),
              sequence: options.nextSequence(),
              dirtyRevision: null,
              cursor: room.cursor,
              sending: false,
              awaitingSubmission: true,
            };
    } catch (error: unknown) {
      room.displayed = previous;
      room.unreadable = undeclaredInstallContent(room.key, seed, frames);
      options.reportFailure(room.key, error);
      undoFirstInstall();
      settleAcquires(room, "awaiting-seed");
      publishRoomProgress(room.key);
      if (room.unreadable !== null && hasOwedWork(room, seed))
        reportUnreadable(room, room.unreadable);
      return;
    } finally {
      room.installing = null;
      if (room.edits.size > 0) wakeCapture(room, false);
    }
    room.unreadable = null;
    if (!hasOwedWork(room, seed)) room.shown.clear();
    room.shown.add(target.docGuid);
    reportUnreadable(room, null);
    stagePlacements(room, rendererTail);
    for (const frame of seed.awarenessFrames)
      options.docs.applyRemoteAwareness(room.key, frame);
    for (const frame of frames) {
      if (frame.kind === "awareness") applyFrame(room, frame);
    }
    options.budget.chargeHot(room.key, seed.update.byteLength);
    room.rank = ++rank;
    settleAcquires(room, "granted");
    if (room.pending !== null) submitSettlement(room, room.pending);
    workChanged();
    enforceCap();
  }

  function installableTarget(
    room: Room,
    attempt: Attempt,
    seed: Materialize,
  ): BodyTarget | null {
    const { docKey, docGuid, hold, attachment } = seed;
    if (
      docKey !== room.key ||
      docGuid === null ||
      hold === undefined ||
      attachment === undefined
    )
      return null;
    if (!followsProof(room)) return null;
    const target = { docGuid, hold, attachment };
    if (sameProof(room.desired, target)) return target;
    if (
      room.desired !== null ||
      attempt.proof !== null ||
      room.cursor !== attempt.cursor
    )
      return null;
    return target;
  }

  function willInstall(
    room: Room,
    attempt: Attempt,
    seed: Materialize,
  ): BodyTarget | null {
    if (attempt.refused || !isAwaited(room, attempt) || seed.update === null)
      return null;
    return installableTarget(room, attempt, seed);
  }

  function settleMaterializedGrant(
    room: Room,
    attempt: Attempt,
    seed: Materialize | null,
  ): void {
    const target =
      seed === null || attempt.refused || seed.update === null
        ? null
        : installableTarget(room, attempt, seed);
    if (target !== null && room.desired === null) room.desired = target;
    if (seed !== null && seed.update !== null && target !== null) {
      installGrant(room, attempt, { ...seed, update: seed.update }, target);
    } else if (room.hold !== null) {
      settleAcquires(room, "awaiting-seed");
    } else if (
      !hasOwedWork(room, undefined) &&
      options.retainsProgressDemand?.(room.key) !== true &&
      room.cursor === attempt.cursor
    ) {
      settleAcquires(room, "unavailable");
    }
  }

  function discardRoom(
    room: Room,
    { continuing, terminal }: { continuing: boolean; terminal: boolean },
  ): void {
    cancelLinger(room);
    // Handle disposal drops its live replica. The registry may still own
    // the exact cut references for recovery onto its successor.
    if (!terminal) {
      for (const edit of room.edits.values()) edit.releaseCut?.();
    }
    room.edits.clear();
    room.submissions.clear();
    room.pending = null;
    room.transferRevision = null;
    if (!continuing) room.hold = null;
    room.ending = null;
    room.attempt = null;
    room.desired = null;
    room.retained = false;
    // The binding's fence ends the registry's record for this report.
    room.reportedUnreadable = null;
    room.cursor += 1;
    endPlacements(room);
    settleAcquires(room, terminal ? "unavailable" : "awaiting-seed");
    dropDisplay(room);
    if (terminal || (!continuing && room.holders.size === 0))
      rooms.delete(room.key);
  }

  function finishMaterialize(
    room: Room,
    attempt: Attempt,
    seed: Materialize | null,
  ): void {
    if (!isAwaited(room, attempt)) {
      releaseOrphan(seed?.hold, room, attempt);
      return;
    }
    room.attempt = null;
    if (seed?.hold !== undefined) {
      room.hold = seed.hold;
      room.ending = null;
      observeMaterializedReceipts(room, attempt, seed);
    }
    settleMaterializedGrant(room, attempt, seed);
    if (
      room.cursor > attempt.cursor &&
      (room.desired !== null || room.hold === null)
    )
      drive(room);
    if (room.holders.size === 0) afterLastHolder(room, "immediate");
    publishRoomProgress(room.key);
  }

  function drive(room: Room): void {
    if (
      !active ||
      !attached ||
      room.attempt !== null ||
      room.cursor === room.attempted ||
      !followsProof(room)
    )
      return;
    const installed = room.displayed;
    const pending = room.pending;
    if (usableDisplay(room) !== null) {
      if (
        pending !== null &&
        pending.staged.completion.target.hold === room.hold
      ) {
        if (!pending.sending && pending.dirtyRevision === null)
          submitSettlement(room, pending);
        return;
      }
      if (!hasUnadmittedEdits(room)) return;
    }
    const attempt: Attempt = {
      binding,
      demandContinuity,
      proof: room.desired,
      cursor: room.cursor,
      frames: [],
      completionIds: [],
      refused: false,
      installed: false,
    };
    room.attempt = attempt;
    room.attempted = attempt.cursor;
    const request = () => {
      if (!isAwaited(room, attempt)) return null;
      attempt.completionIds = [...room.submissions.keys()];
      return options.materialize({
        key: room.key,
        binding: attempt.binding,
        previousHold: room.hold,
        sourceGuid: installed?.docGuid ?? null,
        completionIds: attempt.completionIds,
        heldSessions: (sources) => heldSessions(room, sources),
        heldSince: (sources) =>
          heldSince([
            ...sources.map(({ knownSeq }) => knownSeq),
            ...[...room.edits.values()].map(({ basis }) => basis?.knownSeq),
          ]),
        accept: (seed) => {
          if (willInstall(room, attempt, seed) === null) {
            attempt.refused = true;
            return null;
          }
          return {
            stillOpening: () => willInstall(room, attempt, seed) !== null,
            installed: () => attempt.installed,
          };
        },
      });
    };
    const reportFailure = (error: unknown) => {
      if (roomIsCurrent(room, attempt.binding))
        options.reportFailure(room.key, error);
      finishMaterialize(room, attempt, null);
    };
    try {
      void Promise.resolve(request()).then(
        (seed) => finishMaterialize(room, attempt, seed),
        reportFailure,
      );
    } catch (error: unknown) {
      reportFailure(error);
    }
  }

  function advance(room: Room, proof: BodyProof | null): void {
    const previous = room.desired;
    // A transport reset can withdraw the attachment before the room is
    // declared unavailable. Keep the displayed editor observing local edits.
    if (
      proof === null &&
      options.isRoomUnavailable(room.key) &&
      !hasOwedWork(room, undefined)
    )
      dropDisplay(room);
    if (sameProof(previous, proof)) return;
    room.desired = proof;
    room.cursor += 1;
    const pendingProof = room.attempt?.proof ?? previous;
    // A room that does not follow its proof lets an attempt in flight answer:
    // that grant supersedes the room's hold at the worker, and the room's
    // last-holder decision then ends the grant the worker actually holds.
    // Dropping `room.attempt` when `proof` becomes null would release the
    // in-flight grant as an orphan, closing the body stream while holders still
    // wait on it. Letting it settle adopts its hold without installing it.
    if (
      proof !== null &&
      pendingProof !== null &&
      !sameProof(pendingProof, proof) &&
      followsProof(room)
    )
      room.attempt = null;
    if (proof !== null) drive(room);
    // Every proof move decides a holderless grant again, as its last release
    // did: one the proof has moved past ends unless the worker retains it.
    if (room.holders.size === 0) afterLastHolder(room, "linger");
    publishRoomProgress(room.key);
  }

  function holdRoom(
    room: Room,
    retention: ArtifactBodyRetention,
    cancelAcquire: (() => void) | undefined,
  ): () => void {
    const holder = Symbol();
    room.holders.add(holder);
    room.rank = ++rank;
    cancelLinger(room);
    return () => {
      if (!room.holders.delete(holder)) return;
      cancelAcquire?.();
      if (room.holders.size === 0 && rooms.get(room.key) === room)
        afterLastHolder(room, retention);
    };
  }

  function roomFor(key: string): Room {
    const existing = rooms.get(key);
    if (existing !== undefined) return existing;
    const room: Room = {
      key,
      holders: new Set(),
      edits: new Map(),
      submissions: new Map(),
      acquires: new Set(),
      desired: options.readProof(key),
      displayed: null,
      hold: null,
      adoptedHold: null,
      ending: null,
      attempt: null,
      pending: null,
      installing: null,
      transferRevision: null,
      shown: new Set(),
      changes: 0,
      cursor: 0,
      attempted: -1,
      rank: ++rank,
      linger: null,
      retained: false,
      unreadable: null,
      reportedUnreadable: null,
      placements: [],
    };
    rooms.set(key, room);
    return room;
  }

  function endPlacement(room: Room, placement: Placement, placed: boolean) {
    const at = room.placements.indexOf(placement);
    if (at < 0) return;
    room.placements.splice(at, 1);
    placement.settle(placed);
  }

  /** An install staged `edits`: the restored ones among them are placed. */
  function stagePlacements(room: Room, edits: readonly RendererEdit[]): void {
    for (const placement of [...room.placements]) {
      for (const edit of edits) placement.unstaged.delete(edit);
      if (placement.unstaged.size === 0) endPlacement(room, placement, true);
    }
  }

  /** The room ends: no install of it places the restored edits it held. */
  function endPlacements(room: Room): void {
    for (const placement of [...room.placements])
      endPlacement(room, placement, false);
  }

  /**
   * Owes `edits` again in this binding, kept from an earlier run of the app:
   * each is an unsent renderer edit with its own basis, the original update,
   * so placing it again changes nothing. A body already shown installs again
   * to stage them; one not shown yet stages them in its first install.
   */
  function restore(
    key: string,
    edits: readonly RestoredRendererEdit[],
  ): RestoredBodyEdits {
    if (!active || !attached || !workerAlive)
      return {
        cuts: edits.map(() => null),
        placed: Promise.resolve(false),
      };
    const room = roomFor(key);
    const remembered: RendererEdit[] = [];
    const cuts = edits.map((edit) => {
      const sequence = options.nextSequence();
      const cut = rememberEdit(room, { ...edit, sequence }, edit.basis, false);
      const at = room.edits.get(sequence);
      if (at !== undefined) remembered.push(at);
      return cut ?? null;
    });
    workChanged();
    if (remembered.length === 0)
      return { cuts, placed: Promise.resolve(false) };
    const { promise, resolve } = Promise.withResolvers<boolean>();
    room.placements.push({ unstaged: new Set(remembered), settle: resolve });
    if (room.displayed !== null) room.cursor += 1;
    drive(room);
    return { cuts, placed: promise };
  }

  async function acquire(
    key: string,
    retention: ArtifactBodyRetention,
    onRelease: (release: () => void) => void,
  ): Promise<ArtifactBodyGrant> {
    if (!active || !attached)
      return { kind: "unavailable", reason: "body binding ended" };
    const held = roomFor(key);
    let resolveGrant:
      | ((grant: "granted" | "awaiting-seed" | "unavailable") => void)
      | null = null;
    const release = holdRoom(held, retention, () => {
      if (resolveGrant !== null && held.acquires.delete(resolveGrant))
        resolveGrant("unavailable");
    });
    onRelease(release);
    if (usableDisplay(held) !== null)
      return { kind: "granted", docKey: key, release };
    if (held.attempt === null && (held.hold === null || held.ending !== null))
      held.cursor += 1;
    if (
      held.attempt === null &&
      (held.cursor === held.attempted || showsSuspendedGrant(held))
    ) {
      return { kind: "awaiting-seed", docKey: key, release };
    }
    const granted = await new Promise<
      "granted" | "awaiting-seed" | "unavailable"
    >((resolve) => {
      resolveGrant = resolve;
      held.acquires.add(resolve);
      drive(held);
    });
    if (granted !== "unavailable")
      return { kind: granted, docKey: key, release };
    release();
    return { kind: "unavailable", reason: "body unavailable" };
  }

  function readRoomCuts(room: Room | undefined): RendererBodyCutRef[] {
    const cuts: RendererBodyCutRef[] = [];
    for (const { cut } of room?.edits.values() ?? []) {
      if (cut !== undefined) cuts.push(cut);
    }
    return cuts;
  }

  function retireReflectedLegacyEdits(room: Room, revision: number): void {
    for (const edit of room.edits.values()) {
      if (
        edit.cut === undefined &&
        edit.dirtyRevision !== null &&
        edit.dirtyRevision <= revision
      ) {
        retireEdit(room, edit.sequence);
      }
    }
  }

  function sendEdit(
    key: string,
    edit: OwedRendererEdit,
    basis: RendererBodyBasis | undefined,
  ): boolean {
    const room = rooms.get(key);
    if (
      room === undefined ||
      room.displayed === null ||
      !sameProof(room.displayed, edit.source) ||
      !active
    )
      return false;
    const target = room.displayed;
    const expected = binding;
    // A failed install leaves the display on a grant the worker superseded
    // when it answered the materialize. The edit stays owed and the next
    // install places it.
    const sending = target.hold === room.hold;
    const cut = rememberEdit(room, edit, basis, sending);
    workChanged();
    if (!sending) return true;
    const send = (): void => {
      if (!workerAlive || !roomIsCurrent(room, expected)) return;
      void options
        .send({
          key,
          binding: expected,
          target,
          edit: { ...edit, cut },
          completion: undefined,
        })
        .then(
          (receipt) => {
            if (!roomIsCurrent(room, expected)) return;
            const retained = room.edits.get(edit.sequence);
            if (retained !== undefined) {
              retained.inFlight = false;
              confirmEdits(room, [edit.sequence], receipt, target.attachment);
              workChanged();
            }
            wakeCapture(room, false);
          },
          (error: unknown) => {
            if (!roomIsCurrent(room, expected)) return;
            const retained = room.edits.get(edit.sequence);
            if (retained !== undefined) retained.inFlight = false;
            options.reportEditFailure(room.key, error);
            wakeCapture(room, false);
          },
        );
    };
    const ahead = room.pending && writing.get(room.pending);
    if (ahead)
      void ahead.then((sent) => {
        if (sent && usableDisplay(room) === target) send();
        else {
          const retained = room.edits.get(edit.sequence);
          if (retained) retained.inFlight = false;
          wakeCapture(room, false);
        }
      });
    else send();
    return true;
  }

  return {
    acquire,
    restore,
    retainMountedBody(
      key: string,
    ): { target: BodyTarget; release: () => void } | null {
      if (!workerAlive) return null;
      const room = rooms.get(key);
      if (room === undefined) return null;
      // Keep a suspended displayed grant while its mounted editor awaits a
      // successor, even when the document has no outstanding body edits.
      const target =
        (active && attached ? usableDisplay(room) : null) ??
        (displayOwesWork(room) || showsSuspendedGrant(room)
          ? room.displayed
          : null);
      if (target === null) return null;
      // Takeover must retain the grant that produced the visible fragment.
      // Acquiring demand can instead start a different attachment.
      return { target, release: holdRoom(room, "immediate", undefined) };
    },
    /**
     * Whether the body this window shows for `key` owes work, decided by
     * {@link displayOwesWork}. A body with no room, or no display, owes
     * nothing the window could lose by showing another body.
     */
    mountedBodyOwesWork(key: string): boolean {
      const room = rooms.get(key);
      return room !== undefined && displayOwesWork(room);
    },
    /**
     * Whether the body this window shows for `key` owes work the host has not
     * acknowledged. A display that owes only acknowledged words owes nothing
     * a seed holding those words could lose.
     */
    mountedBodyOwesUnacknowledgedWork(key: string): boolean {
      const room = rooms.get(key);
      return room !== undefined && displayOwesUnacknowledgedWork(room);
    },
    sendEdit,
    observeBodyCuts(
      observer: (event: RendererBodyCutEvent) => void,
    ): () => void {
      cutObservers.add(observer);
      return () => {
        cutObservers.delete(observer);
      };
    },
    readOwedBodyCuts(
      artifactId: string | undefined,
    ): readonly RendererBodyCutRef[] {
      if (artifactId !== undefined) return readRoomCuts(rooms.get(artifactId));
      return Array.from(rooms.values())
        .flatMap(readRoomCuts)
        .sort((a, b) => a.sequence - b.sequence);
    },
    noteBodyCutCoverage(coverage: BodyCutCoverage): void {
      if (!workerAlive || coverage.binding !== binding) return;
      if (coverage.archives !== undefined)
        publishCut({
          kind: "archives-covered",
          artifactId: coverage.docKey,
          binding,
          uses: coverage.archives,
        });
      const savedCovered = coverSavedEdits(coverage);
      const earlierCovered = coverEarlierAcks(
        coverage.docKey,
        coverage.acknowledgement,
      );
      const raised = savedCovered || earlierCovered;
      if (raised) publishDelivery();
      const room = rooms.get(coverage.docKey);
      if (room === undefined) {
        if (raised)
          publishCut({
            kind: "capture-ready",
            artifactId: coverage.docKey,
            binding,
            proofChanged: true,
          });
        return;
      }
      let retired = raised;
      for (const sequence of coverage.sequences) {
        const edit = room.edits.get(sequence);
        // An ACK certifies the serving peer. Its last save can still be
        // absent at the next authority.
        if (edit !== undefined)
          acknowledgeEdit(room, edit, coverage.acknowledgement);
        retired = retireEdit(room, sequence) || retired;
      }
      if (!retired) return;
      workChanged();
      wakeCapture(room, true);
      if (room.holders.size === 0) afterLastHolder(room, "linger");
    },
    noteBodyOffered({ docKey, offered }: BodyOffered): void {
      if (offered) offeredKeys.add(docKey);
      else offeredKeys.delete(docKey);
      publishDelivery();
    },
    /**
     * Synchronous, for a decision that must be one step with what it decides.
     * An edit posted to the worker can be on the wire before the worker's
     * `body/offered` arrives here, so while the worker may start a batch,
     * anything owed counts as in flight, typing that is only queued included.
     * Once it has said that it starts none for this document, every batch that
     * did start has been stated, and queued typing is owed and not in flight.
     */
    readDelivery(key: string): BodyDelivery {
      const owed = owesDelivery(key);
      return {
        inFlight:
          offeredKeys.has(key) || (owed && !options.isSendingStopped(key)),
        owed,
        confirmed: readConfirmed(key),
      };
    },
    /** Every document with an unanswered edit, its editor open or closed. */
    undeliveredKeys: (): readonly string[] => [
      ...new Set([...offeredKeys, ...[...rooms.keys()].filter(owesDelivery)]),
    ],
    observeDelivery(listener: () => void): () => void {
      deliveryListeners.add(listener);
      return () => {
        deliveryListeners.delete(listener);
      };
    },
    hasAcknowledgedCarry: () => acknowledgedEdits.size > 0,
    acknowledgedCarryRevision: (artifactId: string | undefined) =>
      artifactId === undefined
        ? acknowledgedRevision
        : (acknowledgedRevisions.get(artifactId) ?? 0),
    readAcknowledgedCarry(
      includes: (artifactId: string) => boolean,
    ): readonly AcknowledgedBodyCarry[] {
      const reader = new AcknowledgedBodyCutReader();
      return [...acknowledgedEdits].flatMap(([artifactId, edits]) =>
        includes(artifactId)
          ? edits.map((edit) => ({
              binding: edit.binding,
              attachment: edit.attachment,
              cutId: edit.cutId,
              artifactId,
              publishedSeq: edit.publishedSeq,
              source: acknowledgedSource(edit, reader),
            }))
          : [],
      );
    },
    binding: () => binding,
    demandBinding: () => (active && attached && workerAlive ? binding : null),
    observeProgress(key: string, listener: () => void): () => void {
      const listeners = progressListeners.get(key) ?? new Set<() => void>();
      listeners.add(listener);
      progressListeners.set(key, listeners);
      bindingListeners.add(listener);
      return () => {
        bindingListeners.delete(listener);
        listeners.delete(listener);
        if (listeners.size === 0) progressListeners.delete(key);
      };
    },
    displayed: (key: string) => rooms.get(key)?.displayed ?? null,
    changes: (key: string) => rooms.get(key)?.changes ?? 0,
    /** What refused this room's last seed install, if this app cannot read it. */
    unreadable: (key: string) => rooms.get(key)?.unreadable ?? null,
    target(key: string): BodyTarget | null {
      const room = rooms.get(key);
      return room === undefined ? null : usableDisplay(room);
    },
    hasUsableDisplay(key: string): boolean {
      const room = rooms.get(key);
      return room !== undefined && usableDisplay(room) !== null;
    },
    isReconnecting(key: string): boolean {
      const room = rooms.get(key);
      return (
        room !== undefined &&
        room.displayed !== null &&
        (room.installing !== null || usableDisplay(room) === null)
      );
    },
    hasOwedWork(): boolean {
      for (const room of rooms.values()) {
        if (hasOwedWork(room, undefined)) return true;
      }
      return false;
    },
    retainAdoptedHold(key: string, target: BodyTarget): void {
      const room = rooms.get(key);
      if (room !== undefined && usableDisplay(room) === target)
        room.adoptedHold = target.hold;
    },
    carryWorkChanged(key: string): void {
      const room = rooms.get(key);
      if (room !== undefined && room.holders.size === 0)
        afterLastHolder(room, "linger");
      workChanged();
    },
    hasUncapturedRendererWork(inScope: (key: string) => boolean): boolean {
      for (const room of rooms.values()) {
        if (!inScope(room.key)) continue;
        for (const edit of room.edits.values()) {
          if (edit.cut === undefined && edit.dirtyRevision === null)
            return true;
        }
      }
      return false;
    },
    hasMissingRendererBasis(key: string): boolean {
      const room = rooms.get(key);
      return [...(room?.edits.values() ?? [])].some(
        (edit) => edit.cut === undefined,
      );
    },
    detach(): void {
      attached = false;
      for (const room of rooms.values()) {
        cancelLinger(room);
        room.attempt = null;
        endPlacements(room);
        settleAcquires(room, "unavailable");
      }
      publishBindingProgress();
    },
    updateProofs(): void {
      for (const room of rooms.values())
        advance(room, options.readProof(room.key));
    },
    retry(key: string): void {
      const room = rooms.get(key);
      if (room === undefined) return;
      room.cursor += 1;
      drive(room);
    },
    receive(key: string, frame: Frame): void {
      const room = rooms.get(key);
      if (room === undefined) return;
      let changed = frame.kind === "update";
      // What the person types here comes back too, and changes nothing.
      if (sameProof(room.displayed, frame.source))
        changed = applyFrame(room, frame);
      if (changed) room.changes += 1;
      if (room.attempt !== null) {
        room.attempt.frames.push(frame);
      } else if (
        room.unreadable !== null &&
        frame.kind === "update" &&
        sameProof(room.desired, frame.source)
      ) {
        // The host changed the body whose install was refused. It may no
        // longer hold what this app cannot read, so read it again.
        room.cursor += 1;
        drive(room);
      }
    },
    noteDirtyRevision(revision: number, dirty: boolean): void {
      appliedDirtyRevision = revision;
      for (const room of rooms.values()) {
        const transferObserved =
          room.transferRevision !== null && room.transferRevision <= revision;
        if (transferObserved) room.transferRevision = null;
        const owned = room.pending?.dirtyRevision;
        const settlementObserved =
          owned !== null && owned !== undefined && owned <= revision;
        if (settlementObserved) room.pending = null;
        retireReflectedLegacyEdits(room, revision);
        if (settlementObserved) drive(room);
        if (room.holders.size > 0) continue;
        if (transferObserved) afterLastHolder(room, "linger");
        else if (!dirty && room.linger === null) endGrant(room);
      }
      publishDelivery();
    },
    workerLost(): boolean {
      attached = false;
      workerAlive = false;
      let unreflectedOwnership = false;
      for (const room of rooms.values()) {
        cancelLinger(room);
        room.attempt = null;
        endPlacements(room);
        room.hold = null;
        room.ending = null;
        room.desired = null;
        room.retained = false;
        unreflectedOwnership ||= room.transferRevision !== null;
        room.transferRevision = null;
        if (room.pending !== null) room.pending.dirtyRevision = null;
        for (const edit of room.edits.values()) edit.dirtyRevision = null;
        settleAcquires(room, "unavailable");
        if (room.edits.size > 0) wakeCapture(room, false);
      }
      publishBindingProgress();
      return unreflectedOwnership;
    },
    regrant(): void {
      if (!workerAlive || !attached) return;
      active = true;
      for (const room of rooms.values()) {
        advance(room, options.readProof(room.key));
        drive(room);
      }
      publishBindingProgress();
    },
    discard(
      reason: BindingEnd,
      fence:
        | ((scope: {
            previousBinding: WriteBinding;
            nextBinding: WriteBinding;
          }) => void)
        | undefined,
    ): void {
      const previousBinding = binding;
      binding = crypto.randomUUID();
      acknowledgedEdits.clear();
      acknowledgedRevisions.clear();
      acknowledgedRevision += 1;
      active = false;
      const continuing = reason === "replace";
      if (!continuing) demandContinuity = {};
      const terminal = reason === "dispose";
      for (const room of rooms.values())
        discardRoom(room, { continuing, terminal });
      fence?.({ previousBinding, nextBinding: binding });
      if (!terminal) publishCut({ kind: "fenced", binding: previousBinding });
      if (continuing) {
        active = true;
        for (const room of rooms.values()) {
          if (room.holders.size === 0) afterLastHolder(room, "immediate");
          else drive(room);
        }
      }
      workChanged();
      publishBindingProgress();
    },
  };
}
