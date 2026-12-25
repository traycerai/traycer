import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { CourierDocumentChange } from "@/components/courier/courier-documents";

/** How many created documents a line names before it counts the rest. */
const NAMED_CREATED = 3;

/** One row of a line: a verb, then the documents named or counted. */
export type CourierDocumentsRow =
  | {
      readonly verb: "Created" | "Updated" | "Deleted";
      readonly named: ReadonlyArray<CourierDocumentChange>;
      /** How many more it counts after the names: "and 2 others". */
      readonly others: number;
    }
  | {
      readonly verb: "Updated" | "Deleted";
      readonly count: number;
      /** "tickets" when every document is one, else "documents". */
      readonly noun: string;
    };

const PLURAL_NOUNS: Readonly<Record<EpicArtifactKind, string>> = {
  spec: "specs",
  ticket: "tickets",
  story: "stories",
  review: "reviews",
  html: "pages",
  canvas: "canvases",
  file: "files",
};

/**
 * What a line says, a row per kind of change, in this order: what the run
 * created, named (past three, two and a count); what it only edited, and what
 * it deleted, each named when it is one document and counted when several.
 */
export function courierDocumentsRows(
  documents: ReadonlyArray<CourierDocumentChange>,
): ReadonlyArray<CourierDocumentsRow> {
  const created = documents.filter((document) => document.change === "created");
  const rows: CourierDocumentsRow[] = [];
  if (created.length > 0) {
    const named =
      created.length > NAMED_CREATED
        ? created.slice(0, NAMED_CREATED - 1)
        : created;
    rows.push({
      verb: "Created",
      named,
      others: created.length - named.length,
    });
  }
  for (const [verb, change] of [
    ["Updated", "edited"],
    ["Deleted", "deleted"],
  ] as const) {
    const changed = documents.filter((document) => document.change === change);
    if (changed.length === 1) rows.push({ verb, named: changed, others: 0 });
    if (changed.length > 1) {
      const kinds = new Set(changed.map((document) => document.artifactKind));
      const [kind] = kinds;
      rows.push({
        verb,
        count: changed.length,
        noun: kinds.size === 1 ? PLURAL_NOUNS[kind] : "documents",
      });
    }
  }
  return rows;
}

const CHANGE_ORDER = { created: 0, edited: 1, deleted: 2 };

/**
 * The documents a line stands for, in the list it opens: new ones first, in
 * the order they were made, then the edited and the deleted ones, the most
 * recently changed first.
 */
export function courierDocumentsListOrder(
  documents: ReadonlyArray<CourierDocumentChange>,
): ReadonlyArray<CourierDocumentChange> {
  return documents.toSorted((a, b) => {
    const byChange = CHANGE_ORDER[a.change] - CHANGE_ORDER[b.change];
    if (byChange !== 0 || a.change === "created") return byChange;
    return b.changedAt - a.changedAt;
  });
}

/** A line and the list it opens, worked out once for both and for find. */
export interface CourierDocumentsLayout {
  readonly rows: ReadonlyArray<CourierDocumentsRow>;
  /** `namedInLine`: find counts the document there, and passes over it here. */
  readonly list: ReadonlyArray<{
    readonly document: CourierDocumentChange;
    readonly namedInLine: boolean;
  }>;
}

export function courierDocumentsLayout(
  documents: ReadonlyArray<CourierDocumentChange>,
): CourierDocumentsLayout {
  const rows = courierDocumentsRows(documents);
  const named = documentsNamedIn(rows);
  return {
    rows,
    list: courierDocumentsListOrder(documents).map((document) => ({
      document,
      namedInLine: named.includes(document),
    })),
  };
}

export function documentsNamedIn(
  rows: ReadonlyArray<CourierDocumentsRow>,
): ReadonlyArray<CourierDocumentChange> {
  return rows.flatMap((row) => ("named" in row ? row.named : []));
}

/** What a list row says on its right about the document's changes. */
export function courierDocumentTag(document: CourierDocumentChange): string {
  if (document.change === "created") return "New";
  if (document.change === "deleted") return "Deleted";
  return document.changes > 1 ? `${String(document.changes)} edits` : "Edited";
}
