import type { SchemaVersion } from "@traycer/protocol/framework";
import type { EpicArtifactRemover } from "@traycer/protocol/host/epic/state-subscribe";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { PersonIdentity } from "@/lib/identity/person-identity";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type {
  ArtifactProjection,
  DeletedArtifactProjection,
} from "@/stores/epics/open-epic/types";

export interface RemovedArtifactNoticeEntry {
  readonly title: string;
  readonly fallbackTitle: string;
  readonly removedBy?: EpicArtifactRemover;
}

const notifiedRemovedArtifacts = new Set<string>();

function noticeKey(epicId: string, artifactId: string): string {
  return `${epicId}\0${artifactId}`;
}

/**
 * Only streams negotiating `epic.state.subscribe@1.9` or later distinguish
 * genuine removals from folder takeovers and carry removal attribution.
 * Below `@1.9`, tabs close silently with no toast.
 */
export function supportsRemovedArtifactAttribution(
  version: SchemaVersion | null,
): boolean {
  return version !== null && version.major === 1 && version.minor >= 9;
}

export function hasNotifiedRemovedArtifact(
  epicId: string,
  artifactId: string,
): boolean {
  return notifiedRemovedArtifacts.has(noticeKey(epicId, artifactId));
}

export function markNotifiedRemovedArtifact(
  epicId: string,
  artifactId: string,
): void {
  notifiedRemovedArtifacts.add(noticeKey(epicId, artifactId));
}

/** Forget notified entries when an artifact becomes live again (e.g. restore). */
export function forgetNotifiedRemovedArtifacts(
  epicId: string,
  liveIds: ReadonlySet<string>,
): void {
  if (notifiedRemovedArtifacts.size === 0 || liveIds.size === 0) return;
  for (const id of liveIds) {
    notifiedRemovedArtifacts.delete(noticeKey(epicId, id));
  }
}

/** Own deletions this window has seen take effect. */
const settledOwnDeletions = new Set<string>();

/**
 * The files the viewer deleted that are live again. The mark of an own
 * deletion is made before the file goes, so a live file is only restored once
 * its removal has been seen. Its next removal is not the viewer's by that mark.
 */
export function takeRestoredOwnDeletions(
  epicId: string,
  selfDeletedIds: ReadonlySet<string>,
  liveIds: ReadonlySet<string>,
  deletedById: Readonly<Record<string, DeletedArtifactProjection>>,
): readonly string[] {
  const restored: string[] = [];
  for (const id of selfDeletedIds) {
    const key = noticeKey(epicId, id);
    if (!liveIds.has(id)) {
      if (Object.hasOwn(deletedById, id)) settledOwnDeletions.add(key);
    } else if (settledOwnDeletions.delete(key)) {
      restored.push(id);
    }
  }
  return restored;
}

export function resetNotifiedRemovedArtifactsForTests(): void {
  notifiedRemovedArtifacts.clear();
  settledOwnDeletions.clear();
}

interface ResolvedAttribution {
  readonly key: string;
  readonly suffix: string | null;
}

function resolveAttribution(
  removedBy: EpicArtifactRemover | undefined,
  resolvePerson: (userId: string) => PersonIdentity | null,
): ResolvedAttribution {
  if (removedBy === undefined) {
    return { key: "unknown", suffix: null };
  }
  if (removedBy.kind === "agent") {
    return { key: "agent", suffix: "by an agent" };
  }
  const displayName =
    resolvePerson(removedBy.userId)?.displayName?.trim() ?? "";
  if (displayName.length === 0) {
    return { key: "unknown", suffix: null };
  }
  return {
    key: `person:${removedBy.userId}`,
    suffix: `by ${displayName}`,
  };
}

/**
 * Format the single toast sentence for one or more distinct removed artifacts
 * whose tabs closed in the same sweep.
 *
 * Exact copy rules:
 * - Single person: `"<title> was removed by <name>"`
 * - Single agent: `"<title> was removed by an agent"`
 * - Single unknown / unresolved: `"<title> was removed"`
 * - Grouped same proven remover: `"<N> items were removed by <name>"` or
 *   `"<N> items were removed by an agent"`
 * - Grouped mixed or unknown remover: `"<N> items were removed"`
 */
export function formatRemovedArtifactsToastMessage(
  items: readonly RemovedArtifactNoticeEntry[],
  resolvePerson: (userId: string) => PersonIdentity | null,
): string {
  const attributions = items.map((item) =>
    resolveAttribution(item.removedBy, resolvePerson),
  );
  if (items.length === 1) {
    const title =
      items[0].title.trim() || items[0].fallbackTitle.trim() || "Untitled";
    const suffix = attributions[0].suffix;
    return suffix === null
      ? `${title} was removed`
      : `${title} was removed ${suffix}`;
  }
  const first = attributions[0];
  const allShareProvenRemover =
    first.suffix !== null &&
    attributions.every((entry) => entry.key === first.key);
  return allShareProvenRemover
    ? `${items.length} items were removed ${first.suffix}`
    : `${items.length} items were removed`;
}

