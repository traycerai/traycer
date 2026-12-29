import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  indexStreamClientFactory,
  markerOf,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  readSidebarIndexDrop,
  readSidebarIndexRow,
  subscribeSidebarIndexSources,
  type IndexedArtifactRow,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneTask,
  servePagedTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { ArtifactIndexSelectionProvider } from "@/components/epic-canvas/sidebar/artifact-index-selection-provider";
import { ArtifactIndexTreePanelBody } from "@/components/epic-canvas/sidebar/artifact-index-tree-panel";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  SidebarIndexTreeContext,
  useArtifactIndexSelection,
  useSidebarArtifactIndexTree,
} from "@/components/epic-canvas/sidebar/artifact-index-selection-context";
import {
  artifactIndexAllSelected,
  artifactIndexSelectionReducer,
  createArtifactIndexSelection,
} from "@/stores/epics/artifact-index/artifact-index-selection";
import { artifactIndexTreeSelectionLayout } from "@/stores/epics/artifact-index/artifact-index-tree";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

const EPIC = "index-panel-test";
const TAB = "index-panel-tab";

beforeEach(() => {
  useLeftPanelStore.getState().setActivePanelId(TAB, "artifacts");
});

afterEach(() => {
  cleanup();
  useLeftPanelStore.getState().setActivePanelId(TAB, "bots");
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
});

/**
 * Selects the root level wholesale, then drops the level under `holder` from
 * the selection, and prints what the bulk actions would act on.
 */
function SelectionProbe() {
  const index = useSidebarArtifactIndexTree();
  const selection = useArtifactIndexSelection();
  if (index === null || selection === null) return null;
  const holderKey = [...index.tree.servedLayout.levels.values()]
    .find((level) => level.selectionChain.length === 2)
    ?.selectionChain.at(-1);
  return (
    <>
      <button
        type="button"
        data-testid="probe-root-only"
        onClick={() => {
          index.dispatch({ type: "selectAll" });
          if (holderKey !== undefined)
            index.dispatch({ type: "collapse", positionKey: holderKey });
        }}
      />
      <button
        type="button"
        data-testid="probe-enter"
        onClick={() => {
          index.dispatch({ type: "enter" });
        }}
      />
      <button
        type="button"
        data-testid="probe-select-all"
        onClick={() => {
          index.dispatch({ type: "enter" });
          index.dispatch({ type: "selectAll" });
        }}
      />
      <output data-testid="probe-selection">
        {JSON.stringify({
          include: selection.selection.include,
          exclude: selection.selection.exclude,
        })}
      </output>
    </>
  );
}

/**
 * Runs the real selection reducer over the served layout of the real tree,
 * and, once told, over that layout with the levels under `evicted` gone, as
 * if the lane dropped them, while the rows still draw as the tree has them.
 */
function EvictableSelection(props: {
  readonly evicted: readonly string[];
  readonly children: ReactNode;
}) {
  const base = useSidebarArtifactIndexTree();
  const [evict, setEvict] = useState(false);
  const [selection, setSelection] = useState(() =>
    createArtifactIndexSelection(EPIC),
  );
  const served = base?.tree.servedLayout;
  const { evicted } = props;
  const servedNow = useMemo(() => {
    if (served === undefined) return undefined;
    const gone = new Set(
      evicted.map((artifactId) =>
        epicIndexSelectionPositionKey({ kind: "artifact", artifactId }),
      ),
    );
    const levels = new Map(
      [...served.levels].filter(
        ([, laid]) =>
          !evict || !laid.selectionChain.some((key) => gone.has(key)),
      ),
    );
    return {
      ...served,
      levels,
      currentArtifacts: new Map(
        [...served.currentArtifacts].filter(([, place]) =>
          levels.has(place.level),
        ),
      ),
    };
  }, [served, evicted, evict]);
  const layout = useMemo(
    () =>
      servedNow === undefined
        ? undefined
        : artifactIndexTreeSelectionLayout(servedNow),
    [servedNow],
  );
  if (base === null || servedNow === undefined || layout === undefined) {
    return null;
  }
  const state = artifactIndexSelectionReducer(selection, {
    type: "layout",
    layout,
  });
  if (state !== selection) setSelection(state);
  const dispatch: typeof base.dispatch = (action) => {
    setSelection((previous) => artifactIndexSelectionReducer(previous, action));
  };
  return (
    <SidebarIndexTreeContext.Provider
      value={{
        ...base,
        tree: { ...base.tree, servedLayout: servedNow },
        state,
        allSelected: artifactIndexAllSelected(state),
        dispatch,
      }}
    >
      <button
        type="button"
        data-testid="evictable-select-all"
        onClick={() => {
          dispatch({ type: "enter" });
          dispatch({ type: "selectAll" });
        }}
      />
      <button
        type="button"
        data-testid="evictable-evict"
        onClick={() => {
          setEvict(true);
        }}
      />
      <output data-testid="evictable-selection">
        {JSON.stringify({
          include: state.selection.include,
          exclude: state.selection.exclude,
          positions: state.selection.positions,
        })}
      </output>
      {props.children}
    </SidebarIndexTreeContext.Provider>
  );
}

