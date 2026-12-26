/** The child list under an artifact across a hold of the task's index. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  indexStreamClientFactory,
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
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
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

  it("sends no watch as it loses focus in the hold, and lets its level go after", async () => {
    indexLaneWith([]);
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    lane.upsert([
      entryOf("parent", {}),
      ...Array.from({ length: CHILDREN }, (_, index) =>
        entryOf(`c-${index}`, {
          parentId: "parent",
          updatedAt: CHILDREN - index,
        }),
      ),
    ]);
    const clock = { ms: 0 };
    const session = createArtifactIndexSession({
      epicId: TASK_EPIC_ID,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: queueMicrotask,
      now: () => clock.ms,
    });
    const list = (held: boolean) => (
      <InIndexLaneTask>
        <ArtifactIndexDisplaySessionContext value={session}>
          <ArtifactIndexSessionContext value={held ? null : session}>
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
          </ArtifactIndexSessionContext>
        </ArtifactIndexDisplaySessionContext>
      </InIndexLaneTask>
    );
    const answerAll = (): Promise<void> =>
      act(async () => {
        lane.flush();
        await Promise.resolve();
      });
    const watches = (): number => lane.session.sentOfKind("watch").length;
    const view = render(list(false));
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
    onTheLane(() => lane.setIndexConfirmed(false));
    view.rerender(list(true));
    await act(() => Promise.resolve());

    // By now the reader has stopped, and the page ahead is not needed.
    clock.ms = 2_000;
    act(() => row.blur());
    await act(() => Promise.resolve());

    expect(watches()).toBe(before + 1);

    onTheLane(() => lane.setIndexConfirmed(true));
    view.rerender(list(false));
    await act(() => Promise.resolve());
    expect(watches()).toBe(before + 2);
    view.unmount();
    await waitFor(() =>
      expect(lane.session.sentOfKind("unwatch")).toHaveLength(1),
    );
    session.dispose();
  });
});
