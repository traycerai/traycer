import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import type {
  EpicIndexArtifact,
  EpicIndexFolderParent,
  EpicIndexPinnedRow,
  EpicIndexPosition,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import { isMarkdownArtifactKind } from "./node-display";
import type { ArtifactIndexSelectionState } from "@/stores/epics/artifact-index/artifact-index-selection";
import { isArtifactIndexRowSelected } from "@/stores/epics/artifact-index/artifact-index-selection";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexLevelRowAt,
  isHeldRangeCurrent,
  type ArtifactIndexState,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexTreeLayout } from "@/stores/epics/artifact-index/artifact-index-tree";

export type IndexExportEligibility =
  | { readonly kind: "eligible" | "ineligible" }
  | { readonly kind: "unknown"; readonly evidence: string };

interface SelectionEvidence {
  readonly state: ArtifactIndexState;
  readonly selection: ArtifactIndexSelectionState;
  readonly layout: ArtifactIndexTreeLayout;
  readonly sort: EpicIndexSort;
}

type IncludedKind = EpicIndexArtifact["kind"] | "absent" | null;

interface IncludedEvidence {
  readonly kind: IncludedKind;
  readonly conflict: readonly (string | null)[];
}

function placementOf(artifact: EpicIndexArtifact): readonly (string | null)[] {
  return [
    artifact.kind,
    artifact.parentId,
    artifact.folderName,
    artifact.relativePath,
    artifact.layout,
  ];
}

function conflictingPlacement(
  range: EpicIndexArtifact,
  pin: EpicIndexArtifact,
): readonly (string | null)[] {
  const previous = placementOf(range);
  const current = placementOf(pin);
  return current.some((value, index) => value !== previous[index])
    ? [...previous, ...current]
    : [];
}

function heldArtifact(
  state: ArtifactIndexState,
  layout: ArtifactIndexTreeLayout,
  id: string,
): EpicIndexArtifact | null {
  const place = layout.currentArtifacts.get(id);
  if (place === undefined) return null;
  const level = indexLevelOf(state, place.level);
  if (level?.coverage.state !== "covered") return null;
  const held = indexLevelRowAt(level, place.offset);
  return held?.current === true &&
    held.row.row === "artifact" &&
    held.row.artifact.id === id
    ? held.row.artifact
    : null;
}

function readIncluded(input: SelectionEvidence, id: string): IncludedEvidence {
  const { state, layout } = input;
  const pin = state.pins[id]?.answer;
  if (pin?.state === "deleted" || pin?.state === "unknownId") {
    return { kind: "absent", conflict: [] };
  }
  const held = heldArtifact(state, layout, id);
  if (pin?.state !== "live") return { kind: held?.kind ?? null, conflict: [] };
  const { artifact } = pin.row;
  const conflict = held === null ? [] : conflictingPlacement(held, artifact);
  return { kind: conflict.length === 0 ? artifact.kind : null, conflict };
}

interface PositionEvidence {
  readonly complete: boolean;
  readonly revision: string | null;
  readonly conflicts: readonly (readonly (string | null)[])[];
}

function pinPositionKey(row: EpicIndexPinnedRow): string {
  const direct = row.ancestors.at(-1);
  const owner = row.ancestors.findLast((step) => step.step === "artifact");
  const parent: EpicIndexFolderParent =
    owner === undefined
      ? { kind: "root" }
      : { kind: "artifact", artifactId: owner.id };
  return epicIndexSelectionPositionKey(
    direct?.step === "folder"
      ? { kind: "folder", parent, path: direct.path }
      : parent,
  );
}

function selectedPositionRow(
  state: ArtifactIndexState,
  row: EpicIndexArtifact,
  positionKey: string,
  pinsInRange: Set<string>,
): IncludedEvidence {
  const pin = state.pins[row.id]?.answer;
  if (pin?.state === "deleted" || pin?.state === "unknownId") {
    return { kind: "absent", conflict: [] };
  }
  if (pin?.state !== "live") return { kind: row.kind, conflict: [] };
  const currentPosition = pinPositionKey(pin.row);
  if (currentPosition !== positionKey) {
    return {
      kind: null,
      conflict: [currentPosition, ...placementOf(pin.row.artifact)],
    };
  }
  pinsInRange.add(row.id);
  const conflict = conflictingPlacement(row, pin.row.artifact);
  return { kind: conflict.length === 0 ? row.kind : null, conflict };
}

