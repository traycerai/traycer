import { randomUUID } from "node:crypto";
import {
  authoredDraftEditId,
  type AuthoredDraftEdit,
  type DraftTake,
  type DraftTakeAddress,
  type DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import {
  parseMirroredDraftRow,
  type DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";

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
 * when the slot is still what the restore read; a conflict naming the row now
 * when a sibling made a later edit of that same row, so the restore is merged
 * again over it instead of replacing it; `null` for anything else, which the
 * restore never writes and resolves its target again for.
 *
 * An opening's restore (`ordinary` or `isolated`) also never writes a slot a
 * host delete released, a row stamped for another destination, an ordinary
 * slot whose destination's isolated slot holds a row, or a lease that is not
 * the unused one its own send left. Only an unscoped composer's shared slot
 * takes a restore onto any rowless lease.
 */
export function draftRestoreVerdict(
  expected: DraftRestoreExpectation,
  current: DraftTakeSlot | null,
  slotState: {
    readonly released: boolean;
    readonly isolatedRow: boolean;
  },
): "admit" | DraftRestoreConflict | null {
  const scoped = expected.scope !== "unscoped";
  if (
    scoped &&
    (slotState.released ||
      (expected.scope === "ordinary" && slotState.isolatedRow))
  )
    return null;
  const row = parseMirroredDraftRow(current?.row);
  const stamp =
    typeof row?.draftDestinationId === "string" ? row.draftDestinationId : null;
  if (scoped && stamp !== null && stamp !== expected.destinationId) return null;
  const { slot } = expected;
  if (slot.kind === "empty")
    return current === null || (!scoped && current.row === null)
      ? "admit"
      : null;
  if (slot.kind === "lease")
    return current?.row === null &&
      current.leased &&
      !current.used &&
      current.draftId === slot.draftId
      ? "admit"
      : null;
  if (current === null || current.row === null) return null;
  if (current.draftId !== slot.draftId) return null;
  return current.editId === slot.editId
    ? "admit"
    : {
        kind: "conflict",
        draftId: current.draftId,
        editId: current.editId,
        row: current.row,
      };
}
