import { v4 as uuid } from "uuid";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
  DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { authoredDraftEditId } from "@traycer-clients/shared/draft-take-operations";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  authorDesktopDraft,
  authorDesktopComposerDraft,
  desktopLandingSends,
  occupyDesktopDraftSlot,
  releaseDesktopDraftSlot,
} from "./landing-sends-port";
import { preferenceStorage } from "./preference-storage";

let editorId: string | undefined;
let nextEdit = 0;
interface LatestEdit {
  readonly edit: AuthoredDraftEdit;
  readonly admittedId: string | null;
  readonly baseEditId: string | null;
}

export interface DraftProjectionIdentity {
  readonly draftId: string | null;
  readonly draftEditId?: string | undefined;
}

export interface StaleOwnDraftProjection {
  readonly draftId: string;
  readonly draftEditId: string | undefined;
  readonly authored?: {
    readonly submitted: string;
    readonly remapped: boolean;
  };
}

const lastEdits = new Map<string, LatestEdit>();

function isEarlierOwnEdit(
  projectedEditId: string,
  edit: AuthoredDraftEdit,
): boolean {
  const prefix = `${edit.editorId}:`;
  if (!projectedEditId.startsWith(prefix)) return false;
  const rawSequence = projectedEditId.slice(prefix.length);
  if (!/^\d+$/.test(rawSequence)) return false;
  const sequence = Number(rawSequence);
  return sequence > 0 && sequence < edit.sequence;
}

function holdsInput(
  current: DraftProjectionIdentity,
  latest: LatestEdit,
): boolean {
  return (
    current.draftId === latest.edit.draftId &&
    (current.draftEditId ?? null) === latest.baseEditId
  );
}

// Only match the edit this window actually authored. A saved row omits
// pending image nodes whether main changed the identity or kept it.
function isOwnComposerSnapshot(
  current: DraftProjectionIdentity,
  projected: DraftProjectionIdentity,
  latest: LatestEdit,
): boolean {
  return (
    latest.edit.address.kind === "chat-composer" &&
    (holdsInput(current, latest) ||
      (current.draftId === projected.draftId &&
        current.draftEditId === projected.draftEditId)) &&
    projected.draftEditId === authoredDraftEditId(latest.edit) &&
    (latest.admittedId === null || latest.admittedId === projected.draftId)
  );
}

/**
 * Recognizes a delayed projection of an earlier edit from this window while
 * this window still holds its newer authored edit for the same slot, so
 * rehydration keeps the newer content instead of rolling the editor back.
 */
export function staleOwnDraftProjection(
  address: DraftTakeAddress,
  current: DraftProjectionIdentity,
  projected: DraftProjectionIdentity,
): StaleOwnDraftProjection | null {
  if (
    current.draftId === null ||
    projected.draftId === null ||
    projected.draftEditId === undefined
  )
    return null;
  const latest = lastEdits.get(JSON.stringify(address));
  if (
    latest === undefined ||
    latest.edit.clearRevision !== preferenceStorage.editClearRevision()
  )
    return null;
  const targetDraftId = latest.admittedId ?? latest.edit.draftId;
  const latestEditId = authoredDraftEditId(latest.edit);
  if (isOwnComposerSnapshot(current, projected, latest))
    return {
      draftId: projected.draftId,
      draftEditId: latestEditId,
      authored: {
        submitted: latest.edit.row,
        remapped: projected.draftId !== latest.edit.draftId,
      },
    };
  if (projected.draftId !== targetDraftId) return null;
  const currentHoldsLatest =
    (latest.admittedId !== null &&
      current.draftId === latest.admittedId &&
      current.draftEditId === latestEditId) ||
    holdsInput(current, latest);
  if (!currentHoldsLatest) return null;
  if (!isEarlierOwnEdit(projected.draftEditId, latest.edit)) return null;
  return latest.admittedId === null
    ? { draftId: current.draftId, draftEditId: current.draftEditId }
    : { draftId: latest.admittedId, draftEditId: latestEditId };
}

export function occupyComposerDraft(address: DraftTakeAddress): void {
  const accountId = useAuthStore.getState().profile?.userId;
  if (accountId !== undefined)
    occupyDesktopDraftSlot(
      address,
      preferenceStorage.editClearRevision(),
      accountId,
    );
}

/**
 * A host delete took `draftId` off the address's row: main stops resolving
 * the address's edits onto it before this window's next edit asks.
 */
