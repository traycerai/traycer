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
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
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

describe("the child list across a hold of the task's index", () => {
  it("keeps its rows and expanded folder, and a row neither opens nor drags", async () => {
    const lane = indexLaneWith([
      entryOf("parent", {}),
      entryOf("x", { parentId: "parent", relativePath: "docs/x.md" }),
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
    fireEvent.click(screen.getByTestId(FOLDER));
    await screen.findByTestId(ROW);
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(1);
    expect(draggable()).toBe(true);

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();

    expect(screen.queryByTestId(ROW)).not.toBeNull();
    expect(screen.getByTestId(FOLDER).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(draggable()).toBe(false);
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(1);

    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());

    await waitFor(() => expect(draggable()).toBe(true));
    expect(screen.getByTestId(FOLDER).getAttribute("aria-expanded")).toBe(
      "true",
    );
    clickRow();
    expect(navigation.openTile).toHaveBeenCalledTimes(2);
  });
});
