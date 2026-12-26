import { randomUUID } from "node:crypto";
import {
  authoredDraftEditId,
  type AuthoredDraftEdit,
  type DraftTake,
  type DraftTakeAddress,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import {
  landingDraftContentFingerprint,
  parseMirroredDraftRow,
  type DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { subtractSubmittedDraftRow } from "./draft-take-remainder";

export interface DraftTakeSlot {
  readonly draftId: string;
  readonly row: string | null;
  readonly editId: string | null;
  readonly used: boolean;
  readonly leased: boolean;
}

/** An edited payload keeps no server acknowledgements for another draft ID. */
export function moveDraftPayload(
  row: Readonly<Record<string, unknown>>,
  draftId: string,
  kind: DraftTakeAddress["kind"],
): string {
  const {
    composerMode: _legacyMode,
    desktopUnseenJoin: _unseenJoin,
    ...payload
  } = row;
  return JSON.stringify({
    ...payload,
    draftId,
    selection: null,
    ownerHostId: kind === "new-chat" ? (row.ownerHostId ?? null) : null,
    hostRevision: 0,
    syncedGeneration: 0,
    generation: Math.max(1, Number(row.generation) || 0),
    origin: null,
    publication: null,
    supersedes: null,
  });
}

/**
 * Past every edit of the row that a window can still have on its way to its
 * computer: the answer to one of those must not mark the message as sent.
 */
const RETURN_GENERATION_STEP = 1_000;

/**
 * A returned message beside what was `picked` in the box. It goes on in the
 * pick's own row, with that row's place on its computer: a second draft of the
 * box would leave the pick's empty one there, and whichever the computer lists
 * last fills the box. Only an edit that has seen `editId` replaces it.
 */
export function returnBesidePick(
  submitted: Readonly<Record<string, unknown>>,
  picked: Readonly<Record<string, unknown>> & { readonly draftId: string },
  editId: string,
): string {
  const {
    accountFollowsDefault,
    workspace,
    keptWorkspace,
    placedHost,
    returnedSandbox,
    ...message
  } = submitted;
  const settings = picked.settings ?? null;
  const follows =
    settings === null ? accountFollowsDefault : picked.accountFollowsDefault;
  return JSON.stringify({
    ...message,
    settings: settings ?? message.settings,
    // Folders set aside are the draft's too, so the two go together.
    ...((picked.workspace ?? null) === null &&
    picked.keptWorkspace === undefined
      ? { workspace, keptWorkspace }
      : { workspace: picked.workspace, keptWorkspace: picked.keptWorkspace }),
    // Only one of them says where the draft goes; a held host is no pick.
    ...(isFieldRecord(picked.placedHost) &&
    picked.placedHost.chosenBy === "person"
      ? { placedHost: picked.placedHost }
      : {
          placedHost:
            placedHost ?? (returnedSandbox ? undefined : picked.placedHost),
          returnedSandbox,
        }),
    ...(follows === undefined ? {} : { accountFollowsDefault: follows }),
    selection: null,
    draftId: picked.draftId,
    draftEditId: editId,
    ownerHostId: picked.ownerHostId ?? message.ownerHostId ?? null,
    hostRevision: Number(picked.hostRevision) || 0,
    syncedGeneration: Number(picked.syncedGeneration) || 0,
    generation:
      Math.max(
        Number(picked.generation) || 0,
        Number(message.generation) || 0,
      ) + RETURN_GENERATION_STEP,
    origin: picked.origin ?? null,
    publication: picked.publication ?? null,
    supersedes: picked.supersedes ?? null,
  });
}

function draftPayloadFingerprint(
  row: Readonly<Record<string, unknown>>,
): string {
  const {
    composerMode: _composerMode,
    draftId: _draftId,
    draftEditId: _draftEditId,
    selection: _selection,
    resetEpoch: _resetEpoch,
    revision: _revision,
    lastTouchedAt: _lastTouchedAt,
    hostRevision: _hostRevision,
    numberedBy: _numberedBy,
    generation: _generation,
    syncedGeneration: _syncedGeneration,
    ownerHostId: _ownerHostId,
    origin: _origin,
    publication: _publication,
    supersedes: _supersedes,
    supersedesRevision: _supersedesRevision,
    desktopEditBase: _desktopEditBase,
    desktopEditStart: _desktopEditStart,
    desktopUnseenJoin: _desktopUnseenJoin,
    returnedDraftDeliveries: _returnedDraftDeliveries,
    chatTitle: _chatTitle,
    epicTitle: _epicTitle,
    ...userPayload
  } = row;
  return landingDraftContentFingerprint(userPayload);
}

function hasNewerHostDraft(
  held: Readonly<Record<string, unknown>>,
  submitted: Readonly<Record<string, unknown>>,
): boolean {
  const heldRev = typeof held.hostRevision === "number" ? held.hostRevision : 0;
  const subRev =
    typeof submitted.hostRevision === "number" ? submitted.hostRevision : 0;
  return heldRev > subRev;
}

function unseenDraftRow(
  source: DraftTakeSource,
  submitted: Readonly<Record<string, unknown>>,
  current: DraftTakeSlot | null,
): Record<string, unknown> | null {
  const held = parseMirroredDraftRow(current?.row);
  if (held === null) return null;
  if (draftPayloadFingerprint(held) === draftPayloadFingerprint(submitted))
    return null;
  const editId = current?.editId ?? null;
  if (editId !== null && editId !== source.observedEditId) return held;
  if (held.desktopUnseenJoin === true) return held;
  return hasNewerHostDraft(held, submitted) ? held : null;
}

/** Close the observed ID without substituting the latest sibling's payload. */
export function prepareDraftTake(
  source: DraftTakeSource,
  current: DraftTakeSlot | null,
  clearGeneration: number,
): DraftTake | null {
  const submitted = parseMirroredDraftRow(source.row);
  if (submitted === null) return null;
  const { composerMode: _legacyMode, ...payload } = submitted;
  if (current !== null && current.draftId !== source.draftId) return null;
  const freshId = randomUUID();
  const editId = current?.editId ?? null;
  const unseen = unseenDraftRow(source, submitted, current);
  const kept =
    unseen === null
      ? null
      : subtractSubmittedDraftRow(unseen, submitted, source.address.kind);
  return {
    address: source.address,
    draftId: source.draftId,
    freshId,
    clearRevision: source.clearRevision,
    clearGeneration,
    submitted: JSON.stringify(payload),
    kept:
      kept === null
        ? null
        : moveDraftPayload(
            {
              ...kept,
              ...(editId === null ? {} : { draftEditId: editId }),
            },
            freshId,
            source.address.kind,
          ),
  };
}

/** Resolve an explicit edit onto the current slot after a take. */
export function admitAuthoredDraftEdit(
  edit: AuthoredDraftEdit,
  current: DraftTakeSlot | null,
): DraftTakeSlot | null {
  const row = parseMirroredDraftRow(edit.row);
  if (row === null) return null;
  const draftId = current?.draftId ?? edit.draftId;
  return {
    draftId,
    editId: authoredDraftEditId(edit),
    used: true,
    leased: current?.leased === true,
    row:
      draftId === edit.draftId
        ? JSON.stringify({ ...row, draftId })
        : moveDraftPayload(row, draftId, edit.address.kind),
  };
}

export interface DraftRestoreConflict {
  readonly kind: "conflict";
  readonly draftId: string;
  readonly editId: string | null;
  readonly row: string;
}

/**
 * Whether a restore merged over `expected` may replace `current`: `admit`
 * when the slot is still what the restore read, a rowless slot standing for
 * no row; a conflict naming the row now when a sibling made a later edit of
 * that same row, so the restore is merged again over it instead of replacing
 * it; `null` for anything else, which the restore never writes and resolves
 * its target again for.
 */
export function draftRestoreVerdict(
  expected: DraftRestoreExpectation,
  current: DraftTakeSlot | null,
): "admit" | DraftRestoreConflict | null {
  if (expected.kind === "empty")
    return current === null || current.row === null ? "admit" : null;
  if (
    current === null ||
    current.row === null ||
    current.draftId !== expected.draftId
  )
    return null;
  return current.editId === expected.editId
    ? "admit"
    : {
        kind: "conflict",
        draftId: current.draftId,
        editId: current.editId,
        row: current.row,
      };
}
