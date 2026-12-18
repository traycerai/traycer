/**
 * The child index of an artifact on a task read through the index lane: its
 * children come from the lane's levels under the artifact, read only around
 * what the body's scroll area shows, with this device's writes in flight
 * drawn over them. Driven through the real component over the real lane seam
 * and the real index session; the demand it makes is read from the levels the
 * lane itself has been asked to watch.
 *
 * jsdom has no layout: the scroll area's and the list's rects are stubbed,
 * and a `ResizeObserver` double runs only the callbacks of elements it was
 * asked to observe.
 */
import "@vitest/web-worker";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicIndexSort } from "@traycer/protocol/host/epic/index-subscribe";
import {
  entryOf,
  levelKey,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { ArtifactChildIndex } from "@/components/epic-canvas/renderers/artifact-child-index";
import { installResizeObserverDouble } from "@/components/epic-canvas/__tests__/resize-observer-double";
import type { ResizeObserverDouble } from "@/components/epic-canvas/__tests__/resize-observer-double";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { canonicalIndexLevelKey } from "@/stores/epics/artifact-index/artifact-index-store";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  openLaneSeam,
  type LaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";

const navigation = vi.hoisted(() => ({
  openTile: vi.fn((_intent: unknown, _provenance: unknown): null => null),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: navigation.openTile }),
}));

vi.mock("@/stores/settings/settings-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/settings/settings-store")>();
  const state = {
    artifactIconColorMode: "byType",
    artifactIconColors: {
      spec: "#fbbf24",
      ticket: "#a78bfa",
      story: "#34d399",
      review: "#fb7185",
    },
    tilePlacement: actual.DEFAULT_TILE_PLACEMENT_SETTINGS,
  };
  return {
    ...actual,
    useSettingsStore: Object.assign(
      (selector: (settingsState: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

// The row buttons are draggable through the real source; the double marks the
// ones it was given, so a button without the mark was never made draggable.
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    useDraggable: () => ({
      attributes: { "data-dnd-attached": "true" },
      listeners: {},
      setNodeRef: () => undefined,
      isDragging: false,
    }),
  };
});

const PARENT = "parent";
const EPIC_ID = "epic-lane-writes";
const UPDATED_DESC: EpicIndexSort = { field: "updated", direction: "desc" };
const ROW_PX = 32;

const seams: LaneSeam[] = [];
let observers: ResizeObserverDouble;

beforeEach(() => {
  observers = installResizeObserverDouble();
  navigation.openTile.mockClear();
});

afterEach(() => {
  cleanup();
  for (const seam of seams.splice(0)) seam.dispose();
  observers.restore();
  useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, "updated");
});

async function openTask(entries: readonly FakeIndexEntry[]): Promise<LaneSeam> {
  const seam = await openLaneSeam(entries);
  seams.push(seam);
  return seam;
}

/** The session's scheduled work runs, as it does between the app's frames. */
function settle(seam: LaneSeam): void {
  act(() => seam.records.settle());
}

/** Runs the session's work until `check` holds. */
async function eventually(seam: LaneSeam, check: () => void): Promise<void> {
  await vi.waitFor(() => {
    settle(seam);
    check();
  });
}

function mountIndex(seam: LaneSeam) {
  return render(
    <ArtifactIndexSessionContext.Provider value={seam.records.session}>
      <EpicSessionContext.Provider value={seam.handle}>
        <div data-artifact-body-scroll="" data-testid="area">
          <div data-testid="content">
            <ArtifactChildIndex
              epicId={EPIC_ID}
              parentId={PARENT}
              viewTabId="tab-1"
              hostId="host-1"
            />
          </div>
        </div>
      </EpicSessionContext.Provider>
    </ArtifactIndexSessionContext.Provider>,
  );
}

/** The levels the lane has been asked to watch, by canonical key, with their ranges. */
function demand(
  seam: LaneSeam,
): ReadonlyMap<string, readonly { start: number; count: number }[]> {
  const levels = new Map<string, readonly { start: number; count: number }[]>();
  for (const level of seam.records.lane.session.connection?.levels.values() ??
    []) {
    levels.set(canonicalIndexLevelKey(level.key), level.ranges);
  }
  return levels;
}

const keyOf = (position: Parameters<typeof levelKey>[0]): string =>
  canonicalIndexLevelKey(levelKey(position, UPDATED_DESC));

const PARENT_LEVEL = keyOf({ kind: "artifact", artifactId: PARENT });
const folderLevel = (path: string): string =>
  keyOf({
    kind: "folder",
    parent: { kind: "artifact", artifactId: PARENT },
    path,
  });

