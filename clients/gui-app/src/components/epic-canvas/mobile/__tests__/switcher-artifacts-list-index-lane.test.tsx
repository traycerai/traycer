/**
 * The phone's artifact category on a task read through the index lane: it
 * holds no artifact list, so every row comes from the lane's levels. Mounted
 * as the real list against the fake index lane. The scroller's height is
 * reported from here, since jsdom lays nothing out.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { EpicIndexPosition } from "@traycer/protocol/host/epic/index-subscribe";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { NO_INDEX_WRITES } from "@/stores/epics/artifact-index/index-write-overlay";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { openSeededArtifactStore } from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  servePagedTask,
  laneArtifactRecord,
  laneStateSnapshot,
  laneStatusSnapshot,
  LIVE_TASK,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const taskSelection = vi.hoisted(() => ({ enabled: true }));
vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    get TASK_STATE_SELECTION_SUPPORTED() {
      return taskSelection.enabled;
    },
  }),
);

const viewport = vi.hoisted(() => ({ height: 10_000, calls: 0 }));
vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-virtual")>();
  return {
    ...actual,
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) => {
      viewport.calls += 1;
      return actual.useVirtualizer({
        ...options,
        observeElementRect: (_instance, onRect) => {
          onRect({ width: 400, height: viewport.height });
          return () => undefined;
        },
        // A drawn row would measure 0px tall in jsdom; it measures its estimate.
        measureElement: (element, _entry, instance) =>
          instance.options.estimateSize(
            Number(element.getAttribute("data-index")),
          ),
      });
    },
  };
});

const holder = vi.hoisted(() => ({
  search: null as ArtifactSearchResults | null,
  activations: [] as EpicCanvasTileRef[],
  queries: [] as string[],
}));
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: (args: {
      readonly debouncedQuery: string;
    }): ArtifactSearchResults => {
      holder.queries.push(args.debouncedQuery);
      if (holder.search === null) throw new Error("no search fixture");
      return holder.search;
    },
  }),
);
vi.mock("@/components/epic-canvas/mobile/use-switcher-activate", () => ({
  useSwitcherActivate:
    (_tabId: string, onClose: () => void) =>
    (buildRef: () => EpicCanvasTileRef): void => {
      holder.activations.push(buildRef());
      onClose();
    },
}));
vi.mock(
  "@/components/epic-canvas/mobile/switcher-create-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/mobile/switcher-create-actions")
    >()),
    SwitcherNewArtifactMenu: () => (
      <button type="button" data-testid="new-artifact-action" />
    ),
  }),
);
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  return {
    ...actual,
    useEpicDeleteArtifact: () => ({ mutate: vi.fn(), isPending: false }),
    useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientFor.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const EPIC_ID = "epic-switcher-index";
const TAB_ID = "tab-switcher-index";
const INACTIVE_SEARCH: ArtifactSearchResults = {
  searchActive: false,
  scopeNotice: null,
  results: [],
  response: null,
  computerNeeded: false,
  isUnsupported: false,
  isError: false,
  isFetching: false,
  refetch: () => {},
};

/** The scroller reports its height from here, however the list measures it. */
class StubResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element): void {
    const contentRect = new DOMRect(0, 0, 400, viewport.height);
    const entry: ResizeObserverEntry = {
      target,
      contentRect,
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    };
    this.callback([entry], this);
  }
  unobserve(): void {
    return undefined;
  }
  disconnect(): void {
    return undefined;
  }
}

function isTree(element: Element): boolean {
  return element.getAttribute("role") === "tree";
}

function installViewport(): void {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return isTree(this) ? viewport.height : 0;
    },
  });
}

function removeViewport(): void {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
}

function isDisabled(element: HTMLElement): boolean {
  return (
    (element as HTMLButtonElement).disabled ||
    element.getAttribute("aria-disabled") === "true" ||
    element.hasAttribute("data-disabled")
  );
}

let rig: IndexLaneRig;
let handle: OpenedStoreForTest | null = null;
let servingHostId: string;

function mountListWith(onClose: () => void): void {
  if (handle === null) throw new Error("no store");
  render(
    <EpicSessionContext.Provider value={handle}>
      <SwitcherArtifactsList
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onClose={onClose}
      />
    </EpicSessionContext.Provider>,
    { wrapper: rig.Wrapper },
  );
}

