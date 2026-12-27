import { createContext, useContext } from "react";
import type { EpicIndexSelection } from "@traycer/protocol/host/epic/index-questions";
import type {
  EpicIndexPosition,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import type {
  ArtifactIndexSelectionAction,
  ArtifactIndexSelectionState,
  OnlySelectedArtifact,
} from "@/stores/epics/artifact-index/artifact-index-selection";

export interface LaneSelection {
  readonly selection: EpicIndexSelection;
  readonly selectedCount: number;
  readonly onlySelected: OnlySelectedArtifact | null;
  readonly cancelSelection: () => void;
  readonly readSelectionRevision: () => number;
  /**
   * Drops the picks of artifacts that have ended. Nothing when the person has
   * changed the selection since `revision`, or its session was replaced.
   */
  readonly dropEndedPicks: (
    ended: ReadonlySet<string>,
    revision: number,
  ) => void;
  /** Drops deleted roots and everything selected under them, on the same terms. */
  readonly dropDeletedRoots: (
    roots: ReadonlySet<string>,
    revision: number,
  ) => void;
}

export interface SidebarIndexTree {
  readonly session: ArtifactIndexSession;
  readonly sort: EpicIndexSort;
  readonly tree: ArtifactIndexTree;
  readonly state: ArtifactIndexSelectionState;
  readonly allSelected: boolean;
  readonly dispatch: (action: ArtifactIndexSelectionAction) => void;
  readonly expand: (position: EpicIndexPosition) => void;
  readonly collapse: (position: EpicIndexPosition) => void;
  readonly collapseAll: () => void;
  readonly pendingCreates: ReadonlyMap<string | null, string>;
  readonly childCreates: ReadonlyMap<string, string>;
  readonly outstandingCreateCount: number;
  readonly onPendingChildChange: (
    parentId: string,
    name: string | null,
  ) => void;
  readonly onChildCreated: (parentId: string, artifactId: string) => void;
}

export const SelectionContext = createContext<LaneSelection | null>(null);
export const SidebarIndexTreeContext = createContext<SidebarIndexTree | null>(
  null,
);

export function useArtifactIndexSelection(): LaneSelection | null {
  return useContext(SelectionContext);
}

export function useSidebarArtifactIndexTree(): SidebarIndexTree | null {
  return useContext(SidebarIndexTreeContext);
}

/** A total can precede the first visible page. Keep measuring the covered list. */
export const FirstArtifactPageContext = createContext<
  | ((
      session: ArtifactIndexSession,
      status: "presented" | "unavailable",
    ) => void)
  | null
>(null);
