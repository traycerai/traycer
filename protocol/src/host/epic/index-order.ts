/**
 * The orders `epic.index.subscribe` fixes ("Levels" in `./index-subscribe.ts`)
 * and the activity order `epic.index.searchTitles` ranks by
 * (`./index-questions.ts`), as the one copy every sorter imports: the serving
 * computer, the pool and the app must agree on offsets to the row.
 *
 * - **Names** (folder names and titles): NFC, then the `toLowerCase()` forms
 *   by UTF-16 code unit, then the NFC forms by code unit. No locale.
 * - **Artifact rows**: by the sort field, the direction flipping the field
 *   only; ties by artifact id ascending in both directions.
 * - **Folder rows**: by name, the direction applying only under a name sort;
 *   ties by full path.
 * - **Activity**: length first (shorter is lower), then code unit.
 *
 * A level of thousands of rows cannot normalise a name on every compare, so
 * each order has a key computed once per row and a compare over keys; the
 * compares over plain values are defined through the keys, so there is one
 * rule. Keys are plain data, strings and numbers only, so they cross
 * `postMessage` between threads unchanged.
 */
import type { EpicIndexActivity } from "./index-questions";
import type { EpicIndexArtifact, EpicIndexSort } from "./index-subscribe";

function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** A name under the fixed collation, computed once per name. */
export interface EpicIndexNameKey {
  /** `nfc.toLowerCase()`: compared first. */
  readonly folded: string;
  /** `name.normalize("NFC")`: breaks a tie between folded forms. */
  readonly nfc: string;
}

export function epicIndexNameKey(name: string): EpicIndexNameKey {
  const nfc = name.normalize("NFC");
  return { folded: nfc.toLowerCase(), nfc };
}

export function compareEpicIndexNameKeys(
  a: EpicIndexNameKey,
  b: EpicIndexNameKey,
): number {
  const byFolded = byCodeUnit(a.folded, b.folded);
  return byFolded !== 0 ? byFolded : byCodeUnit(a.nfc, b.nfc);
}

export function compareEpicIndexNames(a: string, b: string): number {
  return compareEpicIndexNameKeys(epicIndexNameKey(a), epicIndexNameKey(b));
}

/** What an artifact row sorts by. */
export interface EpicIndexArtifactSortKey {
  readonly id: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly title: EpicIndexNameKey;
}

export function epicIndexArtifactSortKey(
  artifact: EpicIndexArtifact,
): EpicIndexArtifactSortKey {
  return {
    id: artifact.id,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
    title: epicIndexNameKey(artifact.title),
  };
}

/** The field by `sort`, the direction flipping it; ties by id ascending. */
export function compareEpicIndexArtifactSortKeys(
  a: EpicIndexArtifactSortKey,
  b: EpicIndexArtifactSortKey,
  sort: EpicIndexSort,
): number {
  let byField: number;
  switch (sort.field) {
    case "updated":
      byField = Math.sign(a.updatedAt - b.updatedAt);
      break;
    case "created":
      byField = Math.sign(a.createdAt - b.createdAt);
      break;
    case "name":
      byField = compareEpicIndexNameKeys(a.title, b.title);
      break;
  }
  if (byField !== 0) return sort.direction === "asc" ? byField : -byField;
  return byCodeUnit(a.id, b.id);
}

export function compareEpicIndexArtifacts(
  a: EpicIndexArtifact,
  b: EpicIndexArtifact,
  sort: EpicIndexSort,
): number {
  return compareEpicIndexArtifactSortKeys(
    epicIndexArtifactSortKey(a),
    epicIndexArtifactSortKey(b),
    sort,
  );
}

/** What a folder row sorts by. */
export interface EpicIndexFolderSortKey {
  readonly name: EpicIndexNameKey;
  /** The folder's full path, which breaks a tie between equal names. */
  readonly path: string;
}

export function epicIndexFolderSortKey(folder: {
  readonly name: string;
  readonly path: string;
}): EpicIndexFolderSortKey {
  return { name: epicIndexNameKey(folder.name), path: folder.path };
}

/** By name, the direction applying only under a name sort; ties by path. */
export function compareEpicIndexFolderSortKeys(
  a: EpicIndexFolderSortKey,
  b: EpicIndexFolderSortKey,
  sort: EpicIndexSort,
): number {
  const byName = compareEpicIndexNameKeys(a.name, b.name);
  if (byName !== 0) {
    return sort.field === "name" && sort.direction === "desc"
      ? -byName
      : byName;
  }
  return byCodeUnit(a.path, b.path);
}

export function compareEpicIndexFolders(
  a: { readonly name: string; readonly path: string },
  b: { readonly name: string; readonly path: string },
  sort: EpicIndexSort,
): number {
  return compareEpicIndexFolderSortKeys(
    epicIndexFolderSortKey(a),
    epicIndexFolderSortKey(b),
    sort,
  );
}

/** Two activities of one task: shorter is lower, then by code unit. */
export function compareEpicIndexActivity(
  a: EpicIndexActivity,
  b: EpicIndexActivity,
): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return byCodeUnit(a, b);
}