function mountList(): void {
  mountListWith(() => undefined);
}

function watchedLevels() {
  return rig.lane.sessions.flatMap((session) =>
    session.sentOfKind("watch").flatMap((frame) => frame.levels),
  );
}

function watchedPositions(): EpicIndexPosition[] {
  return watchedLevels().map((level) => level.key.position);
}

/** The rows' ends: how far into a level the app has asked to read. */
function farthestRowAsked(): number {
  return Math.max(
    0,
    ...watchedLevels().flatMap((level) =>
      level.ranges.map((range) => range.start + range.count),
    ),
  );
}

/** The ranges of the newest watch frame that names the task root. */
function lastRootRanges(): ReadonlyArray<{
  readonly start: number;
  readonly count: number;
}> | null {
  const frames = rig.lane.sessions.flatMap((session) =>
    session.sentOfKind("watch"),
  );
  for (const frame of frames.reverse()) {
    const root = frame.levels.find(
      (level) => level.key.position.kind === "root",
    );
    if (root !== undefined) return root.ranges;
  }
  return null;
}

/** The place in the scroller of the row an element is drawn in. */
function dataIndexOf(element: HTMLElement): number {
  const item = element.closest('[role="treeitem"]');
  if (!(item instanceof HTMLElement)) throw new Error("not in a tree row");
  return Number(item.getAttribute("data-index"));
}

function rowIds(): string[] {
  return screen
    .queryAllByTestId(/^switcher-artifact-node-/)
    .map((node) => node.getAttribute("data-testid") ?? "");
}

beforeEach(() => {
  holder.search = INACTIVE_SEARCH;
  holder.activations.length = 0;
  holder.queries.length = 0;
  viewport.height = 10_000;
  viewport.calls = 0;
  installViewport();
  handle = openSeededArtifactStore(EPIC_ID, [], null);
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  const hostId = rig.questions.hostClient.getActiveHostId();
  if (hostId === null) throw new Error("the fake computer has no id");
  servingHostId = hostId;
  handleHostIds.set(handle, hostId);
});

afterEach(() => {
  cleanup();
  taskSelection.enabled = true;
  document.documentElement.style.removeProperty("font-size");
  removeViewport();
  handle?.dispose();
  handle = null;
  disposeIndexLaneRig();
});

