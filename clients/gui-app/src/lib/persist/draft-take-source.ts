import { v4 as uuid } from "uuid";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
  DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { authoredDraftEditId } from "@traycer-clients/shared/draft-take-operations";
import { scopedComposerDraftKey } from "@traycer-clients/shared/chat-draft-address";
import type {
  ChatDraftRestoreClaim,
  DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  authorDesktopDraft,
  desktopLandingSends,
  occupyDesktopDraftSlot,
  releaseDesktopDraftSlot,
  restoreDesktopDraft,
  type DesktopDraftRestore,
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
  if (projected.draftId !== targetDraftId) return null;
  const latestEditId = authoredDraftEditId(latest.edit);
  const currentHoldsLatest =
    (latest.admittedId !== null &&
      current.draftId === latest.admittedId &&
      current.draftEditId === latestEditId) ||
    (current.draftId === latest.edit.draftId &&
      (current.draftEditId ?? null) === latest.baseEditId);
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
      address.kind === "chat-composer"
        ? { ...address, key: scopedComposerDraftKey(accountId, address.key) }
        : address,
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

/**
 * A prompt put back into the slot at `address` from outside its editor, as
 * main admits it: over `expected`, the slot as the restore read it before
 * writing, and saving `claim` with the row. Authored as a keystroke
 * is, so the window's later edits and stale projections order after it.
 */
export function restoredDesktopDraft(
  address: DraftTakeAddress,
  row: Readonly<Record<string, unknown>> & { readonly draftId: string },
  observed: {
    readonly expected: DraftRestoreExpectation;
    readonly legacyComposerRow: string | undefined;
  },
  claim: ChatDraftRestoreClaim | null,
): DesktopDraftRestore {
  const { expected, legacyComposerRow } = observed;
  const accountId = useAuthStore.getState().profile?.userId;
  if (accountId === undefined) return { kind: "refused" };
  editorId ??= uuid();
  nextEdit += 1;
  const draftId = expected.kind === "row" ? expected.draftId : row.draftId;
  const edit = {
    address,
    draftId,
    editorId,
    sequence: nextEdit,
    clearRevision: preferenceStorage.editClearRevision(),
    row: JSON.stringify({ ...row, draftId }),
    ...(legacyComposerRow === undefined ? {} : { legacyComposerRow }),
  };
  const answer = restoreDesktopDraft(edit, accountId, expected, claim);
  if (answer.kind === "restored")
    lastEdits.set(JSON.stringify(address), {
      edit,
      admittedId: answer.draftId,
      baseEditId: expected.kind === "row" ? expected.editId : null,
    });
  return answer;
}

/** Publish user authorship independently of deferred preference writes. */
export function authoredDesktopDraft(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
  legacyComposerRow: string | undefined,
): string | null {
  if (draftId === null || !desktopLandingSends()) return null;
  const accountId = useAuthStore.getState().profile?.userId;
  if (accountId === undefined) return null;
  editorId ??= uuid();
  nextEdit += 1;
  const edit = {
    address,
    draftId,
    editorId,
    sequence: nextEdit,
    clearRevision: preferenceStorage.editClearRevision(),
    row: JSON.stringify(row),
    ...(legacyComposerRow === undefined ? {} : { legacyComposerRow }),
  };
  const admittedId = authorDesktopDraft(edit, accountId);
  lastEdits.set(JSON.stringify(address), {
    edit,
    admittedId,
    baseEditId: typeof row.draftEditId === "string" ? row.draftEditId : null,
  });
  return admittedId === draftId ? authoredDraftEditId(edit) : null;
}

/** Name the input the editor actually submitted and the edit it saw. */
export function desktopDraftTakeSource(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
  legacyComposerRow: string | undefined,
): DraftTakeSource | undefined {
  if (draftId === null || !desktopLandingSends()) return undefined;
  const clearRevision = preferenceStorage.editClearRevision();
  const latest = lastEdits.get(JSON.stringify(address));
  const legacy = legacyComposerRow === undefined ? {} : { legacyComposerRow };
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
      ...legacy,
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
    ...legacy,
    observedEditId: projectedEditId,
  };
}
