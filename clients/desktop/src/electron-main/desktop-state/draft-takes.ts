import { randomUUID } from "node:crypto";
import {
  authoredDraftEditId,
  moveDraftPayload,
  type AuthoredDraftEdit,
  type DraftTake,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";

export interface DraftTakeSlot {
  readonly inputId?: string;
  readonly draftId: string;
  readonly row: string | null;
  readonly editId: string | null;
  readonly used: boolean;
  readonly leased: boolean;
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
): DraftTakeSlot | null {
  const row = parseMirroredDraftRow(edit.row);
  if (row === null) return null;
  const draftId = current?.draftId ?? edit.draftId;
  return {
    draftId,
    inputId: edit.draftId,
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
