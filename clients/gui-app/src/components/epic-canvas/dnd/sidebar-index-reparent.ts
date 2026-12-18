import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexTreeLayout } from "@/stores/epics/artifact-index/artifact-index-tree";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";

export type IndexedArtifactRow = Extract<
  EpicIndexLevelRow,
  { row: "artifact" }
>;

interface SidebarIndexSource {
  readonly session: ArtifactIndexSession;
  readonly layout: ArtifactIndexTreeLayout;
}

const sidebars = new Map<string, SidebarIndexSource>();
const listeners = new Set<() => void>();

function notifySidebarIndexSources(): void {
  for (const listener of [...listeners]) listener();
}

export function registerSidebarIndexSource(
  tabId: string,
  source: SidebarIndexSource,
): () => void {
  sidebars.set(tabId, source);
  notifySidebarIndexSources();
  return () => {
    if (sidebars.get(tabId) !== source) return;
    sidebars.delete(tabId);
    notifySidebarIndexSources();
  };
}

/** Calls `listener` whenever a tab's sidebar registers or leaves. */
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

/**
 * A move as the tab's sidebar draws `session`'s index, decided from current
 * loaded rows (`readSidebarIndexRow`), including the target's whole parent
 * chain. A sidebar drawing another session or none, a missing or cyclic
 * chain, or a file target cannot permit it.
 */
export function readSidebarIndexDrop(input: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly panelId: RootCreatePanelId;
  readonly sourceId: string;
  readonly nextParent: string | null;
}): SidebarIndexDrop {
  const { session, tabId, panelId, sourceId, nextParent } = input;
  const refused = { valid: false, targetHasChildren: false };
  if (panelId !== "artifacts") return refused;
  const rowOf = (artifactId: string): IndexedArtifactRow | null =>
    readSidebarIndexRow({ session, tabId, artifactId });
  // Only an artifact row is drawn here, so a chat id finds nothing.
  const from = rowOf(sourceId);
  if (from === null || from.artifact.parentId === nextParent) return refused;
  if (nextParent === null) return { valid: true, targetHasChildren: false };
  const target = rowOf(nextParent);
  if (target === null || target.artifact.layout === "file") return refused;
  const seen = new Set([sourceId]);
  let next: IndexedArtifactRow | null = target;
  while (next !== null) {
    if (seen.has(next.artifact.id)) return refused;
    seen.add(next.artifact.id);
    const parentId: string | null = next.artifact.parentId;
    if (parentId === null)
      return { valid: true, targetHasChildren: target.childCount > 0 };
    next = rowOf(parentId);
  }
  return refused;
}
