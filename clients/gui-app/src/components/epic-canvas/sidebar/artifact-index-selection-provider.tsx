import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import {
  artifactIndexAllSelected,
  artifactIndexOnlySelected,
  artifactIndexSelectedCount,
  artifactIndexSelectionReducer,
  createArtifactIndexSelection,
  type ArtifactIndexSelectionAction,
} from "@/stores/epics/artifact-index/artifact-index-selection";
import {
  artifactIndexFolderKey,
  artifactIndexTreeSelectionLayout,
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
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import {
  useEpicSidebarEffectiveExpanded,
  useEpicSidebarExpansionStore,
} from "@/stores/epics/epic-sidebar-expansion-store";

import { registerSidebarIndexSource } from "@/components/epic-canvas/dnd/sidebar-index-reparent";

import {
  SelectionContext,
  SidebarIndexTreeContext,
  type ArtifactRowWrite,
  type SidebarIndexTree,
} from "./artifact-index-selection-context";

const NO_IMPLICIT_ROOTS: readonly string[] = [];
const NO_IMPLICIT_ANCESTORS: ReadonlySet<string> = new Set();

function artifactWriteOverlay(
  commands: readonly CommandRecord<EpicWriteCommandIntent>[],
) {
  const edits = new Map<string, ArtifactRowWrite>();
  const deleted = new Set<string>();
  for (const { state, intent } of commands) {
    if (state !== "pending") continue;
    if (intent.kind === "delete-artifact") deleted.add(intent.artifactId);
    if (intent.kind === "rename-artifact") {
      edits.set(intent.artifactId, {
        ...edits.get(intent.artifactId),
        title: intent.title,
      });
    }
    if (intent.kind === "update-artifact-status") {
      edits.set(intent.artifactId, {
        ...edits.get(intent.artifactId),
        status: intent.status,
      });
    }
  }
  return { edits, deleted };
}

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
  const commands = useEpicStore((state) => state.writeCommands);
  const { edits, deleted } = useMemo(
    () => artifactWriteOverlay(commands),
    [commands],
  );
  const tree = useArtifactIndexTree(session, {
    sort,
    expanded,
    pendingCreates,
    acknowledgedCreates,
    deleted,
  });
  useLayoutEffect(
    () => registerSidebarIndexSource(tabId, { session, layout: tree.layout }),
    [tabId, session, tree.layout],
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
    () => artifactIndexTreeSelectionLayout(tree.layout),
    [tree.layout],
  );
  const base =
    current.session === session
      ? current.state
      : createArtifactIndexSelection(session.epicId);
  const state = artifactIndexSelectionReducer(base, { type: "layout", layout });
  if (state !== current.state) setCurrent({ session, state });

  const dispatch = useCallback((action: ArtifactIndexSelectionAction) => {
    setCurrent((previous) => {
      const next = artifactIndexSelectionReducer(previous.state, action);
      return next === previous.state ? previous : { ...previous, state: next };
    });
  }, []);
  const expand = useCallback(
    (position: EpicIndexPosition) => {
      const key = expansionKey(position);
      if (key !== null)
        useEpicSidebarExpansionStore.getState().expand(tabId, "artifacts", key);
    },
    [tabId],
  );
  const collapse = useCallback(
    (position: EpicIndexPosition) => {
      const positionKey = epicIndexSelectionPositionKey(position);
      const keys = new Set([expansionKey(position)]);
      for (const level of tree.layout.levels.values()) {
        if (level.selectionChain.includes(positionKey))
          keys.add(expansionKey(level.level.key.position));
      }
      const store = useEpicSidebarExpansionStore.getState();
      for (const key of keys) {
        if (key !== null) store.collapse(tabId, "artifacts", key);
      }
      dispatch({ type: "collapse", positionKey });
    },
    [dispatch, tabId, tree.layout],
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
      onlySelected: artifactIndexOnlySelected(state, selectedCount),
      cancelSelection,
    }),
    [state, selectedCount, cancelSelection],
  );
  const indexTree = useMemo<SidebarIndexTree>(
    () => ({
      session,
      sort,
      tree,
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
      optimisticWrites: edits,
    }),
    [
      session,
      sort,
      tree,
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
      edits,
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