function addMarkdownAtPosition(
  input: SelectionEvidence,
  position: EpicIndexPosition,
  markdown: Set<string>,
  pinsInRange: Set<string>,
): PositionEvidence {
  const { state, selection, sort } = input;
  const level = indexLevelOf(state, canonicalIndexLevelKey({ position, sort }));
  if (level?.coverage.state !== "covered" || level.revision === null) {
    return { complete: false, revision: null, conflicts: [] };
  }

  const positionKey = epicIndexSelectionPositionKey(position);
  let heldArtifacts = 0;
  const conflicts: Array<readonly (string | null)[]> = [];
  for (const range of level.ranges) {
    if (!isHeldRangeCurrent(level, range)) continue;
    for (const row of range.rows) {
      if (row.row !== "artifact") continue;
      heldArtifacts += 1;
      const { id } = row.artifact;
      if (!isArtifactIndexRowSelected(selection, id, positionKey)) continue;
      const { kind, conflict } = selectedPositionRow(
        state,
        row.artifact,
        positionKey,
        pinsInRange,
      );
      if (conflict.length > 0) conflicts.push([id, ...conflict]);
      if (isMarkdownArtifactKind(kind)) markdown.add(id);
      if (markdown.size === 2) {
        return { complete: false, revision: level.revision, conflicts };
      }
    }
  }

  return {
    complete:
      conflicts.length === 0 &&
      level.total !== null &&
      level.folders !== null &&
      heldArtifacts === level.total - level.folders,
    revision: level.revision,
    conflicts,
  };
}

function pinsOutsideSelectedRanges(
  input: SelectionEvidence,
  pinsInRange: ReadonlySet<string>,
): readonly (readonly (string | null)[])[] {
  const { state, selection } = input;
  const pending: Array<readonly (string | null)[]> = [];
  if (selection.positions.size === 0) return pending;
  for (const pin of Object.values(state.pins)) {
    if (pin.answer?.state !== "live") continue;
    const { row } = pin.answer;
    const { id, kind } = row.artifact;
    if (!isMarkdownArtifactKind(kind) || pinsInRange.has(id)) continue;
    const key = pinPositionKey(row);
    if (
      selection.positions.has(key) &&
      isArtifactIndexRowSelected(selection, id, key)
    ) {
      // The pin can announce a move before the new level's revision arrives.
      // Ask the peer when its newer placement is absent from the held range.
      pending.push([id, key, ...placementOf(row.artifact)]);
    }
  }
  return pending;
}

/** During a hold, the rows the tree can still draw can prove a positive offer. */
export function hasHeldMarkdownExportPair(
  layout: ArtifactIndexTreeLayout,
  selection: ArtifactIndexSelectionState["selection"],
): boolean {
  const include = new Set(selection.include);
  const exclude = new Set(selection.exclude);
  const positions = new Set(
    selection.positions.map(epicIndexSelectionPositionKey),
  );
  const markdown = new Set<string>();
  for (const { level } of layout.levels.values()) {
    if (level.drawn === null) continue;
    const selectedLevel = positions.has(
      epicIndexSelectionPositionKey(level.key.position),
    );
    for (const {
      offset,
      at: { row },
    } of level.drawn.loadedRows()) {
      if (offset >= level.size) break;
      if (row.row !== "artifact") continue;
      const { id, kind } = row.artifact;
      if (
        isMarkdownArtifactKind(kind) &&
        (include.has(id) || (selectedLevel && !exclude.has(id)))
      ) {
        markdown.add(id);
        if (markdown.size === 2) return true;
      }
    }
  }
  return false;
}

/** A local negative needs evidence for every include and every selected level. */
export function inspectIndexExportEligibility(
  input: SelectionEvidence,
): IndexExportEligibility {
  const { state, selection } = input;
  const { include, positions } = selection.selection;
  if (positions.length === 0 && include.length < 2)
    return { kind: "ineligible" };
  if (!state.indexConfirmed) return { kind: "unknown", evidence: "" };

  const markdown = new Set<string>();
  const included: IncludedEvidence[] = [];
  for (const id of include) {
    const evidence = readIncluded(input, id);
    included.push(evidence);
    if (isMarkdownArtifactKind(evidence.kind)) markdown.add(id);
    if (markdown.size === 2) return { kind: "eligible" };
  }

  const levels: PositionEvidence[] = [];
  const pinsInRange = new Set<string>();
  for (const position of positions) {
    levels.push(addMarkdownAtPosition(input, position, markdown, pinsInRange));
    if (markdown.size === 2) return { kind: "eligible" };
  }
  const unplacedPins = pinsOutsideSelectedRanges(input, pinsInRange);
  if (
    unplacedPins.length === 0 &&
    included.every((evidence) => evidence.kind !== null) &&
    levels.every((level) => level.complete)
  ) {
    return { kind: "ineligible" };
  }
  return {
    kind: "unknown",
    evidence: JSON.stringify([
      state.deletionsCue,
      included,
      levels,
      unplacedPins,
      [...markdown],
    ]),
  };
}
