import type { DraftPublication } from "@traycer/protocol/host";

/** Names the cloud where a listing of a computer names its draft store. */
export const CLOUD_DRAFT_STORE_ID = "5c0d1f5e-6d0b-4f0e-9a53-6b1d2f7c8e41";

/**
 * Who numbers a draft's revisions: `"cloud"` for the person's cloud drafts,
 * absent for the computer the draft is for. Both count from 1, so a revision
 * is only ever compared with one of the same numbering. A draft at revision 0
 * has none yet.
 */
export interface DraftNumbering {
  readonly numberedBy?: "cloud" | undefined;
}

/** Whose count a revision is: a computer's own, or the cloud's for it. */
export interface DraftNumberingLine extends DraftNumbering {
  readonly ownerHostId: string | null;
}

export function sameDraftNumbering(
  left: DraftNumbering,
  right: DraftNumbering,
): boolean {
  return left.numberedBy === right.numberedBy;
}

/** Whether an acknowledged revision counts on from the one a draft holds. */
export function continuesDraftNumbering(
  held: DraftNumbering & { readonly hostRevision: number },
  acknowledged: DraftNumbering,
): boolean {
  return held.hostRevision === 0 || sameDraftNumbering(held, acknowledged);
}

/**
 * The revision of a held draft that is in the cloud, as far as this device
 * knows. A copy says it was made of that one, so a later text of the draft
 * stays when the copy replaces it.
 */
export function heldCloudRevision(
  held: DraftNumbering & {
    readonly hostRevision: number;
    readonly publication?: DraftPublication | null;
  },
): number | undefined {
  return held.numberedBy === "cloud"
    ? held.hostRevision
    : (held.publication?.publishedRevision ?? undefined);
}

export function parseDraftNumbering(value: unknown): DraftNumbering {
  return value === "cloud" ? { numberedBy: "cloud" } : {};
}

export function parseSupersedesRevision(value: unknown): {
  readonly supersedesRevision?: number;
} {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? { supersedesRevision: value }
    : {};
}

/**
 * Whether the draft held in a chat, a question or a dialog gives way to
 * `document`, which is for the same place. One with another id does so only to
 * the draft that replaced it: two drafts for one place are two texts. The cloud
 * goes on naming what a draft replaced, so there it can arrive after edits here,
 * and those stay a draft of their own.
 */
export function givesWayToDraft(
  held: {
    readonly draftId: string;
    readonly generation: number;
    readonly syncedGeneration: number;
  },
  document: DraftNumbering & {
    readonly draftId: string;
    readonly supersedes: string | null;
  },
): boolean {
  if (held.draftId === document.draftId) return true;
  return (
    document.supersedes === held.draftId &&
    (document.numberedBy === undefined ||
      held.generation <= held.syncedGeneration)
  );
}

/** Puts a held draft into a place's numbering. */
export interface DraftRenumbering extends DraftNumbering {
  readonly hostRevision: number;
  /** The text here is not what that revision holds, so it has to be saved. */
  readonly unsaved: boolean;
}

/** The revision fields a renumbered draft gets, in every store. */
export function renumberedDraftFields({
  hostRevision,
  numberedBy,
}: DraftRenumbering): {
  readonly hostRevision: number;
  readonly numberedBy: "cloud" | undefined;
} {
  return { hostRevision, numberedBy };
}

/** Makes a saved draft one with unsaved edits; an unsaved one already is. */
export function unsavedDraftFields(
  draft: { readonly generation: number; readonly syncedGeneration: number },
  { unsaved }: DraftRenumbering,
): { readonly generation?: number } {
  return unsaved && draft.generation <= draft.syncedGeneration
    ? { generation: draft.syncedGeneration + 1 }
    : {};
}
