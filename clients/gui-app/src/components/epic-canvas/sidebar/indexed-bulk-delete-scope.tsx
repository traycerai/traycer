import { useState, type ReactNode } from "react";
import { displayTitle } from "@/lib/display-title";
import {
  canonicalIndexLevelKey,
  confirmedLevelArtifact,
  indexLevelOf,
  indexLevelRowAt,
  type IndexLevelRowAt,
} from "@/stores/epics/artifact-index/artifact-index-store";
import {
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";
import {
  IndexedBulkDeleteDialog,
  type IndexedDeleteSelection,
  type SingleSelectedArtifact,
} from "./indexed-bulk-delete-dialog";
import { IndexedBulkDeleteRequestContext } from "./indexed-bulk-delete-request";

function readHeldTitle(
  index: SidebarIndexTree,
  target: SingleSelectedArtifact,
): string | null {
  const state = index.session.store.getState();
  if (!state.indexConfirmed) return null;
  let known: IndexLevelRowAt | null;
  if ("position" in target) {
    const key = canonicalIndexLevelKey({
      position: target.position,
      sort: index.sort,
    });
    const level = indexLevelOf(state, key);
    // The leading folders locate the single artifact while the count holds.
    if (
      level === null ||
      level.folders === null ||
      level.total !== level.folders + 1
    )
      return null;
    known = indexLevelRowAt(level, level.folders);
  } else {
    const place = index.tree.servedLayout.currentArtifacts.get(
      target.artifactId,
    );
    if (place === undefined) return null;
    const level = indexLevelOf(state, place.level);
    if (level === null) return null;
    known = indexLevelRowAt(level, place.offset);
  }
  if (known?.current !== true || known.row.row !== "artifact") return null;
  const { id } = known.row.artifact;
  if ("artifactId" in target && id !== target.artifactId) return null;
  const answered = confirmedLevelArtifact(state, id);
  return answered === null ? null : displayTitle(answered.title, answered.kind);
}

/** The Artifacts header opens the dialog beside the section it acts on. */
export function IndexedBulkDeleteScope(props: {
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const index = useSidebarArtifactIndexTree();
  const selection = useArtifactIndexSelection();
  const [confirmation, setConfirmation] = useState<{
    readonly selection: IndexedDeleteSelection;
    readonly opener: HTMLElement;
    readonly session: SidebarIndexTree["session"];
    readonly tabId: string;
    readonly revision: number;
  } | null>(null);
  if (index === null || selection === null) return props.children;
  const requestDelete = (opener: HTMLElement): void => {
    if (
      !index.session.store.getState().indexConfirmed ||
      selection.selectedCount === 0
    )
      return;
    const revision = selection.readSelectionRevision();
    setConfirmation((previous) => {
      if (previous?.session === index.session && previous.tabId === props.tabId)
        return previous;
      return {
        selection,
        opener,
        revision,
        session: index.session,
        tabId: props.tabId,
      };
    });
  };
  return (
    <IndexedBulkDeleteRequestContext.Provider value={requestDelete}>
      {props.children}
      {confirmation === null ||
      confirmation.session !== index.session ||
      confirmation.tabId !== props.tabId ? null : (
        <IndexedBulkDeleteDialog
          session={index.session}
          tabId={props.tabId}
          snapshot={confirmation.selection}
          currentSelection={selection.selection}
          returnFocusTo={confirmation.opener}
          readHeldTitle={(target) => readHeldTitle(index, target)}
          selectionIsCurrent={() =>
            confirmation.session === index.session &&
            confirmation.tabId === props.tabId &&
            confirmation.revision === selection.readSelectionRevision()
          }
          onClose={() => setConfirmation(null)}
          onDeletedSelection={selection.cancelSelection}
          onRootsEnded={(ended) =>
            selection.dropEndedPicks(ended, confirmation.revision)
          }
          onRootsDeleted={(roots) =>
            selection.dropDeletedRoots(roots, confirmation.revision)
          }
        />
      )}
    </IndexedBulkDeleteRequestContext.Provider>
  );
}
