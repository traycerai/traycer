import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  indexLevelOf,
  indexLevelRowAt,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexTreeLayout } from "@/stores/epics/artifact-index/artifact-index-tree";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";

type IndexedArtifactRow = Extract<EpicIndexLevelRow, { row: "artifact" }>;

interface SidebarIndexSource {
  readonly session: ArtifactIndexSession;
  readonly layout: ArtifactIndexTreeLayout;
}

const sidebars = new Map<string, SidebarIndexSource>();

export function registerSidebarIndexSource(
  tabId: string,
  source: SidebarIndexSource,
): () => void {
  sidebars.set(tabId, source);
  return () => {
    if (sidebars.get(tabId) === source) sidebars.delete(tabId);
  };
}

function currentRow(
  source: SidebarIndexSource,
  id: string,
): IndexedArtifactRow | null {
  const place = source.layout.currentArtifacts.get(id);
  if (place === undefined) return null;
  const level = indexLevelOf(source.session.store.getState(), place.level);
  if (level === null) return null;
  const at = indexLevelRowAt(level, place.offset);
  if (!at?.current || at.row.row !== "artifact" || at.row.artifact.id !== id)
    return null;
  return at.row;
}

export interface SidebarIndexDrop {
  readonly valid: boolean;
  readonly targetHasChildren: boolean;
}

/** The index can decide from current loaded rows, including a target's
 * parent chain. A missing or cyclic chain cannot permit a reparent. */
export function readSidebarIndexDrop(input: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RootCreatePanelId;
  readonly sourceId: string;
  readonly nextParent: string | null;
}): SidebarIndexDrop | null {
  const { epicId, tabId, panelId, sourceId, nextParent } = input;
  const source = sidebars.get(tabId);
  if (source === undefined || source.session.epicId !== epicId) return null;
  const refused = { valid: false, targetHasChildren: false };
  if (panelId !== "artifacts") return refused;
  const from = currentRow(source, sourceId);
  if (from === null || from.artifact.parentId === nextParent) return refused;
  if (nextParent === null) return { valid: true, targetHasChildren: false };
  const target = currentRow(source, nextParent);
  if (target === null || target.artifact.layout === "file") return refused;
  const seen = new Set([sourceId]);
  let next: IndexedArtifactRow | null = target;
  while (next !== null) {
    if (seen.has(next.artifact.id)) return refused;
    seen.add(next.artifact.id);
    const parentId: string | null = next.artifact.parentId;
    if (parentId === null)
      return { valid: true, targetHasChildren: target.childCount > 0 };
    next = currentRow(source, parentId);
  }
  return refused;
}