export interface SweepRemovedCanvasTabsInput {
  readonly epicId: string;
  readonly tabId: string;
  readonly canvas: EpicCanvasState;
  readonly indexSessionActive: boolean;
  readonly keepsTile: (tile: EpicCanvasTileRef) => boolean;
  readonly hasLiveRecord: (id: string) => boolean;
  readonly liveArtifactsById: Readonly<Record<string, ArtifactProjection>>;
  readonly deletedById: Readonly<Record<string, DeletedArtifactProjection>>;
  readonly selfDeletedIds: ReadonlySet<string>;
  readonly ownArtifactDeletionTabs: ReadonlyMap<string, ReadonlySet<symbol>>;
  readonly removalNoticesSupported: boolean;
  readonly viewerUserId: string;
  readonly resolvePerson: (userId: string) => PersonIdentity | null;
  readonly closeCanvasTab: (
    tabId: string,
    paneId: string,
    instanceId: string,
  ) => void;
  readonly replaceArtifactTileInTab: (
    tabId: string,
    paneId: string,
    instanceId: string,
    replacement: EpicCanvasTileRef,
  ) => void;
  readonly createInstanceId: () => string;
  readonly notify: (message: string) => void;
}

function lookupOwn<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isRemovedByViewer(
  tab: EpicCanvasTileRef,
  tombstone: DeletedArtifactProjection | undefined,
  input: SweepRemovedCanvasTabsInput,
): boolean {
  const remover = tombstone?.removedBy;
  if (remover === undefined)
    return (
      input.ownArtifactDeletionTabs.has(tab.instanceId) ||
      input.selfDeletedIds.has(tab.id)
    );
  // A pending or earlier own deletion cannot override a named remover.
  if (input.viewerUserId === "") return input.selfDeletedIds.has(tab.id);
  return remover.kind === "person" && remover.userId === input.viewerUserId;
}

function reconcileRemovedArtifactTab(
  input: SweepRemovedCanvasTabsInput,
  paneId: string,
  tab: EpicCanvasTileRef,
  removedForNotice: Map<string, RemovedArtifactNoticeEntry>,
): void {
  const tombstone = lookupOwn(input.deletedById, tab.id);
  const successorId = tombstone?.takenOverByArtifactId;
  if (successorId !== undefined) {
    const successor = input.hasLiveRecord(successorId)
      ? lookupOwn(input.liveArtifactsById, successorId)
      : undefined;
    if (successor === undefined) {
      input.closeCanvasTab(input.tabId, paneId, tab.instanceId);
      return;
    }
    input.replaceArtifactTileInTab(input.tabId, paneId, tab.instanceId, {
      id: successor.id,
      instanceId: input.createInstanceId(),
      type: successor.kind,
      name: successor.title,
      hostId: tab.hostId,
    });
    return;
  }
  input.closeCanvasTab(input.tabId, paneId, tab.instanceId);
  if (
    tombstone === undefined ||
    !input.removalNoticesSupported ||
    isRemovedByViewer(tab, tombstone, input) ||
    hasNotifiedRemovedArtifact(input.epicId, tab.id) ||
    removedForNotice.has(tab.id)
  ) {
    return;
  }
  removedForNotice.set(tab.id, {
    title: tombstone.title,
    fallbackTitle: tab.name,
    removedBy: tombstone.removedBy,
  });
}

/**
 * Reconciles canvas tabs whose underlying records are no longer live:
 * swaps taken-over artifact tabs in place when their page is live, closes
 * removed tabs, and emits at most one grouped toast for external removals.
 */
export function sweepRemovedCanvasTabs(
  input: SweepRemovedCanvasTabsInput,
): void {
  const removedForNotice = new Map<string, RemovedArtifactNoticeEntry>();
  for (const pane of collectPanes(input.canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      const tab = lookupOwn(input.canvas.tilesByInstanceId, instanceId);
      if (tab === undefined || input.keepsTile(tab)) continue;
      if (isEpicArtifactKind(tab.type) && !input.indexSessionActive) {
        reconcileRemovedArtifactTab(input, pane.id, tab, removedForNotice);
      } else {
        input.closeCanvasTab(input.tabId, pane.id, tab.instanceId);
      }
    }
  }
  if (removedForNotice.size === 0) return;
  for (const artifactId of removedForNotice.keys()) {
    markNotifiedRemovedArtifact(input.epicId, artifactId);
  }
  input.notify(
    formatRemovedArtifactsToastMessage(
      [...removedForNotice.values()],
      input.resolvePerson,
    ),
  );
}
