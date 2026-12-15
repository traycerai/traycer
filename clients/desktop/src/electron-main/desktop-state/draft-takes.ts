import { randomUUID } from "node:crypto";
import {
  authoredDraftEditId,
  type AuthoredDraftEdit,
  type DraftTake,
  type DraftTakeAddress,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";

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
  const { composerMode: _legacyMode, ...payload } = row;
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
  const unseen =
    editId !== null && editId !== source.observedEditId
      ? parseMirroredDraftRow(current?.row)
      : null;
  return {
    address: source.address,
    draftId: source.draftId,
    freshId,
    clearRevision: source.clearRevision,
    clearGeneration,
    submitted: JSON.stringify(payload),
    kept:
      unseen === null
        ? null
        : moveDraftPayload(
            { ...unseen, draftEditId: editId },
            freshId,
            source.address.kind,
          ),
  };
}

/** Resolve an explicit edit onto the current slot after a take. */
export function admitAuthoredDraftEdit(
  edit: AuthoredDraftEdit,
  current: DraftTakeSlot | null,
  fork: boolean,
): DraftTakeSlot | null {
  const row = parseMirroredDraftRow(edit.row);
  if (row === null) return null;
  // Detaching a foreign row and editing it now share a turn. Honor the
  // fork only while the address still holds that ancestor. A sibling's
  // take always wins, including its empty replacement slot.
  const detach =
    fork &&
    edit.address.kind === "chat-composer" &&
    current !== null &&
    current.row !== null &&
    !current.leased &&
    row.supersedes === current.draftId;
  const draftId = detach ? edit.draftId : (current?.draftId ?? edit.draftId);
  return {
    draftId,
    editId: authoredDraftEditId(edit),
    used: true,
    leased: current?.leased === true,
    row:
      draftId === edit.draftId
        ? row.draftId === draftId
          ? edit.row
          : JSON.stringify({ ...row, draftId })
        : moveDraftPayload(row, draftId, edit.address.kind),
  };
}