export function releaseDeletedDraftSlot(
  address: DraftTakeAddress,
  draftId: string,
): void {
  const accountId = useAuthStore.getState().profile?.userId;
  if (accountId !== undefined)
    releaseDesktopDraftSlot(
      address,
      draftId,
      preferenceStorage.editClearRevision(),
      accountId,
    );
}

export function authorComposerSnapshot(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
  preferencesAttached: boolean,
) {
  if (!desktopLandingSends()) return null;
  const accountId = useAuthStore.getState().profile?.userId ?? null;
  const input = createEdit(address, row);
  const answer = authorDesktopComposerDraft(
    { ...input, draftId },
    accountId,
    preferencesAttached,
  );
  // Without an account the old path only allocated and checked the ID.
  // No edit may be remembered for a later sign-in.
  if (accountId === null)
    return {
      draftId: answer.draftId,
      remapped: false,
      pendingEditId: undefined,
      draftEditId: null,
      maySchedule: answer.maySchedule,
    };
  const edit = {
    ...input,
    draftId: answer.draftId,
    row:
      draftId === null
        ? JSON.stringify({ ...row, draftId: answer.draftId })
        : input.row,
  };
  // If the reply is lost, correlate subsequent preference writes with
  // this exact submission. Only main can admit the stamp. Keep the edit
  // pending for Send and its mirror admission unconfirmed.
  const unconfirmed = answer.maySchedule === null;
  const editId = authoredDraftEditId(edit);
  const stamp = rememberEdit(edit, answer.admittedId, row);
  const remapped =
    answer.admittedId !== null && answer.admittedId !== edit.draftId;
  // A fork owes the ancestor a retract on immediate Send. An occupied
  // slot can also have unseen ownership. Keep the input until projection
  // in both cases while Send targets main's admitted slot.
  if (
    remapped &&
    (typeof row.supersedes === "string" || answer.maySchedule === false)
  )
    return {
      draftId: edit.draftId,
      draftEditId: null,
      remapped: false,
      pendingEditId: editId,
      maySchedule: false,
    };
  // Follow the confirmed slot now. A paste can finish hashing before the
  // preference projection, and its write needs this ID and stamp too.
  return {
    draftId: answer.admittedId ?? edit.draftId,
    remapped,
    draftEditId: remapped ? editId : stamp,
    pendingEditId: unconfirmed || remapped ? editId : undefined,
    maySchedule: answer.maySchedule,
  };
}

function createEdit(
  address: DraftTakeAddress,
  row: Readonly<Record<string, unknown>>,
) {
  editorId ??= uuid();
  nextEdit += 1;
  return {
    address,
    editorId,
    sequence: nextEdit,
    clearRevision: preferenceStorage.editClearRevision(),
    row: JSON.stringify(row),
  };
}

/** Publish user authorship independently of deferred preference writes. */
export function authoredDesktopDraft(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
): string | null {
  if (draftId === null || !desktopLandingSends()) return null;
  const accountId = useAuthStore.getState().profile?.userId;
  if (accountId === undefined) return null;
  const edit = { ...createEdit(address, row), draftId };
  return rememberEdit(edit, authorDesktopDraft(edit, accountId), row);
}

function rememberEdit(
  edit: AuthoredDraftEdit,
  admittedId: string | null,
  row: Readonly<Record<string, unknown>>,
): string | null {
  lastEdits.set(JSON.stringify(edit.address), {
    edit,
    admittedId,
    baseEditId: typeof row.draftEditId === "string" ? row.draftEditId : null,
  });
  return admittedId === edit.draftId ? authoredDraftEditId(edit) : null;
}

/** Name the input the editor actually submitted and the edit it saw. */
export function desktopDraftTakeSource(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
): DraftTakeSource | undefined {
  if (draftId === null || !desktopLandingSends()) return undefined;
  const clearRevision = preferenceStorage.editClearRevision();
  const latest = lastEdits.get(JSON.stringify(address));
  const projectedEditId =
    typeof row.draftEditId === "string" ? row.draftEditId : null;
  if (
    latest !== undefined &&
    latest.admittedId !== latest.edit.draftId &&
    latest.edit.draftId === draftId &&
    latest.edit.clearRevision === clearRevision &&
    latest.baseEditId === projectedEditId
  ) {
    return {
      address,
      draftId: latest.admittedId ?? draftId,
      row: JSON.stringify(row),
      clearRevision,
      observedEditId:
        latest.admittedId === null
          ? projectedEditId
          : authoredDraftEditId(latest.edit),
      pendingEdit: latest.admittedId === null ? latest.edit : undefined,
    };
  }
  return {
    address,
    draftId,
    row: JSON.stringify(row),
    clearRevision,
    observedEditId: projectedEditId,
  };
}
