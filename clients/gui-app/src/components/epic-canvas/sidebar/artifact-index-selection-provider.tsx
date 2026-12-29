import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import { useArtifactPageTree } from "@/stores/epics/artifact-index/use-artifact-page-tree";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import {
  artifactIndexAllSelected,
  artifactIndexSelectedCount,
  artifactIndexSelectionReducer,
  createArtifactIndexSelection,
  withoutDeletedArtifactRoots,
  type ArtifactIndexSelectionAction,
  type ArtifactIndexSelectionState,
} from "@/stores/epics/artifact-index/artifact-index-selection";
import {
  artifactIndexFolderKey,
  artifactIndexTreeSelectionLayout,
  TASK_ROOT,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { EpicIndexPosition } from "@traycer/protocol/host/epic/index-subscribe";
import {
  useAcknowledgedRootCreatePending,
  useArtifactSort,
  useLocalRootCreatePending,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useEpicSidebarEffectiveExpanded,
  useEpicSidebarExpansionStore,
} from "@/stores/epics/epic-sidebar-expansion-store";

import {
  publishSidebarIndexSource,
  withdrawSidebarIndexSource,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";

import {
  SelectionContext,
  SidebarIndexTreeContext,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";

const NO_IMPLICIT_ROOTS: readonly string[] = [];
const NO_IMPLICIT_ANCESTORS: ReadonlySet<string> = new Set();

function expansionKey(position: EpicIndexPosition): string | null {
  switch (position.kind) {
    case "root":
      return null;
    case "artifact":
      return position.artifactId;
    case "folder":
      return artifactIndexFolderKey(position.parent, position.path);
  }
}

export function ArtifactIndexSelectionProvider(props: {
  readonly session: ArtifactIndexSession;
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const { session, tabId, children } = props;
  const sort = useArtifactSort(session.epicId);
  const expanded = useEpicSidebarEffectiveExpanded(
    tabId,
    "artifacts",
    NO_IMPLICIT_ROOTS,
    NO_IMPLICIT_ANCESTORS,
  );
  const pendingRoot = useLocalRootCreatePending(session.epicId, "artifacts");
  const acknowledgedRoot = useAcknowledgedRootCreatePending(
    session.epicId,
    "artifacts",
  );
  const [childCreates, setChildCreates] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [acknowledgedChildren, setAcknowledgedChildren] = useState<
    ReadonlyMap<string | null, string>
  >(() => new Map());
  const acknowledgedCreates = useMemo(() => {
    const pending = new Map(acknowledgedChildren);
    if (acknowledgedRoot !== null && pendingRoot === null)
      pending.set(null, acknowledgedRoot.id);
    return pending;
  }, [acknowledgedChildren, acknowledgedRoot, pendingRoot]);
  const { pendingCreates, outstandingCreateCount } = useMemo(() => {
    // The create reply first supplies the ID the layout can match to a range.
    const pending = new Map<string | null, string>();
    let outstanding = pendingRoot === null ? 0 : 1;
    for (const [parentId, name] of childCreates) {
      if (acknowledgedChildren.has(parentId)) pending.set(parentId, name);
      else outstanding += 1;
    }
    if (acknowledgedRoot !== null && pendingRoot === null) {
      pending.set(null, acknowledgedRoot.name);
    }
    return { pendingCreates: pending, outstandingCreateCount: outstanding };
  }, [acknowledgedChildren, acknowledgedRoot, childCreates, pendingRoot]);
  const writes = useEpicStore((state) => state.indexWrites);
  const expand = useCallback(
    (position: EpicIndexPosition) => {
      const key = expansionKey(position);
      if (key !== null)
        useEpicSidebarExpansionStore.getState().expand(tabId, "artifacts", key);
    },
    [tabId],
  );
  const pages = session.pages ?? null;
  const view = useMemo(
    () => ({ sort, expanded, pendingCreates, acknowledgedCreates, writes }),
    [sort, expanded, pendingCreates, acknowledgedCreates, writes],
  );
  const streamTree = useArtifactIndexTree(
    pages === null ? session : null,
    view,
    TASK_ROOT,
  );
  const pageTree = useArtifactPageTree(pages, view, tabId, expand);
  const paged = pages === null ? null : pageTree;
  const tree = paged?.tree ?? streamTree;
  const owner = useId();
  // A new layout or session replaces the published one with no cleanup in
  // between, so a drag watching the tab's sidebar sees it directly. Only
  // leaving the tab withdraws it.
  useLayoutEffect(() => {
    publishSidebarIndexSource(tabId, { owner, session, layout: tree.layout });
  }, [owner, tabId, session, tree.layout]);
  useLayoutEffect(
    () => () => withdrawSidebarIndexSource(tabId, owner),
    [owner, tabId],
  );

  const onPendingChildChange = useCallback(
    (parentId: string, name: string | null) => {
      if (name === null) {
        setAcknowledgedChildren((previous) => {
          if (!previous.has(parentId)) return previous;
          const next = new Map(previous);
          next.delete(parentId);
          return next;
        });
      }
      setChildCreates((previous) => {
        if ((previous.get(parentId) ?? null) === name) return previous;
        const next = new Map(previous);
        if (name === null) next.delete(parentId);
        else next.set(parentId, name);
        return next;
      });
    },
    [],
  );
  const onChildCreated = useCallback((parentId: string, id: string) => {
    setAcknowledgedChildren((previous) => new Map(previous).set(parentId, id));
  }, []);
  const drawnChildren = [...acknowledgedChildren].flatMap(([parentId, id]) =>
    parentId !== null && tree.layout.currentArtifacts.has(id) ? [parentId] : [],
  );
  if (drawnChildren.length > 0) {
    const names = new Map(childCreates);
    const ids = new Map(acknowledgedChildren);
    for (const parentId of drawnChildren) {
      names.delete(parentId);
      ids.delete(parentId);
    }
    setChildCreates(names);
    setAcknowledgedChildren(ids);
  }
  const rootDrawn =
    acknowledgedRoot !== null &&
    tree.layout.currentArtifacts.has(acknowledgedRoot.id);
  useEffect(() => {
    if (rootDrawn) {
      useLeftPanelStore
        .getState()
        .clearAcknowledgedRootCreatePending(session.epicId, "artifacts");
    }
  }, [rootDrawn, session.epicId]);

  const [current, setCurrent] = useState(() => ({
    session,
    state: createArtifactIndexSelection(session.epicId),
  }));
  const layout = useMemo(
    () => artifactIndexTreeSelectionLayout(tree.servedLayout),
    [tree.servedLayout],
  );
  const base =
    current.session === session
      ? current.state
      : createArtifactIndexSelection(session.epicId);
  const state = artifactIndexSelectionReducer(base, { type: "layout", layout });
  if (state !== current.state) setCurrent({ session, state });

  // Layout updates can remove rows already deleted by a running batch. Only
  // a new selection gesture withdraws the authority of the remaining roots.
  const selectionRevision = useRef(0);
  const readSelectionRevision = useCallback(
    () => selectionRevision.current,
    [],
  );
  const dispatch = useCallback((action: ArtifactIndexSelectionAction) => {
    if (action.type !== "layout" && action.type !== "enter")
      selectionRevision.current += 1;
    setCurrent((previous) => {
      const next = artifactIndexSelectionReducer(previous.state, action);
      return next === previous.state ? previous : { ...previous, state: next };
    });
  }, []);
  // Not a gesture, so the revision stays: the roots left keep their authority.
  const dropFrom = useCallback(
    (
      revision: number,
      drop: (state: ArtifactIndexSelectionState) => ArtifactIndexSelectionState,
    ) => {
      if (selectionRevision.current !== revision) return;
      setCurrent((previous) => {
        if (previous.session !== session) return previous;
        const next = drop(previous.state);
        return next === previous.state
          ? previous
          : { ...previous, state: next };
      });
    },
    [session],
  );
  const dropDeletedRoots = useCallback(
    (roots: ReadonlySet<string>, revision: number) =>
      dropFrom(revision, (state) => withoutDeletedArtifactRoots(state, roots)),
    [dropFrom],
  );
  const drawnLayout = useRef(tree.layout);
  useLayoutEffect(() => {
    drawnLayout.current = tree.layout;
  }, [tree.layout]);
  const collapse = useCallback(
    (position: EpicIndexPosition) => {
      const positionKey = epicIndexSelectionPositionKey(position);
      const keys = new Set([expansionKey(position)]);
      for (const level of drawnLayout.current.levels.values()) {
        if (level.selectionChain.includes(positionKey))
          keys.add(expansionKey(level.level.key.position));
      }
      const store = useEpicSidebarExpansionStore.getState();
      for (const key of keys) {
        if (key !== null) store.collapse(tabId, "artifacts", key);
      }
      dispatch({ type: "collapse", positionKey });
    },
    [dispatch, tabId],
  );
  const collapseAll = useCallback(() => {
    useEpicSidebarExpansionStore
      .getState()
      .collapseAll(tabId, "artifacts", expanded);
    dispatch({ type: "collapseAll" });
  }, [dispatch, expanded, tabId]);
  const cancelSelection = useCallback(
    () => dispatch({ type: "cancel" }),
    [dispatch],
  );

  const selectedCount = artifactIndexSelectedCount(state);
  const lane = useMemo(
    () => ({
      selection: state.selection,
      selectedCount,
      cancelSelection,
      readSelectionRevision,
      dropDeletedRoots,
    }),
    [
      state,
      selectedCount,
      cancelSelection,
      readSelectionRevision,
      dropDeletedRoots,
    ],
  );
  const indexTree = useMemo<SidebarIndexTree>(
    () => ({
      session,
      sort,
      tree,
      paged,
      state,
      allSelected: artifactIndexAllSelected(state),
      dispatch,
      expand,
      collapse,
      collapseAll,
      pendingCreates,
      childCreates,
      outstandingCreateCount,
      onPendingChildChange,
      onChildCreated,
    }),
    [
      session,
      sort,
      tree,
      paged,
      state,
      dispatch,
      expand,
      collapse,
      collapseAll,
      pendingCreates,
      childCreates,
      outstandingCreateCount,
      onPendingChildChange,
      onChildCreated,
    ],
  );

  return (
    <SidebarIndexTreeContext.Provider value={indexTree}>
      <SelectionContext.Provider value={lane}>
        {children}
      </SelectionContext.Provider>
    </SidebarIndexTreeContext.Provider>
  );
}
