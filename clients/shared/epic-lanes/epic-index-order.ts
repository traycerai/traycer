/**
 * A level's order on `epic.index.subscribe` ("Levels" in
 * `protocol/src/host/epic/index-subscribe.ts`): folder rows first, by name,
 * then artifact rows by the sort field, ties by artifact id ascending.
 *
 * The collation is fixed so the serving computer, the app's own placement of
 * a pending row and any test agree on offsets: NFC, then the `toLowerCase()`
 * forms by UTF-16 code unit, then the NFC forms by code unit. No locale.
 */
import type {
  EpicIndexArtifact,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";

function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The fixed name collation, for folder names and titles. */
function compareEpicIndexNames(a: string, b: string): number {
  const nfcA = a.normalize("NFC");
  const nfcB = b.normalize("NFC");
  const folded = byCodeUnit(nfcA.toLowerCase(), nfcB.toLowerCase());
  return folded !== 0 ? folded : byCodeUnit(nfcA, nfcB);
}

/** Two artifacts under `sort`; the direction flips the field, never the tie. */
export function compareEpicIndexArtifacts(
  a: EpicIndexArtifact,
  b: EpicIndexArtifact,
  sort: EpicIndexSort,
): number {
  const sign = sort.direction === "asc" ? 1 : -1;
  let byField: number;
  switch (sort.field) {
    case "updated":
      byField = a.updatedAt - b.updatedAt;
      break;
    case "created":
      byField = a.createdAt - b.createdAt;
      break;
    case "name":
      byField = compareEpicIndexNames(a.title, b.title);
      break;
  }
  if (byField !== 0) return sign * Math.sign(byField);
  return byCodeUnit(a.id, b.id);
}

/** Two folders: by name, the direction only under a name sort; ties by path. */
export function compareEpicIndexFolders(
  a: { readonly name: string; readonly path: string },
  b: { readonly name: string; readonly path: string },
  sort: EpicIndexSort,
): number {
  const sign = sort.field === "name" && sort.direction === "desc" ? -1 : 1;
  const byName = compareEpicIndexNames(a.name, b.name);
  if (byName !== 0) return sign * byName;
  return byCodeUnit(a.path, b.path);
}
