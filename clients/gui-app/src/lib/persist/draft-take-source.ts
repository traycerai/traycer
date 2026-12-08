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

function isSupersededOwnEdit(
  projectedEditId: string | null,
  edit: AuthoredDraftEdit,
): boolean {
  if (projectedEditId === null) return false;
  const prefix = `${edit.editorId}:`;
  if (!projectedEditId.startsWith(prefix)) return false;
  const rawSequence = projectedEditId.slice(prefix.length);
  if (!/^\d+$/.test(rawSequence)) return false;
  const sequence = Number(rawSequence);
  return sequence > 0 && sequence <= edit.sequence;
}

function matchesLatestEdit(
  latest: LatestEdit,
  draftId: string,
  clearRevision: number,
  projectedEditId: string | null,
): boolean {
  if (latest.edit.clearRevision !== clearRevision) return false;
  if (latest.admittedId === null) {
    return (
      latest.edit.draftId === draftId && latest.baseEditId === projectedEditId
    );
  }
  const matchesId =
    latest.edit.draftId === draftId || latest.admittedId === draftId;
  const matchesEdit =
    latest.baseEditId === projectedEditId ||
    isSupersededOwnEdit(projectedEditId, latest.edit);
  return matchesId && matchesEdit;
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
    matchesLatestEdit(latest, draftId, clearRevision, projectedEditId)
  ) {
    if (latest.admittedId === null) {
      return {
        address,
        draftId,
        row: JSON.stringify(row),
        clearRevision,
        observedEditId: projectedEditId,
        pendingEdit: latest.edit,
      };
    }
    const latestEditId = authoredDraftEditId(latest.edit);
    const supersededProjection =
      projectedEditId !== latestEditId &&
      (projectedEditId !== latest.baseEditId ||
        latest.admittedId === latest.edit.draftId);
    return {
      address,
      draftId: latest.admittedId,
      row: supersededProjection ? latest.edit.row : JSON.stringify(row),
      clearRevision,
      observedEditId: latestEditId,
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