describe("the phone artifact category on the index lane", () => {
  it("shows the name of a waiting create in the phone list", async () => {
    rig.lane.upsert([entryOf("present", { kind: "spec" })]);
    mountList();
    await screen.findByTestId("switcher-artifact-node-present");
    const mounted = handle;
    if (mounted === null) throw new Error("no store");
    act(() => {
      mounted.store.setState({
        indexWrites: {
          ...NO_INDEX_WRITES,
          created: new Map([
            [
              "waiting",
              { title: "Waiting spec", parentId: null, committedSeq: 1 },
            ],
          ]),
        },
      });
    });
    const row = screen.getByRole("treeitem", { name: "Waiting spec" });
    expect(within(row).getByRole("status").textContent).toContain(
      "Waiting spec",
    );
  });

  it("keeps the warm whole-list rows and their actions when the task status is held", async () => {
    taskSelection.enabled = true;
    disposeIndexLaneRig();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
    handle?.dispose();
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const wholeList = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    const status = lanes.statusCallbacks();
    const records = lanes.stateCallbacks();
    status.onPairSupport?.(true);
    status.onConnectionStatus("open", null, null, null);
    records.onNegotiatedMajor?.(1);
    records.onConnectionStatus("open", null, null, null);
    status.onSnapshot(
      {
        ...laneStatusSnapshot({
          authorityEpoch: "epoch-1",
          permissionRole: "editor",
          deletion: LIVE_TASK,
          chatMigrationGeneration: null,
        }),
        artifactPair: "state1",
      },
      true,
    );
    records.onSnapshot(
      laneStateSnapshot({
        authorityEpoch: "epoch-1",
        position: 0,
        basis: "cold",
        title: "Whole-list task",
        artifactRecords: [
          laneArtifactRecord({
            kind: "spec",
            id: "a-1",
            title: "Spec one",
            parentId: null,
            revision: 0,
          }),
        ],
        deletedArtifacts: [],
        commentThreads: [],
      }),
    );
    await wholeList.flush();
    expect(wholeList.store.getState().artifactRecordMode?.pair).toBe("state1");
    handle = wholeList;
    handleHostIds.set(wholeList, servingHostId);
    mountList();
    const row = screen.getByTestId("switcher-artifact-node-a-1");
    expect(screen.getByTestId("new-artifact-action")).toBeTruthy();

    await act(async () => {
      status.onConnectionStatus("reconnecting", null, null, "held");
      await wholeList.flush();
    });

    expect(wholeList.store.getState().artifactRecordMode).toBeNull();
    expect(screen.getByTestId("switcher-artifact-node-a-1")).toBe(row);
    expect(screen.queryByText("Loading artifacts…")).toBeNull();
    expect(screen.getByTestId("new-artifact-action")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Actions for Spec one" }),
    ).toBeTruthy();
  });

  it("draws the lane's root rows when the projection holds no artifact", async () => {
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "Spec one" }),
      entryOf("a-2", { kind: "ticket", title: "Ticket two" }),
    ]);

    mountList();

    expect(
      await screen.findByTestId("switcher-artifact-node-a-1"),
    ).toBeTruthy();
    expect(screen.getByTestId("switcher-artifact-node-a-2")).toBeTruthy();
    expect(screen.queryByTestId("epic-artifact-sidebar-empty")).toBeNull();
  });

  it("shows no 'No artifacts yet' for an index that is not confirmed, and says so once it is", async () => {
    rig.lane.setIndexConfirmed(false);
    // A paged task projects no artifact list to read emptiness from.
    handle?.dispose();
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const paged = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    servePagedTask(lanes, rig.lane.authorityEpoch);
    await paged.flush();
    handle = paged;
    handleHostIds.set(paged, servingHostId);

    mountList();

    await screen.findByTestId("switcher-artifact-index-loading");
    expect(screen.queryByTestId("epic-artifact-sidebar-empty")).toBeNull();

    act(() => rig.lane.setIndexConfirmed(true));

    expect(
      await screen.findByTestId("epic-artifact-sidebar-empty"),
    ).toBeTruthy();
    expect(screen.queryByTestId("switcher-artifact-index-loading")).toBeNull();
  });

  it("starts collapsed, and reads a branch's or a folder's rows only once it is expanded", async () => {
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "Spec one" }),
      entryOf("c-1", { kind: "spec", title: "Child", parentId: "a-1" }),
      entryOf("f-1", {
        kind: "spec",
        title: "Filed",
        relativePath: "notes/f-1.md",
      }),
    ]);

    mountList();
    await screen.findByTestId("switcher-artifact-node-a-1");
    await screen.findByRole("button", { name: "Expand notes" });

    expect(screen.queryByTestId("switcher-artifact-node-c-1")).toBeNull();
    expect(screen.queryByTestId("switcher-artifact-node-f-1")).toBeNull();
    expect(
      watchedPositions().every((position) => position.kind === "root"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Expand Spec one" }));

    expect(
      await screen.findByTestId("switcher-artifact-node-c-1"),
    ).toBeTruthy();
    expect(
      watchedPositions().some(
        (position) =>
          position.kind === "artifact" && position.artifactId === "a-1",
      ),
    ).toBe(true);
    expect(screen.queryByTestId("switcher-artifact-node-f-1")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand notes" }));

    expect(
      await screen.findByTestId("switcher-artifact-node-f-1"),
    ).toBeTruthy();
    expect(
      watchedPositions().some(
        (position) => position.kind === "folder" && position.path === "notes",
      ),
    ).toBe(true);
  });

  it("draws and reads only a window of a long level, and moves the window with the scroll", async () => {
    viewport.height = 300;
    rig.lane.upsert(
      Array.from({ length: 200 }, (_, index) =>
        entryOf(`r-${String(index).padStart(3, "0")}`, {
          kind: "spec",
          title: `Spec ${String(index).padStart(3, "0")}`,
          updatedAt: 1000 - index,
        }),
      ),
    );

    mountList();
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));

    expect(rowIds().length).toBeLessThan(40);
    await waitFor(() => expect(farthestRowAsked()).toBeGreaterThan(0));
    const firstAsk = farthestRowAsked();
    expect(firstAsk).toBeLessThanOrEqual(100);
    const firstRows = rowIds();

    const tree = screen.getByRole("tree");
    Object.defineProperty(tree, "scrollTop", {
      configurable: true,
      value: 46 * 120,
    });
    fireEvent.scroll(tree);

    await waitFor(() => expect(farthestRowAsked()).toBeGreaterThan(firstAsk));
    expect(farthestRowAsked()).toBeLessThanOrEqual(200);
    await waitFor(() => expect(rowIds()).not.toEqual(firstRows));
    expect(rowIds().length).toBeLessThan(40);
  });

  it("keeps the row's own actions beside an index row", async () => {
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec one" })]);
    mountList();
    const node = await screen.findByTestId("switcher-artifact-node-a-1");
    const item = node.closest('[role="treeitem"]');
    if (!(item instanceof HTMLElement))
      throw new Error("row is not a treeitem");

    fireEvent.pointerDown(within(item).getByTestId("switcher-more-a-1"), {
      button: 0,
    });

    expect(await screen.findByTestId("switcher-delete-a-1")).toBeTruthy();
    expect(screen.getByTestId("switcher-export-markdown-a-1")).toBeTruthy();
  });

  it("shows a host search hit the held rows do not hold, and opens it from an authoritative row pin on the serving computer", async () => {
    rig.lane.upsert([
      ...Array.from({ length: 30 }, (_, index) =>
        entryOf(`r-${String(index).padStart(2, "0")}`, {
          kind: "spec",
          title: `Spec ${String(index)}`,
        }),
      ),
      entryOf("far-1", { kind: "spec", title: "Far spec" }),
    ]);
    const hits = [
      {
        artifactId: "far-1",
        kind: "spec" as const,
        title: "Far spec",
        status: null,
        relativePath: "far-1.md",
        breadcrumb: [],
        sources: ["title" as const],
        score: 1,
        snippets: [],
      },
    ];
    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      results: hits,
      response: { results: hits, outcome: "ready", truncated: false },
    };
    mountList();

    const hit = await screen.findByTestId("switcher-artifact-row-far-1");
    expect(hit.textContent).toContain("Far spec");
    expect(screen.queryByRole("tree")).toBeNull();
    expect(holder.activations).toEqual([]);
    await waitFor(() => expect(isDisabled(hit)).toBe(false));

    fireEvent.click(hit);

    await waitFor(() => expect(holder.activations).toHaveLength(1));
    expect(holder.activations[0]).toMatchObject({
      id: "far-1",
      type: "spec",
      hostId: servingHostId,
    });
    expect(
      rig.lane.sessions.flatMap((session) =>
        session
          .sentOfKind("pin")
          .flatMap((frame) =>
            frame.pins.map((pin) => [pin.artifactId, pin.grade]),
          ),
      ),
    ).toContainEqual(["far-1", "row"]);
  });

  it("lays a long level out without the virtualizer, and maps a far scroll offset to far rows", async () => {
    viewport.height = 300;
    rig.lane.upsert(
      Array.from({ length: 2000 }, (_, index) =>
        entryOf(`r-${String(index).padStart(4, "0")}`, {
          kind: "spec",
          title: `Spec ${String(index).padStart(4, "0")}`,
          updatedAt: 10_000 - index,
        }),
      ),
    );

    mountList();
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));

    expect(viewport.calls).toBe(0);
    expect(rowIds().length).toBeLessThan(40);

    const tree = screen.getByRole("tree");
    Object.defineProperty(tree, "scrollTop", {
      configurable: true,
      value: 46 * 1500,
    });
    fireEvent.scroll(tree);

    await waitFor(() => {
      const positions = screen
        .getAllByRole("treeitem")
        .map((item) => Number(item.getAttribute("aria-posinset")));
      expect(Math.min(...positions)).toBeGreaterThan(1400);
      expect(Math.max(...positions)).toBeLessThan(1600);
    });
    expect(rowIds().length).toBeLessThan(40);
    expect(viewport.calls).toBe(0);
  });

  it("keeps a folder and an artifact at the touch height at a 12px root", async () => {
    document.documentElement.style.fontSize = "12px";
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "Spec one", updatedAt: 2 }),
      entryOf("a-2", {
        kind: "spec",
        title: "Filed spec",
        relativePath: "notes/a-2.md",
      }),
    ]);

    mountList();
    await screen.findByRole("button", { name: "Expand notes" });

    const items = screen.getAllByRole("treeitem");
    expect(items.map((item) => item.style.height)).toEqual(["44px", "44px"]);
    expect(items.map((item) => item.style.transform)).toEqual([
      "translateY(0px)",
      "translateY(45.5px)",
    ]);
    const spacer = screen.getByRole("tree").firstElementChild;
    if (!(spacer instanceof HTMLElement)) throw new Error("no spacer");
    expect(spacer.style.height).toBe("89.5px");
  });

  it("moves the window of a long level with the scroll at a 12px root, 45.5px to a row", async () => {
    document.documentElement.style.fontSize = "12px";
    viewport.height = 300;
    rig.lane.upsert(
      Array.from({ length: 200 }, (_, index) =>
        entryOf(`r-${String(index).padStart(3, "0")}`, {
          kind: "spec",
          title: `Spec ${String(index).padStart(3, "0")}`,
          updatedAt: 1000 - index,
        }),
      ),
    );
    mountList();
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
    expect(rowIds().length).toBeLessThan(40);

    const tree = screen.getByRole("tree");
    Object.defineProperty(tree, "scrollTop", {
      configurable: true,
      value: 45.5 * 120,
    });
    fireEvent.scroll(tree);

    await waitFor(() => {
      const places = screen
        .getAllByRole("treeitem")
        .map((item) => Number(item.getAttribute("data-index")));
      expect(Math.min(...places)).toBeGreaterThan(100);
      expect(Math.max(...places)).toBeLessThan(160);
    });
    expect(rowIds().length).toBeLessThan(40);
  });

  it.each([
    {
      name: "does not open a held hit when the person edited the search before its pin answered",
      edited: true,
    },
    {
      name: "opens a held hit when the search was not edited before its pin answered",
      edited: false,
    },
  ])("$name", async ({ edited }) => {
    rig.lane.upsert([
      entryOf("a-1", { kind: "spec", title: "Spec one" }),
      entryOf("far-1", { kind: "spec", title: "Far spec" }),
    ]);
    const hits = [
      {
        artifactId: "far-1",
        kind: "spec" as const,
        title: "Far spec",
        status: null,
        relativePath: "far-1.md",
        breadcrumb: [],
        sources: ["title" as const],
        score: 1,
        snippets: [],
      },
    ];
    holder.search = {
      ...INACTIVE_SEARCH,
      searchActive: true,
      results: hits,
      response: { results: hits, outcome: "ready", truncated: false },
    };
    mountList();
    const hit = await screen.findByTestId("switcher-artifact-row-far-1");
    await waitFor(() => expect(isDisabled(hit)).toBe(false));
    rig.lane.mode = "queued";

    fireEvent.click(hit);
    await waitFor(() =>
      expect(
        rig.lane.sessions.flatMap((session) => session.sentOfKind("pin")),
      ).not.toHaveLength(0),
    );
    if (edited) {
      const input = screen.getByLabelText("Search artifacts");
      fireEvent.change(input, { target: { value: "another word" } });
      expect((input as HTMLInputElement).value).toBe("another word");
      // The debounced query the search hook sees has not caught up yet.
      expect(holder.queries.at(-1)).toBe("");
    }
    act(() => rig.lane.flush());

    if (edited) {
      await act(async () => {
        await Promise.resolve();
      });
      expect(holder.activations).toEqual([]);
    } else {
      await waitFor(() => expect(holder.activations).toHaveLength(1));
    }
  });

  it("keeps a held Rename overlay, its draft and its trigger when the row's place moves out of the drawn window", async () => {
    viewport.height = 300;
    const stride = 46;
    // Root offsets: 200 rows sort before a-1 and z-1, 60 after, so a-1 and z-1
    // are root offsets 200 and 201, beyond the 100-row starting page.
    rig.lane.upsert([
      ...Array.from({ length: 200 }, (_, index) =>
        entryOf(`b-${String(index).padStart(3, "0")}`, {
          kind: "spec",
          title: `Before ${String(index).padStart(3, "0")}`,
          updatedAt: 3000 - index,
        }),
      ),
      entryOf("a-1", { kind: "spec", title: "Spec a-1", updatedAt: 1000 }),
      entryOf("z-1", { kind: "spec", title: "Spec z-1", updatedAt: 900 }),
      ...Array.from({ length: 60 }, (_, index) =>
        entryOf(`y-${String(index).padStart(2, "0")}`, {
          kind: "spec",
          title: `After ${String(index).padStart(2, "0")}`,
          updatedAt: 800 - index,
        }),
      ),
      ...Array.from({ length: 60 }, (_, index) =>
        entryOf(`c-${String(index).padStart(2, "0")}`, {
          kind: "spec",
          title: `Child ${String(index).padStart(2, "0")}`,
          parentId: "a-1",
          updatedAt: 500 - index,
        }),
      ),
    ]);
    mountList();
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0));
    const tree = screen.getByRole("tree");
    const scrollToRow = (row: number): void => {
      Object.defineProperty(tree, "scrollTop", {
        configurable: true,
        value: stride * row,
      });
      fireEvent.scroll(tree);
    };

    scrollToRow(196);
    const initialButton = await screen.findByTestId("switcher-more-z-1");
    const viewportRows = Math.ceil(viewport.height / stride);
    expect(dataIndexOf(initialButton)).toBe(201);
    fireEvent.pointerDown(initialButton, { button: 0 });
    const rename = await screen.findByTestId("switcher-rename-z-1");
    const trigger = screen.getByTestId("switcher-more-z-1");
    fireEvent.click(rename);
    const input = await screen.findByTestId("switcher-rename-input-z-1");
    fireEvent.change(input, { target: { value: "A draft title" } });

    fireEvent.click(screen.getByLabelText("Expand Spec a-1"));
    await waitFor(() =>
      expect(screen.getByTestId("switcher-artifact-node-c-00")).toBeTruthy(),
    );

    expect(screen.getByTestId("switcher-rename-input-z-1")).toBe(input);
    expect((input as HTMLInputElement).value).toBe("A draft title");
    expect(screen.getByTestId("switcher-more-z-1")).toBe(trigger);
    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();
    expect(dataIndexOf(trigger)).toBeGreaterThan(201 + viewportRows);
    // Scroll 36 rows into a-1's 60 children (they start at row 201): the drawn
    // window holds no root row at or past offset 201, so the app stops reading
    // those root ranges (the starting page may remain). Only the row's anchor
    // keeps the cached root row from being shed.
    scrollToRow(201 + 36);
    await waitFor(() => {
      const ranges = lastRootRanges();
      expect(ranges).not.toBeNull();
      expect(
        (ranges ?? []).every(
          (range) => range.start > 201 || range.start + range.count <= 201,
        ),
      ).toBe(true);
    });
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (session === null) throw new Error("no index session");

    act(() => {
      session.shedCache(Number.MAX_SAFE_INTEGER);
    });

    expect(screen.getByTestId("switcher-more-z-1")).toBe(trigger);
    expect(screen.getByTestId("switcher-rename-input-z-1")).toBe(input);
    expect((input as HTMLInputElement).value).toBe("A draft title");
    expect(screen.getByTestId("switcher-rename-dialog")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByTestId("switcher-rename-dialog")).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("disables the open controls of cached rows while the index is not confirmed", async () => {
    rig.lane.upsert([entryOf("a-1", { kind: "spec", title: "Spec one" })]);
    mountList();
    const row = await screen.findByTestId("switcher-artifact-row-a-1");
    expect(isDisabled(row)).toBe(false);
    const pinsBefore = rig.lane.sessions.flatMap((session) =>
      session.sentOfKind("pin"),
    ).length;

    act(() => rig.lane.setIndexConfirmed(false));

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId("switcher-artifact-row-a-1"))).toBe(
        true,
      ),
    );
    fireEvent.click(screen.getByTestId("switcher-artifact-row-a-1"));
    expect(holder.activations).toEqual([]);
    expect(
      rig.lane.sessions.flatMap((session) => session.sentOfKind("pin")),
    ).toHaveLength(pinsBefore);

    act(() => rig.lane.setIndexConfirmed(true));

    await waitFor(() =>
      expect(isDisabled(screen.getByTestId("switcher-artifact-row-a-1"))).toBe(
        false,
      ),
    );
  });
});

