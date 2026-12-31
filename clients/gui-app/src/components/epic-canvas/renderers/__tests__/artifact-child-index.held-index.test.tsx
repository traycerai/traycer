/** The child list under an artifact across a hold of the task's index. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { rectAt } from "@/components/epic-canvas/__tests__/resize-observer-double";
import { ArtifactChildIndex } from "@/components/epic-canvas/renderers/artifact-child-index";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { sentPlanSince } from "@/stores/epics/artifact-index/test-support/sent-plan";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

const navigation = vi.hoisted(() => ({ openTile: vi.fn(() => null) }));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: navigation.openTile }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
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

const ROW = "artifact-child-index-row-x";
const FOLDER = "artifact-child-index-folder-docs";

beforeEach(() => {
  resetIndexLaneTask();
  navigation.openTile.mockClear();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  vi.restoreAllMocks();
});

/** Whether the row offers itself to a drag, as its grab cursor says. */
const draggable = (): boolean =>
  screen.queryByTestId(ROW)?.classList.contains("cursor-grab") === true;

function clickRow(): void {
  const row = screen.queryByTestId(ROW);
  if (row !== null) fireEvent.click(row);
}

const expanded = (): string | null =>
  screen.getByTestId(FOLDER).getAttribute("aria-expanded");

/** The child list of `parent`, whose folder `docs` holds `x` above `y`, once it may be expanded. */
async function mountChildren(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([
    entryOf("parent", {}),
    entryOf("x", {
      parentId: "parent",
      relativePath: "docs/x.md",
      updatedAt: 2,
    }),
    entryOf("y", {
      parentId: "parent",
      relativePath: "docs/y.md",
      updatedAt: 1,
    }),
  ]);
  render(
    <InIndexLaneTask>
      <DndContext>
        <div data-artifact-body-scroll="">
          <ArtifactChildIndex
            epicId={TASK_EPIC_ID}
            parentId="parent"
            viewTabId="tab-children"
            hostId="host-1"
          />
        </div>
      </DndContext>
    </InIndexLaneTask>,
  );
  await waitFor(() =>
    expect(screen.getByTestId(FOLDER).hasAttribute("disabled")).toBe(false),
  );
  return lane;
}

/** Holds the task's index, once what the list asked for before has been sent. */
async function holdIndex(lane: FakeEpicIndexLane): Promise<void> {
  await act(() => Promise.resolve());
  onTheLane(() => lane.setIndexConfirmed(false));
  expect(
    getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
  ).toBeNull();
}

/** The watches sent for the folder's level. */
const folderWatches = (lane: FakeEpicIndexLane): number =>
  lane.session
    .sentOfKind("watch")
    .flatMap((frame) => frame.levels)
    .filter((level) => level.key.position.kind === "folder").length;

