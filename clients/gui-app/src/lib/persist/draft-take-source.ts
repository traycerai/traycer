import { v4 as uuid } from "uuid";
import {
  isStampedDraftKey,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import type {
  AuthoredDraftEdit,
  DraftTakeAddress,
  DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import { authoredDraftEditId } from "@traycer-clients/shared/draft-take-operations";
import type {
  ChatDraftRestoreClaim,
  DraftRestoreExpectation,
} from "@traycer-clients/shared/landing-send-operations";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  authorDesktopDraft,
  desktopLandingSends,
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

function takeOwnerId(): string | null {
  return currentDraftOwner() ?? useAuthStore.getState().profile?.userId ?? null;
}

function stampedTakeAddress(
  address: DraftTakeAddress,
  owner: string,
): DraftTakeAddress {
  return {
    kind: address.kind,
    key: isStampedDraftKey(address.key)
      ? address.key
      : stampDraftKey(owner, address.key),
  };
}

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

function matchesLatestAuthoredEdit(
  latest: LatestEdit,
  current: DraftProjectionIdentity,
  latestEditId: string,
): boolean {
  if (
    latest.admittedId !== null &&
    current.draftId === latest.admittedId &&
    current.draftEditId === latestEditId
  ) {
    return true;
  }
  return (
    current.draftId === latest.edit.draftId &&
    (current.draftEditId ?? null) === latest.baseEditId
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
  const owner = takeOwnerId();
  if (owner === null) return null;
  const latest = lastEdits.get(
    JSON.stringify(stampedTakeAddress(address, owner)),
  );
  if (
    latest === undefined ||
    latest.edit.clearRevision !== preferenceStorage.editClearRevision()
  )
    return null;
  const targetDraftId = latest.admittedId ?? latest.edit.draftId;
  if (projected.draftId !== targetDraftId) return null;
  const latestEditId = authoredDraftEditId(latest.edit);
  if (!matchesLatestAuthoredEdit(latest, current, latestEditId)) return null;
  if (!isEarlierOwnEdit(projected.draftEditId, latest.edit)) return null;
  return latest.admittedId === null
    ? { draftId: current.draftId, draftEditId: current.draftEditId }
    : { draftId: latest.admittedId, draftEditId: latestEditId };
}

/**
 * A host delete took `draftId` off the address's row: main stops resolving
 * the address's edits onto it before this window's next edit asks.
 */
export function releaseDeletedDraftSlot(
  {
    expectedEditId,
    expectedHostRevision,
    ...address
  }: DraftTakeAddress & {
    readonly expectedEditId?: string | undefined;
    readonly expectedHostRevision?: number;
  },
  draftId: string,
): boolean {
  const accountId = takeOwnerId();
  return (
    accountId !== null &&
    releaseDesktopDraftSlot({
      address: stampedTakeAddress(address, accountId),
      draftId,
      clearRevision: preferenceStorage.editClearRevision(),
      accountId,
      ...(expectedEditId && { expectedEditId, expectedHostRevision }),
    })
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
  expected: DraftRestoreExpectation,
  claim: ChatDraftRestoreClaim | null,
): DesktopDraftRestore {
  const accountId = takeOwnerId();
  if (accountId === null) return { kind: "refused" };
  const stamped = stampedTakeAddress(address, accountId);
  editorId ??= uuid();
  nextEdit += 1;
  const draftId =
    expected.kind === "row" && !expected.replaceDeleted
      ? expected.draftId
      : row.draftId;
  const edit = {
    address: stamped,
    draftId,
    editorId,
    sequence: nextEdit,
    clearRevision: preferenceStorage.editClearRevision(),
    row: JSON.stringify({ ...row, draftId }),
  };
  const answer = restoreDesktopDraft(edit, accountId, expected, claim);
  if (answer.kind === "restored")
    lastEdits.set(JSON.stringify(stamped), {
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
  before: unknown,
) {
  if (draftId === null || !desktopLandingSends()) return null;
  const accountId = takeOwnerId();
  if (accountId === null) return null;
  const stamped = stampedTakeAddress(address, accountId);
  editorId ??= uuid();
  nextEdit += 1;
  const edit = {
    address: stamped,
    draftId,
    editorId,
    sequence: nextEdit,
    clearRevision: preferenceStorage.editClearRevision(),
    row: JSON.stringify(row),
    before: JSON.stringify(before),
  };
  const answer = authorDesktopDraft(edit, accountId);
  const admittedId = answer?.draftId ?? null;
  lastEdits.set(JSON.stringify(stamped), {
    edit,
    admittedId,
    baseEditId: typeof row.draftEditId === "string" ? row.draftEditId : null,
  });
  return admittedId === draftId || answer?.joined
    ? {
        draftEditId: authoredDraftEditId(edit),
        saving: answer?.saving,
        joined: answer?.joined,
      }
    : null;
}

function remappedEdit(
  stamped: DraftTakeAddress,
  draftId: string,
  projectedEditId: string | null,
  clearRevision: number,
): LatestEdit | undefined {
  const latest = lastEdits.get(JSON.stringify(stamped));
  if (
    latest !== undefined &&
    latest.admittedId !== latest.edit.draftId &&
    latest.edit.draftId === draftId &&
    latest.edit.clearRevision === clearRevision &&
    latest.baseEditId === projectedEditId
  ) {
    return latest;
  }
  return undefined;
}

/** Receipts can arrive before main projects the slot it admitted. Resolve
 * the same edit as a take, without serializing the editor in a selector. */
export function newChatDraftSlotId(
  owner: string | null,
  epicId: string,
  patch: DraftProjectionIdentity | undefined,
): string | null {
  if (!patch || patch.draftId === null) return null;
  if (owner === null || !desktopLandingSends()) return patch.draftId;
  const latest = remappedEdit(
    stampedTakeAddress({ kind: "new-chat", key: epicId }, owner),
    patch.draftId,
    patch.draftEditId ?? null,
    preferenceStorage.editClearRevision(),
  );
  return latest?.admittedId ?? patch.draftId;
}

function startedOnRetiredDraftText(
  row: Readonly<Record<string, unknown>>,
): boolean {
  if (row.desktopStaleDisplayedDraft === true) return true;
  const base = row.desktopEditBase;
  if (!isRecord(base) || !Array.isArray(base.content)) {
    return false;
  }
  return base.content.some((block: unknown) => {
    if (!isRecord(block)) return false;
    if (block.type !== "paragraph") return true;
    if (!Array.isArray(block.content)) return false;
    return block.content.some((node: unknown) => {
      if (!isRecord(node)) return false;
      return (
        node.type !== "text" ||
        (typeof node.text === "string" && node.text.length > 0)
      );
    });
  });
}

/** Name the input the editor actually submitted and the edit it saw. */
export function desktopDraftTakeSource(
  address: DraftTakeAddress,
  draftId: string | null,
  row: Readonly<Record<string, unknown>>,
): DraftTakeSource | undefined {
  if (draftId === null || !desktopLandingSends()) return undefined;
  const owner = takeOwnerId();
  if (owner === null) return undefined;
  const stamped = stampedTakeAddress(address, owner);
  const clearRevision = preferenceStorage.editClearRevision();
  const projectedEditId =
    typeof row.draftEditId === "string" ? row.draftEditId : null;
  const { desktopStaleDisplayedDraft: _staleFlag, ...cleanRow } = row;
  const latest = startedOnRetiredDraftText(row)
    ? undefined
    : remappedEdit(stamped, draftId, projectedEditId, clearRevision);
  if (latest !== undefined) {
    return {
      address: stamped,
      draftId: latest.admittedId ?? draftId,
      row: JSON.stringify(cleanRow),
      clearRevision,
      observedEditId:
        latest.admittedId === null
          ? projectedEditId
          : authoredDraftEditId(latest.edit),
      pendingEdit: latest.admittedId === null ? latest.edit : undefined,
    };
  }
  return {
    address: stamped,
    draftId,
    row: JSON.stringify(cleanRow),
    clearRevision,
    observedEditId: projectedEditId,
  };
}
