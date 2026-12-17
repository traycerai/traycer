import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type {
  ArtifactOperationSegment,
  ArtifactSegmentChange,
} from "@/stores/composer/chat-store";

/** What a run of changes did to one document, as the person is left with it. */
export type CourierDocumentChangeKind = "created" | "edited" | "deleted";

/** One document a line stands for, once however often the run changed it. */
export interface CourierDocumentChange {
  readonly artifactId: string;
  readonly artifactKind: EpicArtifactKind;
  /** The title the run last recorded, a fallback for the live one. */
  readonly title: string | null;
  readonly change: CourierDocumentChangeKind;
  /** How many changes the runs made to it: one per card it stands for. */
  readonly changes: number;
  /** When it last changed. */
  readonly changedAt: number;
  /**
   * Everything the runs changed in it, as one diff: the first change's
   * before to the last one's after. `null` when any change was not captured.
   */
  readonly diff: ArtifactSegmentChange | null;
}

/**
 * The documents a run of changes the bot made touched, in the order the run
 * first touched each, drawn as one line in place of a card per change.
 */
export interface CourierDocuments {
  readonly documents: ReadonlyArray<CourierDocumentChange>;
}

const lines = new WeakMap<object, CourierDocuments>();

/**
 * The line a projected segment draws in place of the document changes it
 * stands for, or `null` for one that is no such line.
 */
export function courierDocumentsOf(item: object): CourierDocuments | null {
  return lines.get(item) ?? null;
}

export function markCourierDocuments<T extends object>(
  item: T,
  documents: CourierDocuments,
): T {
  lines.set(item, documents);
  return item;
}

/**
 * `documents` with the changes of `operations` folded in, as
 * {@link joinedDocumentChanges} folds a later run's.
 */
export function withDocumentChanges(
  documents: ReadonlyArray<CourierDocumentChange>,
  operations: ReadonlyArray<ArtifactOperationSegment>,
): ReadonlyArray<CourierDocumentChange> {
  return joinedDocumentChanges(
    documents,
    operations.map((operation) => ({
      artifactId: operation.artifactId,
      artifactKind: operation.artifactKind,
      title: operation.title,
      change: OPERATION_CHANGES[operation.operation],
      changes: 1,
      changedAt: operation.changedAt,
      diff: capturedChange(operation),
    })),
  );
}

/**
 * The change an operation captured whole, or `null`: a create needs what it
 * made, a delete what it removed, an edit both sides. A change missing one is
 * not shown, and leaves the document's whole diff unshown.
 */
function capturedChange(
  operation: ArtifactOperationSegment,
): ArtifactSegmentChange | null {
  const { change } = operation;
  if (change === null) return null;
  const hasBefore = change.beforeHash !== null;
  const hasAfter = change.afterHash !== null;
  switch (operation.operation) {
    case "create":
      return hasAfter ? change : null;
    case "delete":
      return hasBefore ? change : null;
    case "update":
      return hasBefore && hasAfter ? change : null;
  }
}

const OPERATION_CHANGES = {
  create: "created",
  update: "edited",
  delete: "deleted",
} as const satisfies Record<
  ArtifactOperationSegment["operation"],
  CourierDocumentChangeKind
>;

/**
 * `documents` with each of `more`, a later run's, folded in: a document
 * already listed keeps its place. One the runs created stays created through
 * later edits, and a delete takes it off the list: the person never saw it
 * exist. Any other delete is what the person is left with, whatever came
 * before.
 */
export function joinedDocumentChanges(
  documents: ReadonlyArray<CourierDocumentChange>,
  more: ReadonlyArray<CourierDocumentChange>,
): ReadonlyArray<CourierDocumentChange> {
  // By id, in the order each was first listed: a Map keeps insertion order,
  // and a document taken off and listed again goes to the end.
  const joined = new Map(
    documents.map((document) => [document.artifactId, document]),
  );
  for (const document of more) {
    const before = joined.get(document.artifactId);
    if (before === undefined) {
      joined.set(document.artifactId, document);
    } else if (before.change === "created" && document.change === "deleted") {
      joined.delete(document.artifactId);
    } else {
      joined.set(document.artifactId, {
        ...document,
        title: document.title ?? before.title,
        change: before.change === "created" ? "created" : document.change,
        changes: before.changes + document.changes,
        diff:
          before.diff === null || document.diff === null
            ? null
            : {
                beforeHash: before.diff.beforeHash,
                afterHash: document.diff.afterHash,
              },
      });
    }
  }
  return [...joined.values()];
}

/** What resolves a document's live title and its opener. */
export interface CourierDocumentDisplayInput {
  readonly artifactId: string;
  readonly artifactKind: EpicArtifactKind;
  readonly fallbackTitle: string | null;
  readonly operation: "edit" | "delete";
}

export function courierDocumentDisplayInput(
  document: CourierDocumentChange,
): CourierDocumentDisplayInput {
  return {
    artifactId: document.artifactId,
    artifactKind: document.artifactKind,
    fallbackTitle: document.title,
    operation: document.change === "deleted" ? "delete" : "edit",
  };
}