describe("the child list across a hold of the task's index", () => {
  it("keeps its rows and expanded folder, and a row neither opens nor drags", async () => {
    const lane = await mountChildren();
    fireEvent.click(screen.getByTestId(FOLDER));
    await screen.findByTestId(ROW);
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
    expect(draggable()).toBe(true);

    await holdIndex(lane);

    expect(screen.queryByTestId(ROW)).not.toBeNull();
    expect(expanded()).toBe("true");
    expect(draggable()).toBe(false);
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(1);

    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());

    await waitFor(() => expect(draggable()).toBe(true));
    expect(expanded()).toBe("true");
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(2);
  });

  it("keeps a folder never read collapsed, asks for nothing, and expands it after", async () => {
    const lane = await mountChildren();
    await holdIndex(lane);
    const asked = lane.session.sentOfKind("watch").length;

    fireEvent.click(screen.getByTestId(FOLDER));
    await act(() => Promise.resolve());

    expect(expanded()).toBe("false");
    expect(lane.session.sentOfKind("watch")).toHaveLength(asked);

    onTheLane(() => lane.setIndexConfirmed(true));
    fireEvent.click(screen.getByTestId(FOLDER));

    expect(await screen.findByTestId(ROW)).toBeTruthy();
    expect(expanded()).toBe("true");
  });

  it("expands a folder read before on the rows it kept, asks for nothing until the hold ends, and then reads it again", async () => {
    const lane = await mountChildren();
    fireEvent.click(screen.getByTestId(FOLDER));
    await screen.findByTestId(ROW);
    fireEvent.click(screen.getByTestId(FOLDER));
    await waitFor(() =>
      expect(lane.session.sentOfKind("unwatch")).toHaveLength(1),
    );
    expect(screen.queryByTestId(ROW)).toBeNull();
    await holdIndex(lane);
    const asked = lane.session.sentOfKind("watch").length;
    const askedForFolder = folderWatches(lane);

    fireEvent.click(screen.getByTestId(FOLDER));

    const row = screen.getByTestId(ROW);
    // Focus holds the row's level, and must not ask for it either.
    act(() => row.focus());
    await act(() => Promise.resolve());
    expect(expanded()).toBe("true");
    clickRow();
    expect(navigation.openTile).not.toHaveBeenCalled();
    expect(lane.session.sentOfKind("watch")).toHaveLength(asked);

    onTheLane(() => lane.setIndexConfirmed(true));

    await waitFor(() => expect(folderWatches(lane)).toBe(askedForFolder + 1));
    expect(screen.getByTestId(ROW)).toBe(row);
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
  });
});

describe("a child row whose artifact the index has said is gone", () => {
  const GONE = [
    {
      answer: "deleted",
      take: (lane: FakeEpicIndexLane) => lane.remove([markerOf("x")]),
    },
    {
      answer: "unknownId",
      take: (lane: FakeEpicIndexLane) => lane.forget(["x"]),
    },
  ] as const;

  /** `x` drawn and pinned, as its open tile pins it, once the pin says it is gone and its folder is yet to be read again. */
  async function goneBeforeItsFolderIsRead({
    answer,
    take,
  }: (typeof GONE)[number]) {
    const lane = await mountChildren();
    fireEvent.click(screen.getByTestId(FOLDER));
    await screen.findByTestId(ROW);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    session.acquirePin("x", "row");
    await waitFor(() =>
      expect(readArtifactPin(session, "x", "row").state).toBe("live"),
    );
    expect(draggable()).toBe(true);
    lane.mode = "queued";
    onTheLane(() => take(lane));
    expect(readArtifactPin(session, "x", "row").state).toBe(answer);
    expect(screen.queryByTestId(ROW)).not.toBeNull();
    return { lane, session };
  }

  it.each(GONE)("neither opens nor drags on $answer", async (gone) => {
    await goneBeforeItsFolderIsRead(gone);

    expect(draggable()).toBe(false);
    clickRow();
    expect(navigation.openTile).not.toHaveBeenCalled();
  });

  it.each(GONE)(
    "opens and drags again on $answer from before a hold, until this confirmation answers",
    async (gone) => {
      const { lane, session } = await goneBeforeItsFolderIsRead(gone);
      await holdIndex(lane);
      onTheLane(() => lane.setIndexConfirmed(true));
      await act(() => Promise.resolve());
      expect(readArtifactPin(session, "x", "row").state).toBe(gone.answer);
      expect(session.pinAnswerConfirmed("x")).toBe(false);

      expect(draggable()).toBe(true);
      clickRow();
      expect(navigation.openTile).toHaveBeenCalledTimes(1);
    },
  );
});