/** Whether every offset of `start..end` lies in one of the ranges. */
function covers(
  ranges: readonly { start: number; count: number }[] | undefined,
  start: number,
  end: number,
): boolean {
  if (ranges === undefined) return false;
  for (let offset = start; offset < end; offset += 1) {
    if (
      !ranges.some(
        (range) => offset >= range.start && offset < range.start + range.count,
      )
    )
      return false;
  }
  return true;
}

const rowOf = (id: string): HTMLElement | null =>
  screen.queryByTestId(`artifact-child-index-row-${id}`);
const drawnRows = (): HTMLElement[] =>
  screen.queryAllByTestId(/^artifact-child-index-row-/);
const skeletons = (): Element[] => [
  ...document.querySelectorAll('[data-slot="skeleton"]'),
];

/** The parent artifact and its children, the newest updated first at offset 0. */
function parentWithChildren(count: number): FakeIndexEntry[] {
  return [
    entryOf(PARENT, { kind: "spec" }),
    ...Array.from({ length: count }, (_, index) =>
      entryOf(`c-${String(index).padStart(4, "0")}`, {
        kind: "spec",
        parentId: PARENT,
        updatedAt: index + 1,
      }),
    ),
  ];
}

interface Layout {
  areaTop: number;
  areaHeight: number;
  listTop: number;
  listHeight: number;
}

function rect(top: number, height: number): DOMRect {
  return { top, height, bottom: top + height } as DOMRect;
}

/** Gives the mounted scroll area and list the layout jsdom lacks, and has the area measured. */
function layOut(layout: Layout): {
  readonly area: HTMLElement;
  readonly content: HTMLElement;
  readonly measure: () => void;
} {
  const area = screen.getByTestId("area");
  const content = screen.getByTestId("content");
  const list = screen.getByTestId("artifact-child-index").firstElementChild;
  if (!(list instanceof HTMLElement)) throw new Error("the list is not drawn");
  Object.defineProperty(area, "clientHeight", {
    configurable: true,
    get: () => layout.areaHeight,
  });
  area.getBoundingClientRect = () => rect(layout.areaTop, layout.areaHeight);
  list.getBoundingClientRect = () => rect(layout.listTop, layout.listHeight);
  return {
    area,
    content,
    measure: () => act(() => observers.fire(area)),
  };
}

