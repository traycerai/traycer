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

const lastEdits = new Map<string, LatestEdit>();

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

/** Publish user authorship independently of deferred preference writes. */
export function authoredDesktopDraft(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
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
): DraftTakeSource | undefined {
  if (draftId === null || !desktopLandingSends()) return undefined;
  const clearRevision = preferenceStorage.editClearRevision();
  const latest = lastEdits.get(JSON.stringify(address));
  const projectedEditId =
    typeof row.draftEditId === "string" ? row.draftEditId : null;
  if (
    latest !== undefined &&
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
