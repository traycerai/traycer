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