describe("the child index on the index lane: folders", () => {
  /** `docs/` holds `deep/` holds the artifact `x`; the parent has no other child. */
  const NESTED: readonly FakeIndexEntry[] = [
    entryOf(PARENT, { kind: "spec" }),
    entryOf("x", {
      kind: "spec",
      parentId: PARENT,
      relativePath: "docs/deep/x.md",
    }),
  ];

  async function openNested(): Promise<LaneSeam> {
    const seam = await openTask(NESTED);
    seam.records.pin(PARENT);
    mountIndex(seam);
    await eventually(seam, () =>
      expect(
        screen.getByTestId("artifact-child-index-folder-docs"),
      ).toBeTruthy(),
    );
    return seam;
  }

  /** The folder button is enabled: the lane has answered the level that lists it. */
  async function untilEnabled(seam: LaneSeam, testId: string): Promise<void> {
    await eventually(seam, () =>
      expect(screen.getByTestId(testId).hasAttribute("disabled")).toBe(false),
    );
  }

  it("draws only the folder at first, collapsed, holding no level for a folder; expanding it holds its level and shows the nested folder collapsed; the artifact in the second is drawn deeper and opens, the folders never do", async () => {
    const seam = await openNested();
    const docs = screen.getByTestId("artifact-child-index-folder-docs");
    expect(docs.getAttribute("aria-expanded")).toBe("false");
    expect(drawnRows()).toEqual([]);
    expect(demand(seam).has(PARENT_LEVEL)).toBe(true);
    expect(demand(seam).has(folderLevel("docs"))).toBe(false);
    expect(demand(seam).has(folderLevel("docs/deep"))).toBe(false);

    await untilEnabled(seam, "artifact-child-index-folder-docs");
    fireEvent.click(docs);
    await eventually(seam, () =>
      expect(
        screen.getByTestId("artifact-child-index-folder-docs/deep"),
      ).toBeTruthy(),
    );
    expect(docs.getAttribute("aria-expanded")).toBe("true");
    expect(demand(seam).has(folderLevel("docs"))).toBe(true);
    const deep = screen.getByTestId("artifact-child-index-folder-docs/deep");
    expect(deep.getAttribute("aria-expanded")).toBe("false");
    expect(demand(seam).has(folderLevel("docs/deep"))).toBe(false);

    await untilEnabled(seam, "artifact-child-index-folder-docs/deep");
    fireEvent.click(deep);
    await eventually(seam, () => expect(rowOf("x")).not.toBeNull());
    expect(demand(seam).has(folderLevel("docs/deep"))).toBe(true);
    const row = rowOf("x");
    expect(row?.parentElement?.style.paddingInlineStart).toBe("2rem");

    fireEvent.click(screen.getByTestId("artifact-child-index-row-x"));
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
    const intent = navigation.openTile.mock.calls[0]?.[0] as TileOpenIntent;
    expect(intent.node.id).toBe("x");

    // A folder only toggles: clicking one opens nothing and it is no drag source.
    fireEvent.click(deep);
    fireEvent.click(docs);
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
    expect(docs.hasAttribute("data-dnd-attached")).toBe(false);
    expect(deep.hasAttribute("data-dnd-attached")).toBe(false);
  });

  it("releases the level of a folder, and of the folders inside it, when it collapses, and every level it held when it unmounts", async () => {
    const seam = await openNested();
    await untilEnabled(seam, "artifact-child-index-folder-docs");
    fireEvent.click(screen.getByTestId("artifact-child-index-folder-docs"));
    await untilEnabled(seam, "artifact-child-index-folder-docs/deep");
    fireEvent.click(
      screen.getByTestId("artifact-child-index-folder-docs/deep"),
    );
    await eventually(seam, () => {
      expect(demand(seam).has(folderLevel("docs"))).toBe(true);
      expect(demand(seam).has(folderLevel("docs/deep"))).toBe(true);
    });

    fireEvent.click(screen.getByTestId("artifact-child-index-folder-docs"));
    await eventually(seam, () => {
      expect(demand(seam).has(folderLevel("docs"))).toBe(false);
      expect(demand(seam).has(folderLevel("docs/deep"))).toBe(false);
    });
    expect(demand(seam).has(PARENT_LEVEL)).toBe(true);

    await untilEnabled(seam, "artifact-child-index-folder-docs");
    fireEvent.click(screen.getByTestId("artifact-child-index-folder-docs"));
    await eventually(seam, () =>
      expect(demand(seam).has(folderLevel("docs"))).toBe(true),
    );

    cleanup();
    await eventually(seam, () => expect(demand(seam).size).toBe(0));
  });
});

describe("the child index on the index lane: a long level", () => {
  const SIDEBAR_WINDOW = { start: 0, end: 50 };

  it("reads the rows the body shows around offset 600 together with the window the sidebar holds on the same level, draws them once answered, and opens the one at offset 610", async () => {
    const seam = await openTask(parentWithChildren(1000));
    seam.records.pin(PARENT);
    const sidebar = seam.records.session.holdLevel({
      position: { kind: "artifact", artifactId: PARENT },
      sort: UPDATED_DESC,
    });
    sidebar.setWindow(SIDEBAR_WINDOW);
    mountIndex(seam);
    await eventually(seam, () =>
      expect(screen.getByTestId("artifact-child-index")).toBeTruthy(),
    );
    const layout = {
      areaTop: 0,
      areaHeight: 10 * ROW_PX,
      listTop: -600 * ROW_PX,
      listHeight: 1000 * ROW_PX,
    };
    const { measure } = layOut(layout);
    measure();

    await eventually(seam, () => {
      const ranges = demand(seam).get(PARENT_LEVEL);
      expect(covers(ranges, 0, SIDEBAR_WINDOW.end)).toBe(true);
      expect(covers(ranges, 592, 618)).toBe(true);
    });
    // Offset 610 of 1000, newest first: the artifact updated at 1000 - 610.
    await eventually(seam, () => expect(rowOf("c-0389")).not.toBeNull());
    fireEvent.click(rowOf("c-0389") ?? document.body);
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
    const intent = navigation.openTile.mock.calls[0]?.[0] as TileOpenIntent;
    expect(intent.node.id).toBe("c-0389");
    sidebar.release();
  });

  it("shows a row not read yet as loading, not as an empty index, until the lane answers it", async () => {
    const seam = await openTask(parentWithChildren(1000));
    seam.records.pin(PARENT);
    mountIndex(seam);
    await eventually(seam, () =>
      expect(screen.getByTestId("artifact-child-index")).toBeTruthy(),
    );
    const layout = {
      areaTop: 0,
      areaHeight: 10 * ROW_PX,
      listTop: -600 * ROW_PX,
      listHeight: 1000 * ROW_PX,
    };
    const { measure } = layOut(layout);
    seam.records.lane.mode = "queued";

    measure();
    settle(seam);

    expect(screen.getByTestId("artifact-child-index")).toBeTruthy();
    expect(skeletons().length).toBeGreaterThan(0);
    expect(rowOf("c-0389")).toBeNull();

    seam.records.lane.flush();
    seam.records.lane.mode = "sync";
    await eventually(seam, () => expect(rowOf("c-0389")).not.toBeNull());
    expect(skeletons()).toEqual([]);
  });
});