describe("a child row focused before a hold of the task's index", () => {
  const ROW_PX = 32;
  const CHILDREN = 300;

  it("sends nothing as it loses focus in the hold, and lets its level go after", async () => {
    const lane = indexLaneWith([
      entryOf("parent", {}),
      ...Array.from({ length: CHILDREN }, (_, index) =>
        entryOf(`c-${index}`, {
          parentId: "parent",
          updatedAt: CHILDREN - index,
        }),
      ),
    ]);
    // Replies are served by hand, a set time after what they answer was asked.
    lane.mode = "queued";
    const clock = { ms: 0 };
    vi.spyOn(performance, "now").mockImplementation(() => clock.ms);
    const answerAll = (): Promise<void> =>
      act(async () => {
        lane.flush();
        await Promise.resolve();
      });
    const view = render(
      <InIndexLaneTask>
        <DndContext>
          <div data-artifact-body-scroll="" data-testid="area">
            <ArtifactChildIndex
              epicId={TASK_EPIC_ID}
              parentId="parent"
              viewTabId="tab-children"
              hostId="host-1"
            />
          </div>
        </DndContext>
      </InIndexLaneTask>,
    );
    const watches = (): number => lane.session.sentOfKind("watch").length;
    await waitFor(() =>
      expect(lane.session.sentOfKind("pin").length).toBeGreaterThan(0),
    );
    clock.ms = 100;
    await answerAll();
    await waitFor(async () => {
      await answerAll();
      expect(
        screen.queryByTestId("artifact-child-index-row-c-0"),
      ).not.toBeNull();
    });

    // The reader moves 70 rows, which reads the next page ahead of them.
    const area = screen.getByTestId("area");
    const drawn = screen.getByTestId("artifact-child-index").firstElementChild;
    if (!(drawn instanceof HTMLElement)) throw new Error("no list");
    Object.defineProperty(area, "clientHeight", { value: 10 * ROW_PX });
    area.getBoundingClientRect = () => rectAt(0, 10 * ROW_PX);
    drawn.getBoundingClientRect = () => rectAt(-70 * ROW_PX, CHILDREN * ROW_PX);
    clock.ms = 1_000;
    const before = watches();
    fireEvent.scroll(area);
    await act(() => Promise.resolve());
    expect(watches()).toBe(before + 1);
    const row = screen.getByTestId("artifact-child-index-row-c-75");
    act(() => row.focus());
    await act(() => Promise.resolve());
    await holdIndex(lane);
    const held = lane.session.sentFrames.length;

    // By now the reader has stopped, and the page ahead is not needed.
    clock.ms = 2_000;
    act(() => row.blur());
    await act(() => Promise.resolve());

    expect(sentPlanSince(lane.session, held)).toEqual([]);

    const returned = lane.session.sentFrames.length;
    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());
    expect(sentPlanSince(lane.session, returned)).toEqual([
      "pin parent",
      "watch children of parent",
    ]);
    const leaving = lane.session.sentFrames.length;
    view.unmount();
    await waitFor(() =>
      expect(sentPlanSince(lane.session, leaving)).toContain(
        "unwatch children of parent",
      ),
    );
  });
});

/** The list of `parent`'s children, under a body of its own. */
function ChildList(props: { readonly name: string }) {
  return (
    <div data-artifact-body-scroll="" data-testid={props.name}>
      <ArtifactChildIndex
        epicId={TASK_EPIC_ID}
        parentId="parent"
        viewTabId="tab-children"
        hostId="host-1"
      />
    </div>
  );
}

