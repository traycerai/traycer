import { identityOf } from "@/stores/epics/open-epic/lane-write-evidence";
import type { LaneChainLink } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexTreeLayout } from "@/stores/epics/artifact-index/artifact-index-tree";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";

export type IndexedArtifactRow = Extract<
  EpicIndexLevelRow,
  { row: "artifact" }
>;

interface SidebarIndexSource {
  /** The sidebar instance that published it; only that one withdraws it. */
  readonly owner: string;
  readonly session: ArtifactIndexSession;
  readonly layout: ArtifactIndexTreeLayout;
}

const sidebars = new Map<string, SidebarIndexSource>();
const listeners = new Set<() => void>();

function notifySidebarIndexSources(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Makes `source` what the tab's sidebar draws, replacing what it drew in one
 * step: a redraw never passes through a moment with no sidebar, so a drag
 * the new layout still holds is never seen as stale.
 */
export function publishSidebarIndexSource(
  tabId: string,
  source: SidebarIndexSource,
): void {
  sidebars.set(tabId, source);
  notifySidebarIndexSources();
}

/** Removes the tab's sidebar, unless another `owner` has published since. */
export function withdrawSidebarIndexSource(tabId: string, owner: string): void {
  if (sidebars.get(tabId)?.owner !== owner) return;
  sidebars.delete(tabId);
  notifySidebarIndexSources();
}

/** Calls `listener` whenever a tab's sidebar is published or withdrawn. */
export function subscribeSidebarIndexSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The artifact row the tab's sidebar draws now for `session`, as drawn, so a
 * move in flight counts where it puts the row. `null` where that sidebar
 * draws another session or none, or draws no current artifact row with this
 * id. It reads loaded rows only and takes no pin.
 */
export function readSidebarIndexRow(input: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly artifactId: string;
}): IndexedArtifactRow | null {
  const { session, tabId, artifactId } = input;
  const source = sidebars.get(tabId);
  if (source?.session !== session) return null;
  const place = source.layout.currentArtifacts.get(artifactId);
  if (place === undefined) return null;
  const drawn = source.layout.levels.get(place.level)?.level.drawn ?? null;
  const at = drawn?.rowAt(place.offset) ?? null;
  if (
    !at?.current ||
    at.row.row !== "artifact" ||
    at.row.artifact.id !== artifactId
  )
    return null;
  return at.row;
}

export interface SidebarIndexDrop {
  readonly valid: boolean;
  readonly targetHasChildren: boolean;
}

export interface SidebarIndexMove {
  readonly source: IndexedArtifactRow;
  readonly sourcePath: readonly LaneChainLink[];
  readonly destination: readonly LaneChainLink[];
  readonly targetHasChildren: boolean;
}

interface SidebarIndexDropInput {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly panelId: RootCreatePanelId;
  readonly sourceId: string;
  readonly nextParent: string | null;
}

/** The drawn links from this row towards the root, stopping at any gap. */
function drawnParentPath(
  start: IndexedArtifactRow,
  rowOf: (id: string) => IndexedArtifactRow | null,
  seen: Set<string>,
): LaneChainLink[] {
  const path: LaneChainLink[] = [];
  let next: IndexedArtifactRow | null = start;
  while (next !== null) {
    const artifact: IndexedArtifactRow["artifact"] = next.artifact;
    if (seen.has(artifact.id)) break;
    seen.add(artifact.id);
    path.push({
      artifactId: artifact.id,
      identity: identityOf(artifact),
      parentId: artifact.parentId,
    });
    next = artifact.parentId === null ? null : rowOf(artifact.parentId);
  }
  return path;
}

/**
 * A move as the tab's sidebar draws `session`'s index, decided from current
 * loaded rows (`readSidebarIndexRow`), including the target's whole parent
 * chain. A sidebar drawing another session or none, a missing or cyclic
 * chain, or a file target cannot permit it.
 */
export function readSidebarIndexMove(
  input: SidebarIndexDropInput,
): SidebarIndexMove | null {
  const { session, tabId, panelId, sourceId, nextParent } = input;
  if (panelId !== "artifacts") return null;
  const rowOf = (artifactId: string): IndexedArtifactRow | null =>
    readSidebarIndexRow({ session, tabId, artifactId });
  // Only an artifact row is drawn here, so a chat id finds nothing.
  const from = rowOf(sourceId);
  if (from === null || from.artifact.parentId === nextParent) return null;
  const sourcePath = drawnParentPath(from, rowOf, new Set());
  if (nextParent === null) {
    return {
      source: from,
      sourcePath,
      destination: [],
      targetHasChildren: false,
    };
  }
  const target = rowOf(nextParent);
  if (target === null || target.artifact.layout === "file") return null;
  const destination = drawnParentPath(target, rowOf, new Set([sourceId]));
  return destination.at(-1)?.parentId === null
    ? {
        source: from,
        sourcePath,
        destination,
        targetHasChildren: target.childCount > 0,
      }
    : null;
}

export function readSidebarIndexDrop(
  input: SidebarIndexDropInput,
): SidebarIndexDrop {
  const move = readSidebarIndexMove(input);
  return {
    valid: move !== null,
    targetHasChildren: move?.targetHasChildren ?? false,
  };
}