describe("the child index on the index lane: the body's content changes under it", () => {
  it("measures again when only the content the area scrolls resizes, with no scroll and no resize of the area or the list", async () => {
    const seam = await openTask(parentWithChildren(20));
    seam.records.pin(PARENT);
    mountIndex(seam);
    await eventually(seam, () =>
      expect(screen.getByTestId("artifact-child-index")).toBeTruthy(),
    );
    const layout = {
      areaTop: 0,
      areaHeight: 10 * ROW_PX,
      listTop: 100_000,
      listHeight: 20 * ROW_PX,
    };
    const { content, measure } = layOut(layout);
    measure();
    settle(seam);
    expect(drawnRows()).toEqual([]);

    layout.listTop = 0;
    act(() => observers.fire(content));
    settle(seam);

    await eventually(seam, () => expect(drawnRows().length).toBeGreaterThan(0));
    expect(rowOf("c-0019")).not.toBeNull();
    expect(covers(demand(seam).get(PARENT_LEVEL), 0, 18)).toBe(true);
  });
});

describe("the child index on the index lane: gaps and empties", () => {
  it("draws the pinned row's child count as loading rows before the lane states a total, then the answered rows", async () => {
    const seam = await openTask(parentWithChildren(2));
    seam.records.pin(PARENT);
    seam.records.lane.mode = "queued";
    mountIndex(seam);
    settle(seam);

    expect(screen.getByTestId("artifact-child-index")).toBeTruthy();
    expect(skeletons()).toHaveLength(2);
    expect(drawnRows()).toEqual([]);

    seam.records.lane.flush();
    seam.records.lane.mode = "sync";
    await eventually(seam, () => expect(drawnRows()).toHaveLength(2));
    expect(skeletons()).toEqual([]);
  });

  it("renders nothing, and no child index element, for an artifact with no children", async () => {
    const seam = await openTask([entryOf(PARENT, { kind: "spec" })]);
    seam.records.pin(PARENT);

    mountIndex(seam);
    await eventually(seam, () =>
      expect(seam.records.session.store.getState().pins[PARENT]).toBeDefined(),
    );

    expect(screen.queryByTestId("artifact-child-index")).toBeNull();
    expect(skeletons()).toEqual([]);
  });
});

describe("the child index on the index lane: order and writes in flight", () => {
  it("is read updated descending whatever order the sidebar shows the task in", async () => {
    useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, "name");
    const seam = await openTask(parentWithChildren(3));
    seam.records.pin(PARENT);
    mountIndex(seam);
    await eventually(seam, () => expect(drawnRows()).toHaveLength(3));

    const watched = [
      ...(seam.records.lane.session.connection?.levels.values() ?? []),
    ];
    expect(watched.length).toBeGreaterThan(0);
    expect(watched.map((level) => level.key.sort)).toEqual(
      watched.map(() => UPDATED_DESC),
    );
    expect(drawnRows().map((row) => row.getAttribute("data-testid"))).toEqual([
      "artifact-child-index-row-c-0002",
      "artifact-child-index-row-c-0001",
      "artifact-child-index-row-c-0000",
    ]);
  });

  it("draws an artifact moved into the parent from this device before any answer shows it", async () => {
    const seam = await openTask([
      entryOf(PARENT, { kind: "spec" }),
      entryOf("moved", { kind: "spec" }),
    ]);
    seam.records.pin(PARENT);
    seam.records.pin("moved");
    mountIndex(seam);
    await eventually(seam, () =>
      expect(seam.records.session.store.getState().pins[PARENT]).toBeDefined(),
    );
    expect(screen.queryByTestId("artifact-child-index")).toBeNull();

    // No answer carries the move, so only the overlay can draw it.
    seam.holdEvidence();
    try {
      await act(async () => {
        await seam.handle.store.getState().enqueueWriteCommand({
          kind: "reparent-artifact",
          artifactId: "moved",
          parentId: PARENT,
        });
      });

      await eventually(seam, () => expect(rowOf("moved")).not.toBeNull());
      const pin = readArtifactPin(seam.records.session, PARENT, "row");
      expect(pin.state === "live" && pin.row.childCount).toBe(0);
    } finally {
      seam.releaseEvidence();
    }
  });
});