describe("what a child folder sends across a hold of a subscription that stays open", () => {
  function docs(): FakeEpicIndexLane {
    return indexLaneWith([
      entryOf("parent", {}),
      entryOf("x", {
        parentId: "parent",
        relativePath: "docs/x.md",
        updatedAt: 2,
      }),
      entryOf("y", {
        parentId: "parent",
        relativePath: "docs/y.md",
        updatedAt: 1,
      }),
    ]);
  }

  /** The tab, and a list for each name in `lists`. */
  function lists(names: readonly string[]) {
    return (
      <InIndexLaneTask>
        <DndContext>
          {names.map((name) => (
            <ChildList key={name} name={name} />
          ))}
        </DndContext>
      </InIndexLaneTask>
    );
  }

  async function folderIn(name: string): Promise<HTMLElement> {
    const list = await screen.findByTestId(name);
    const folder = await within(list).findByTestId(FOLDER);
    await waitFor(() => expect(folder.hasAttribute("disabled")).toBe(false));
    return folder;
  }

  async function expandIn(name: string): Promise<void> {
    fireEvent.click(await folderIn(name));
    await within(screen.getByTestId(name)).findByTestId(ROW);
    await act(() => Promise.resolve());
  }

  function activeSession() {
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    return session;
  }

  /** Withdraws standing alone: the subscription stays open. */
  async function withdrawStanding(lane: FakeEpicIndexLane): Promise<number> {
    await holdIndex(lane);
    expect(lane.session.isOpen()).toBe(true);
    return lane.session.sentFrames.length;
  }

  async function restoreStanding(lane: FakeEpicIndexLane): Promise<number> {
    const from = lane.session.sentFrames.length;
    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());
    return from;
  }

  it("sends nothing as a folder read before is expanded, focused, collapsed and expanded again, then asks once for what is wanted", async () => {
    const lane = docs();
    render(lists(["one"]));
    await expandIn("one");
    fireEvent.click(await folderIn("one"));
    await act(() => Promise.resolve());
    const session = activeSession();
    // Held before the hold, as an open tile holds its artifact.
    session.acquirePin("x", "row");
    await waitFor(() => expect(session.pinAnswerConfirmed("x")).toBe(true));
    const held = await withdrawStanding(lane);
    const folder = screen.getByTestId(FOLDER);

    fireEvent.click(folder);
    act(() => screen.getByTestId(ROW).focus());
    await act(() => Promise.resolve());
    act(() => screen.getByTestId(ROW).blur());
    fireEvent.click(folder);
    await act(() => Promise.resolve());
    fireEvent.click(folder);
    await act(() => Promise.resolve());
    session.acquirePin("y", "row");
    await act(() => Promise.resolve());

    expect(sentPlanSince(lane.session, held)).toEqual([]);

    const returned = await restoreStanding(lane);

    // The list's own pin of its parent, and the one held before, ask again.
    expect(sentPlanSince(lane.session, returned)).toEqual([
      "pin parent",
      "pin x",
      "pin y",
      "watch folder docs of parent",
    ]);
  });

  it("sends nothing as a folder read before is collapsed in the hold, then stops watching it once", async () => {
    const lane = docs();
    render(lists(["one"]));
    await expandIn("one");
    const held = await withdrawStanding(lane);

    fireEvent.click(screen.getByTestId(FOLDER));
    await act(() => Promise.resolve());

    expect(screen.queryByTestId(ROW)).toBeNull();
    expect(sentPlanSince(lane.session, held)).toEqual([]);
    const returned = await restoreStanding(lane);
    expect(sentPlanSince(lane.session, returned)).toEqual([
      "pin parent",
      "unwatch folder docs of parent",
    ]);
  });

  it.each([
    {
      reader: "another list still holds the folder",
      left: ["two"],
      after: ["pin parent"],
    },
    {
      reader: "no other reader holds it",
      left: [],
      after: [
        "unpin parent",
        "unwatch children of parent",
        "unwatch folder docs of parent",
      ],
    },
  ])(
    "sends nothing as the parent's list unmounts in the hold, where $reader",
    async ({ left, after }) => {
      const lane = docs();
      const view = render(lists(["one", "two"].slice(0, 1 + left.length)));
      await expandIn("one");
      if (left.length > 0) await expandIn("two");
      const held = await withdrawStanding(lane);

      view.rerender(lists(left));
      await act(() => Promise.resolve());

      expect(sentPlanSince(lane.session, held)).toEqual([]);
      const returned = await restoreStanding(lane);
      expect(sentPlanSince(lane.session, returned)).toEqual(after);
    },
  );
});