const EVICTED: readonly string[] = ["outer", "inner"];

describe("the lane-backed artifact panel", () => {
  it("draws and expands lane rows without projection records and updates on a changed level", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([
      entryOf("parent", {}),
      entryOf("child", { parentId: "parent" }),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      const parent = await screen.findByTestId("epic-sidebar-item-parent");
      expect(screen.queryByTestId("epic-sidebar-item-child")).toBeNull();
      const chevron = parent.querySelector<HTMLElement>("span.cursor-pointer");
      if (chevron === null) throw new Error("parent has no expansion control");
      fireEvent.click(chevron);
      expect(await screen.findByTestId("epic-sidebar-item-child")).toBeTruthy();
      fireEvent.click(chevron);
      expect(screen.queryByTestId("epic-sidebar-item-child")).toBeNull();
      act(() => {
        lane.upsert([entryOf("new", {})]);
      });
      expect(await screen.findByTestId("epic-sidebar-item-new")).toBeTruthy();
      expect(handle.store.getState().tree.rootIds).toEqual([]);
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it.each([
    [
      "offers rename on a state@2 session with no projection row",
      "state2Index1",
      "false",
    ],
    [
      "withholds rename on a session whose projection holds no row",
      "state1",
      "true",
    ],
  ])("%s", async (_label, pair, disabled) => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf("parent", {})]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const handle = openStoreForTest({
      epicId: EPIC,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    if (pair === "state2Index1") servePagedTask(lanes, lane.authorityEpoch);
    else lanes.serve(laneTask({ authorityEpoch: lane.authorityEpoch }));
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSessionContext
            value={pair === "state2Index1" ? session : null}
          >
            <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
              <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            </ArtifactIndexSelectionProvider>
          </ArtifactIndexSessionContext>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      fireEvent.contextMenu(
        await screen.findByTestId("epic-sidebar-item-parent"),
      );

      const rename = await screen.findByTestId(
        "epic-sidebar-context-rename-parent",
      );
      expect(rename.getAttribute("aria-disabled") ?? "false").toBe(disabled);
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("accepts a current folder-layout parent and rejects moving it under its descendant", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const parent = entryOf("parent", {});
    const child = entryOf("child", { parentId: "parent" });
    lane.upsert([
      entryOf("source", {}),
      { ...parent, artifact: { ...parent.artifact, layout: "folder" } },
      { ...child, artifact: { ...child.artifact, layout: "folder" } },
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      const parentRow = await screen.findByTestId("epic-sidebar-item-parent");
      await screen.findByTestId("epic-sidebar-item-source");
      const chevron = parentRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("parent has no expansion control");
      fireEvent.click(chevron);
      await screen.findByTestId("epic-sidebar-item-child");
      expect(
        readSidebarIndexDrop({
          session,
          tabId: TAB,
          panelId: "artifacts",
          sourceId: "source",
          nextParent: "parent",
        }),
      ).toEqual({ valid: true, targetHasChildren: true });
      expect(
        readSidebarIndexDrop({
          session,
          tabId: TAB,
          panelId: "artifacts",
          sourceId: "parent",
          nextParent: "child",
        }),
      ).toEqual({ valid: false, targetHasChildren: false });
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("selects a row where the lane serves it, not where a move in flight draws it", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const holder = entryOf("holder", {});
    lane.upsert([
      entryOf("mover", {}),
      { ...holder, artifact: { ...holder.artifact, layout: "folder" } },
      entryOf("resident", { parentId: "holder" }),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            <SelectionProbe />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      const holderRow = await screen.findByTestId("epic-sidebar-item-holder");
      const chevron = holderRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("holder has no expansion control");
      fireEvent.click(chevron);
      await screen.findByTestId("epic-sidebar-item-resident");
      session.acquirePin("mover", "row");
      const pin = await waitFor(() => {
        const read = readArtifactPin(session, "mover", "row");
        if (read.state !== "live") throw new Error("mover has no live pin");
        return read.row;
      });
      act(() => {
        handle.store.setState({
          indexWrites: {
            overlay: new Map([
              [
                "move-mover",
                {
                  kind: "reparent",
                  requestId: "move-mover",
                  nodeId: "mover",
                  parentId: "holder",
                  baseline: null,
                  landed: false,
                },
              ],
            ]),
            identities: new Map([
              [
                "move-mover",
                { kind: pin.artifact.kind, createdAt: pin.artifact.createdAt },
              ],
            ]),
            pinnedRows: new Map([["mover", pin]]),
            confirmed: new Map(),
            childDeltas: new Map(),
          },
        });
      });
      const mover = await screen.findByTestId("epic-sidebar-item-mover");
      expect(holderRow.contains(mover)).toBe(false);

      fireEvent.click(screen.getByTestId("probe-root-only"));
      fireEvent.click(mover, { ctrlKey: true });

      expect(screen.getByTestId("probe-selection").textContent).toBe(
        JSON.stringify({ include: [], exclude: ["mover"] }),
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("keeps a selected row checked and toggleable through the chain of its pick when its served source range goes stale during a move", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const holder = entryOf("holder", {});
    lane.upsert([
      entryOf("mover", {}),
      { ...holder, artifact: { ...holder.artifact, layout: "folder" } },
      entryOf("resident", { parentId: "holder" }),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            <SelectionProbe />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    const answerLane = (): void => {
      act(() => {
        lane.flush();
      });
    };
    try {
      const holderRow = await waitFor(() => {
        answerLane();
        return screen.getByTestId("epic-sidebar-item-holder");
      });
      const chevron = holderRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("holder has no expansion control");
      fireEvent.click(chevron);
      await waitFor(() => {
        answerLane();
        screen.getByTestId("epic-sidebar-item-resident");
      });
      session.acquirePin("mover", "row");
      const pin = await waitFor(() => {
        answerLane();
        const read = readArtifactPin(session, "mover", "row");
        if (read.state !== "live") throw new Error("mover has no live pin");
        return read.row;
      });
      fireEvent.click(await screen.findByTestId("epic-sidebar-item-mover"), {
        ctrlKey: true,
      });
      expect(screen.getByTestId("probe-selection").textContent).toBe(
        JSON.stringify({ include: ["mover"], exclude: [] }),
      );

      // The move draws the row under the holder; then the root level's range
      // goes stale, while the pin and the destination stay current.
      act(() => {
        handle.store.setState({
          indexWrites: {
            overlay: new Map([
              [
                "move-mover",
                {
                  kind: "reparent",
                  requestId: "move-mover",
                  nodeId: "mover",
                  parentId: "holder",
                  baseline: null,
                  landed: false,
                },
              ],
            ]),
            identities: new Map([
              [
                "move-mover",
                { kind: pin.artifact.kind, createdAt: pin.artifact.createdAt },
              ],
            ]),
            pinnedRows: new Map([["mover", pin]]),
            confirmed: new Map(),
            childDeltas: new Map(),
          },
        });
        lane.upsert([entryOf("another", {})]);
      });

      const mover = await screen.findByTestId("epic-sidebar-item-mover");
      expect(holderRow.contains(mover)).toBe(false);
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        true,
      );
      fireEvent.click(screen.getByTestId("epic-sidebar-select-mover"));

      expect(screen.getByTestId("probe-selection").textContent).toBe(
        JSON.stringify({ include: [], exclude: [] }),
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("keeps a row checked by Select All, and excludes it on a toggle, when its served source range goes stale during a move", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const holder = entryOf("holder", {});
    lane.upsert([
      entryOf("mover", {}),
      { ...holder, artifact: { ...holder.artifact, layout: "folder" } },
      entryOf("resident", { parentId: "holder" }),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            <SelectionProbe />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    const answerLane = (): void => {
      act(() => {
        lane.flush();
      });
    };
    try {
      const holderRow = await waitFor(() => {
        answerLane();
        return screen.getByTestId("epic-sidebar-item-holder");
      });
      const chevron = holderRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("holder has no expansion control");
      fireEvent.click(chevron);
      await waitFor(() => {
        answerLane();
        screen.getByTestId("epic-sidebar-item-resident");
      });
      session.acquirePin("mover", "row");
      const pin = await waitFor(() => {
        answerLane();
        const read = readArtifactPin(session, "mover", "row");
        if (read.state !== "live") throw new Error("mover has no live pin");
        return read.row;
      });
      fireEvent.click(screen.getByTestId("probe-select-all"));

      // The move draws the row under the holder; then the root level's range
      // goes stale, while the pin and the destination stay current.
      act(() => {
        handle.store.setState({
          indexWrites: {
            overlay: new Map([
              [
                "move-mover",
                {
                  kind: "reparent",
                  requestId: "move-mover",
                  nodeId: "mover",
                  parentId: "holder",
                  baseline: null,
                  landed: false,
                },
              ],
            ]),
            identities: new Map([
              [
                "move-mover",
                { kind: pin.artifact.kind, createdAt: pin.artifact.createdAt },
              ],
            ]),
            pinnedRows: new Map([["mover", pin]]),
            confirmed: new Map(),
            childDeltas: new Map(),
          },
        });
        lane.upsert([entryOf("another", {})]);
      });

      const mover = await screen.findByTestId("epic-sidebar-item-mover");
      expect(holderRow.contains(mover)).toBe(false);
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        true,
      );
      fireEvent.click(screen.getByTestId("epic-sidebar-select-mover"));

      expect(screen.getByTestId("probe-selection").textContent).toBe(
        JSON.stringify({ include: [], exclude: ["mover"] }),
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("keeps a row checked by Select All, and excludes it on a toggle, when no served range lists its source row during a move", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const holder = entryOf("holder", { updatedAt: 1000 });
    lane.upsert([
      entryOf("mover", { title: "zzz", updatedAt: 0 }),
      {
        ...holder,
        artifact: { ...holder.artifact, layout: "folder" },
      },
      entryOf("resident", { parentId: "holder", updatedAt: 1000 }),
      ...Array.from({ length: 400 }, (_, index) =>
        entryOf(`filler-${String(index).padStart(3, "0")}`, {
          title: `m${String(index).padStart(3, "0")}`,
        }),
      ),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            <SelectionProbe />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    const answerLane = (): void => {
      act(() => {
        lane.flush();
      });
    };
    try {
      const holderRow = await waitFor(() => {
        answerLane();
        return screen.getByTestId("epic-sidebar-item-holder");
      });
      const chevron = holderRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("holder has no expansion control");
      fireEvent.click(chevron);
      await waitFor(() => {
        answerLane();
        screen.getByTestId("epic-sidebar-item-resident");
      });
      session.acquirePin("mover", "row");
      const pin = await waitFor(() => {
        answerLane();
        const read = readArtifactPin(session, "mover", "row");
        if (read.state !== "live") throw new Error("mover has no live pin");
        return read.row;
      });
      // The root level is selected wholesale, the holder level is not.
      fireEvent.click(screen.getByTestId("probe-enter"));
      fireEvent.click(screen.getByTestId("probe-root-only"));

      // The move draws the row under the holder; then the root level's range
      // goes stale, while the pin and the destination stay current.
      act(() => {
        handle.store.setState({
          indexWrites: {
            overlay: new Map([
              [
                "move-mover",
                {
                  kind: "reparent",
                  requestId: "move-mover",
                  nodeId: "mover",
                  parentId: "holder",
                  baseline: null,
                  landed: false,
                },
              ],
            ]),
            identities: new Map([
              [
                "move-mover",
                { kind: pin.artifact.kind, createdAt: pin.artifact.createdAt },
              ],
            ]),
            pinnedRows: new Map([["mover", pin]]),
            confirmed: new Map(),
            childDeltas: new Map(),
          },
        });
      });

      const mover = await screen.findByTestId("epic-sidebar-item-mover");
      expect(holderRow.contains(mover)).toBe(false);
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        true,
      );
      fireEvent.click(screen.getByTestId("epic-sidebar-select-mover"));

      expect(screen.getByTestId("probe-selection").textContent).toBe(
        JSON.stringify({ include: [], exclude: ["mover"] }),
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("keeps a row checked by Select All, and excludes it on a toggle, when the two levels above its source have left the layout during a move", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const folder = (entry: FakeIndexEntry): FakeIndexEntry => ({
      ...entry,
      artifact: { ...entry.artifact, layout: "folder" },
    });
    lane.upsert([
      folder(entryOf("outer", { updatedAt: 3000 })),
      folder(entryOf("inner", { parentId: "outer", updatedAt: 3000 })),
      entryOf("mover", { parentId: "inner", updatedAt: 3000 }),
      folder(entryOf("dest", { updatedAt: 2000 })),
      entryOf("resident", { parentId: "dest", updatedAt: 2000 }),
      ...Array.from({ length: 400 }, (_, index) =>
        entryOf(`filler-${String(index).padStart(3, "0")}`, {
          title: `m${String(index).padStart(3, "0")}`,
        }),
      ),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <EvictableSelection evicted={EVICTED}>
              <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            </EvictableSelection>
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    const answerLane = (): void => {
      act(() => {
        lane.flush();
      });
    };
    const expand = async (id: string, child: string): Promise<void> => {
      const row = await waitFor(() => {
        answerLane();
        return screen.getByTestId(`epic-sidebar-item-${id}`);
      });
      const chevron = row.querySelector<HTMLElement>("span.cursor-pointer");
      if (chevron === null) throw new Error(`${id} has no expansion control`);
      fireEvent.click(chevron);
      await waitFor(() => {
        answerLane();
        screen.getByTestId(`epic-sidebar-item-${child}`);
      });
    };
    try {
      await expand("outer", "inner");
      await expand("inner", "mover");
      await expand("dest", "resident");
      session.acquirePin("mover", "row");
      const pin = await waitFor(() => {
        answerLane();
        const read = readArtifactPin(session, "mover", "row");
        if (read.state !== "live") throw new Error("mover has no live pin");
        return read.row;
      });
      fireEvent.click(screen.getByTestId("evictable-select-all"));
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        true,
      );

      // The move draws the row under `dest`, and the lane then drops the
      // levels of `outer` and `inner` while the root stays incomplete.
      act(() => {
        handle.store.setState({
          indexWrites: {
            overlay: new Map([
              [
                "move-mover",
                {
                  kind: "reparent",
                  requestId: "move-mover",
                  nodeId: "mover",
                  parentId: "dest",
                  baseline: "inner",
                  landed: false,
                },
              ],
            ]),
            identities: new Map([
              [
                "move-mover",
                { kind: pin.artifact.kind, createdAt: pin.artifact.createdAt },
              ],
            ]),
            pinnedRows: new Map([["mover", pin]]),
            confirmed: new Map(),
            childDeltas: new Map(),
          },
        });
      });
      fireEvent.click(screen.getByTestId("evictable-evict"));

      await screen.findByTestId("epic-sidebar-item-mover");
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        true,
      );
      fireEvent.click(screen.getByTestId("epic-sidebar-select-mover"));

      const selection: unknown = JSON.parse(
        screen.getByTestId("evictable-selection").textContent,
      );
      expect(selection).toMatchObject({ include: [], exclude: ["mover"] });
      expect(selection).toHaveProperty(
        "positions",
        expect.arrayContaining([{ kind: "artifact", artifactId: "inner" }]),
      );
      expect(screen.getByTestId("epic-sidebar-select-mover")).toHaveProperty(
        "checked",
        false,
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("shows a pending root create until it settles", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([entryOf("existing", {})]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByTestId("epic-sidebar-item-existing");
      act(() => {
        useLeftPanelStore
          .getState()
          .setLocalRootCreatePending(EPIC, "artifacts", "Draft");
      });
      const progress = screen.getByTestId("epic-sidebar-create-progress");
      expect(progress.getAttribute("role")).toBe("status");
      expect(progress.closest('[role="tree"]')).toBeNull();
      expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
      expect(screen.getByTestId("epic-sidebar-item-existing")).toBeTruthy();
      act(() => {
        useLeftPanelStore
          .getState()
          .clearLocalRootCreatePending(EPIC, "artifacts");
      });
      expect(screen.queryByTestId("epic-sidebar-create-progress")).toBeNull();
    } finally {
      useLeftPanelStore
        .getState()
        .clearLocalRootCreatePending(EPIC, "artifacts");
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("locates again if an ancestor moves while its revealed child is still offscreen", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert([
      ...Array.from({ length: 20 }, (_, index) =>
        entryOf(`before-${String(index)}`, { updatedAt: 100 + index }),
      ),
      entryOf("parent", { updatedAt: 1 }),
      entryOf("child", { parentId: "parent" }),
    ]);
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByRole("tree", { name: "Task artifacts tree" });
      act(() => {
        requestSidebarNodeReveal(TAB, "child");
      });
      await waitFor(() => {
        const answers = lane.session.deliveredOfKind("located");
        expect(answers.at(-1)?.answer).toMatchObject({
          result: "found",
          steps: [{ offset: 20 }, { offset: 0 }],
        });
        expect(
          lane.session
            .sentOfKind("watch")
            .some((frame) =>
              frame.levels.some(
                (level) =>
                  level.key.position.kind === "artifact" &&
                  level.key.position.artifactId === "parent",
              ),
            ),
        ).toBe(true);
      });
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB]?.nodeId,
      ).toBe("child");
      const before = lane.session.sentOfKind("locate").length;
      act(() => {
        lane.upsert([entryOf("new-first", { updatedAt: 1000 })]);
      });
      await waitFor(() => {
        expect(lane.session.sentOfKind("locate").length).toBeGreaterThan(
          before,
        );
        expect(
          lane.session.deliveredOfKind("located").at(-1)?.answer,
        ).toMatchObject({
          result: "found",
          steps: [{ offset: 21 }, { offset: 0 }],
        });
      });
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it.each(["deleted", "unknownId"] as const)(
    "consumes a %s reveal so the same target can be requested later",
    async (answer) => {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      lane.upsert([entryOf("existing", {})]);
      if (answer === "deleted") lane.remove([markerOf("missing")]);
      const session = createArtifactIndexSession({
        epicId: EPIC,
        streamClientFactory: indexStreamClientFactory(lane),
        schedule: (task) => {
          queueMicrotask(task);
        },
        now: () => 0,
      });
      const handle = openSeededArtifactStore(EPIC, [], null);
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={handle}>
            <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
              <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
            </ArtifactIndexSelectionProvider>
          </EpicSessionContext>
        </QueryClientProvider>,
      );
      try {
        await screen.findByTestId("epic-sidebar-item-existing");
        act(() => {
          requestSidebarNodeReveal(TAB, "missing");
        });
        await waitFor(() => {
          expect(
            lane.session.deliveredOfKind("located").at(-1)?.answer.result,
          ).toBe(answer);
          expect(
            useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB],
          ).toBeUndefined();
        });
        const before = lane.session.sentOfKind("locate").length;
        act(() => {
          lane.upsert([entryOf("missing", {})]);
          requestSidebarNodeReveal(TAB, "missing");
        });
        await waitFor(() => {
          expect(lane.session.sentOfKind("locate").length).toBeGreaterThan(
            before,
          );
          expect(
            lane.session.deliveredOfKind("located").at(-1)?.answer.result,
          ).toBe("found");
        });
      } finally {
        view.unmount();
        session.dispose();
        handle.dispose();
      }
    },
  );

  it("holds a bounded initial range for 24,000 artifacts", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    lane.upsert(rootEntries(24_000));
    const session = createArtifactIndexSession({
      epicId: EPIC,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <ArtifactIndexSelectionProvider session={session} tabId={TAB}>
            <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
          </ArtifactIndexSelectionProvider>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    try {
      await screen.findByTestId("epic-sidebar-item-a00000");
      expect(
        screen.queryAllByTestId(/^epic-sidebar-item-/).length,
      ).toBeLessThan(40);
      const watches = lane.session.sentOfKind("watch");
      const ranges = watches.at(-1)?.levels.flatMap((level) => level.ranges);
      if (ranges === undefined) throw new Error("no range watch");
      expect(ranges.length).toBeGreaterThan(0);
      expect(ranges.reduce((sum, range) => sum + range.count, 0)).toBeLessThan(
        1000,
      );
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });
});

function laneSessionOf(lane: FakeEpicIndexLane): ArtifactIndexSession {
  return createArtifactIndexSession({
    epicId: EPIC,
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => {
      queueMicrotask(task);
    },
    now: () => 0,
  });
}

function publishedRowOf(
  session: ArtifactIndexSession,
): IndexedArtifactRow | null {
  return readSidebarIndexRow({
    session,
    tabId: TAB,
    artifactId: "source",
  });
}

function PublishedSidebar(props: {
  readonly handle: OpenedStoreForTest;
  readonly session: ArtifactIndexSession;
}): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={props.handle}>
        <ArtifactIndexSelectionProvider session={props.session} tabId={TAB}>
          <ArtifactIndexTreePanelBody epicId={EPIC} tabId={TAB} />
        </ArtifactIndexSelectionProvider>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

function openPublishedLane(): FakeEpicIndexLane {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  const parent = entryOf("parent", {});
  lane.upsert([
    entryOf("source", {}),
    { ...parent, artifact: { ...parent.artifact, layout: "folder" } },
    entryOf("child", { parentId: "parent" }),
  ]);
  return lane;
}

describe("the sidebar the tab publishes, through the real provider", () => {
  it("is replaced by a redraw in one step, and never absent while the rows are still drawn", async () => {
    const lane = openPublishedLane();
    const session = laneSessionOf(lane);
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(<PublishedSidebar handle={handle} session={session} />);
    try {
      const parentRow = await screen.findByTestId("epic-sidebar-item-parent");
      await screen.findByTestId("epic-sidebar-item-source");
      expect(publishedRowOf(session)).not.toBeNull();
      const seen: (IndexedArtifactRow | null)[] = [];
      const stop = subscribeSidebarIndexSources(() => {
        seen.push(publishedRowOf(session));
      });
      const chevron = parentRow.querySelector<HTMLElement>(
        "span.cursor-pointer",
      );
      if (chevron === null) throw new Error("parent has no expansion control");

      fireEvent.click(chevron);
      await screen.findByTestId("epic-sidebar-item-child");
      stop();

      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((row) => row !== null)).toBe(true);
    } finally {
      view.unmount();
      session.dispose();
      handle.dispose();
    }
  });

  it("is withdrawn when the provider unmounts, and replaced in one step when its session changes", async () => {
    const lane = openPublishedLane();
    const session = laneSessionOf(lane);
    const next = laneSessionOf(lane);
    const handle = openSeededArtifactStore(EPIC, [], null);
    const view = render(<PublishedSidebar handle={handle} session={session} />);
    try {
      await screen.findByTestId("epic-sidebar-item-source");
      view.rerender(<PublishedSidebar handle={handle} session={next} />);
      await waitFor(() => expect(publishedRowOf(next)).not.toBeNull());

      expect(publishedRowOf(session)).toBeNull();

      const unmounted: (IndexedArtifactRow | null)[] = [];
      const stopAgain = subscribeSidebarIndexSources(() => {
        unmounted.push(publishedRowOf(next));
      });
      view.unmount();
      stopAgain();

      expect(publishedRowOf(next)).toBeNull();
      expect(unmounted).toEqual([null]);
    } finally {
      session.dispose();
      next.dispose();
      handle.dispose();
    }
  });
});
