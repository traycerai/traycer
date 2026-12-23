import { z } from "zod";

const id = z.string().min(1).max(512);
const lineageEntrySchema = z.strictObject({
  key: id,
  status: z.enum(["live", "replaced", "unresolved", "retired", "undo"]),
  sequence: z.number().int().nonnegative(),
  undoOfferId: id.optional(),
});

export const landingDraftLineageSchema = z.record(id, lineageEntrySchema);
export type LandingDraftLineage = Readonly<
  z.infer<typeof landingDraftLineageSchema>
>;

const ownershipEpoch = id.nullable().optional();
export const landingDraftLineageEditSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("link"),
    draftId: id,
    predecessor: id,
    ownershipEpoch,
    undoOfferId: id.optional(),
  }),
  z.strictObject({
    kind: z.enum(["observe-delete", "retire"]),
    draftId: id,
    ownershipEpoch,
  }),
  z.strictObject({
    kind: z.enum(["offer-undo", "finish-undo", "cancel-undo"]),
    draftId: id,
    ownershipEpoch,
    undoOfferId: id,
  }),
]);

export type LandingDraftLineageEdit = z.infer<
  typeof landingDraftLineageEditSchema
>;

function before(lineage: LandingDraftLineage, draftId: string) {
  return Object.hasOwn(lineage, draftId) ? lineage[draftId] : undefined;
}

export function lineageKey(
  lineage: LandingDraftLineage,
  draftId: string,
): string {
  return before(lineage, draftId)?.key ?? draftId;
}

export function applyLandingDraftLineageEdits(
  lineage: LandingDraftLineage,
  edits: readonly LandingDraftLineageEdit[],
): LandingDraftLineage {
  if (edits.length === 0) return lineage;
  let next = lineage;
  let sequence = Object.values(lineage).reduce(
    (latest, entry) => Math.max(latest, entry.sequence),
    0,
  );
  for (const edit of edits) {
    const original = before(next, edit.draftId);
    if (edit.kind === "link") {
      const predecessor = before(next, edit.predecessor);
      if (
        original !== undefined ||
        predecessor?.status === "retired" ||
        (edit.undoOfferId !== undefined &&
          !ownsUndoOffer(predecessor, edit.undoOfferId))
      )
        continue;
      const key = predecessor?.key ?? edit.predecessor;
      next = {
        ...next,
        [edit.predecessor]: { key, status: "replaced", sequence: ++sequence },
        [edit.draftId]: { key, status: "live", sequence: ++sequence },
      };
      continue;
    }
    if (
      (edit.kind === "finish-undo" || edit.kind === "cancel-undo") &&
      !ownsUndoOffer(original, edit.undoOfferId)
    )
      continue;
    const status = statusAfter(original?.status, edit.kind);
    if (status === undefined || status === original?.status) continue;
    next = {
      ...next,
      [edit.draftId]: {
        key: original?.key ?? edit.draftId,
        status,
        sequence: ++sequence,
        ...(edit.kind === "offer-undo"
          ? { undoOfferId: edit.undoOfferId }
          : {}),
      },
    };
  }
  return next;
}

function ownsUndoOffer(
  entry: LandingDraftLineage[string] | undefined,
  offerId: string,
): boolean {
  return entry?.status === "undo" && entry.undoOfferId === offerId;
}

/** A toast belongs to a renderer that no longer exists after a restart. */
export function settleSavedLandingUndoOffers(
  lineage: LandingDraftLineage,
  restoredRows: ReadonlySet<string>,
): LandingDraftLineage {
  let next = lineage;
  for (const [draftId, entry] of Object.entries(lineage)) {
    if (entry.status !== "undo") continue;
    next = {
      ...next,
      [draftId]: {
        key: entry.key,
        sequence: entry.sequence,
        status: restoredRows.has(draftId) ? "live" : "retired",
      },
    };
  }
  return next;
}

function statusAfter(
  prior: z.infer<typeof lineageEntrySchema>["status"] | undefined,
  kind: Exclude<LandingDraftLineageEdit["kind"], "link">,
): z.infer<typeof lineageEntrySchema>["status"] | undefined {
  if (prior === "retired" || prior === "replaced") return prior;
  switch (kind) {
    case "observe-delete":
      return prior === "undo" ? prior : "unresolved";
    case "offer-undo":
      return "undo";
    case "cancel-undo":
      return prior === "undo" ? "live" : prior;
    case "finish-undo":
      return prior === "undo" ? "retired" : prior;
    case "retire":
      return prior === "undo" ? prior : "retired";
  }
}

/** Old host deletes cannot prove that a replacement will never appear. */
const UNRESOLVED_LANDING_PICK_LIMIT = 256;

export function landingDraftKeysToPrune(
  lineage: LandingDraftLineage,
): ReadonlySet<string> {
  const live = new Set<string>();
  const retired = new Set<string>();
  const unresolved = new Map<string, number>();
  for (const { key, sequence, status } of Object.values(lineage)) {
    if (status === "live" || status === "undo") live.add(key);
    if (status === "retired") retired.add(key);
    if (status === "unresolved") {
      unresolved.set(key, Math.max(unresolved.get(key) ?? 0, sequence));
    }
  }
  const pending = [...unresolved]
    .filter(([key]) => !live.has(key))
    .sort((a, b) => b[1] - a[1]);
  return new Set([
    ...[...retired].filter((key) => !live.has(key) && !unresolved.has(key)),
    ...pending.slice(UNRESOLVED_LANDING_PICK_LIMIT).map(([key]) => key),
  ]);
}