/**
 * A type-only page of the phone list: flat rows for the chosen types, a page
 * at a time, through the real `useArtifactTypeResults` and the fake computer's
 * `epic.index.searchTitles`. A row opens through the index lane's row pin.
 */
describe("the phone artifact category's type-only pages on the index lane", () => {
  const PAGE_TWO_CURSOR = "page-2";

  function page(ids: readonly string[], nextCursor: string | null) {
    return {
      kind: "answer" as const,
      hits: ids.map((id) => ({
        artifact: entryOf(id, { kind: "ticket", title: `Ticket ${id}` })
          .artifact,
        ancestors: [],
      })),
      nextCursor,
    };
  }

  beforeEach(() => {
    if (handle === null) throw new Error("no store");
    // The serving computer is the fake directory's own, not the rig's.
    handleHostIds.set(handle, mockLocalHostEntry.hostId);
    hostClientFor.current = rig.questions.hostClient;
    rig.lane.upsert(
      ["p1-a", "p1-b", "p2-a"].map((id) =>
        entryOf(id, { kind: "ticket", title: `Ticket ${id}` }),
      ),
    );
    rig.questions.answer("searchTitles", (request) =>
      request.cursor === PAGE_TWO_CURSOR
        ? page(["p2-a"], null)
        : page(["p1-a", "p1-b"], PAGE_TWO_CURSOR),
    );
    act(() => {
      useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "ticket");
    });
  });

  afterEach(() => {
    useLeftPanelStore.getState().clearArtifactTypeFilter(EPIC_ID);
    hostClientFor.current = null;
  });

  function pinnedIds(): string[] {
    return rig.lane.sessions.flatMap((session) =>
      session
        .sentOfKind("pin")
        .flatMap((frame) => frame.pins.map((pin) => pin.artifactId)),
    );
  }

  /** What the computer still holds interest in, as the fake lane serves it. */
  function servedPinIds(): string[] {
    return rig.lane.sessions.flatMap((session) => [
      ...(session.connection?.pins.keys() ?? []),
    ]);
  }

  /** The pins the computer has answered to the client. */
  function answeredPinIds(): string[] {
    return rig.lane.sessions.flatMap((session) =>
      session
        .deliveredOfKind("pins")
        .flatMap((frame) => frame.answers.map((answer) => answer.artifactId)),
    );
  }

  function unpinnedIds(): string[] {
    return rig.lane.sessions.flatMap((session) =>
      session.sentOfKind("unpin").flatMap((frame) => frame.artifactIds),
    );
  }

  it("releases a row pin that was still waiting when the person went to the next page, without waiting for the computer, and neither opens nor closes for it", async () => {
    const onClose = vi.fn();
    mountListWith(onClose);
    const held = await screen.findByTestId("switcher-artifact-row-p1-a");
    await waitFor(() => expect(isDisabled(held)).toBe(false));

    // The row's pin waits at the computer.
    rig.lane.mode = "queued";
    fireEvent.click(held);
    expect(holder.activations).toEqual([]);

    await waitFor(() => expect(pinnedIds()).toContain("p1-a"));

    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByTestId("switcher-artifact-row-p2-a");
    expect(screen.queryByTestId("switcher-artifact-row-p1-a")).toBeNull();

    // The page moved on, so the pin is let go before the computer has said
    // anything about it.
    await waitFor(() => expect(unpinnedIds()).toContain("p1-a"));

    // The computer then works through what was sent, pin and release in order,
    // and answers the pin the person no longer wants: the client has to be
    // seen receiving that answer before it is shown to have ignored it.
    act(() => rig.lane.flush());
    await waitFor(() => expect(answeredPinIds()).toContain("p1-a"));
    await act(() => Promise.resolve());

    expect(servedPinIds()).not.toContain("p1-a");
    expect(holder.activations).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("opens a row of the page it moved to, and closes the switcher once", async () => {
    const onClose = vi.fn();
    mountListWith(onClose);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    const fresh = await screen.findByTestId("switcher-artifact-row-p2-a");
    await waitFor(() => expect(isDisabled(fresh)).toBe(false));

    fireEvent.click(fresh);

    await waitFor(() => expect(holder.activations).toHaveLength(1));
    expect(holder.activations[0]).toMatchObject({
      id: "p2-a",
      type: "ticket",
      hostId: mockLocalHostEntry.hostId,
    });
    expect(pinnedIds()).toContain("p2-a");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
