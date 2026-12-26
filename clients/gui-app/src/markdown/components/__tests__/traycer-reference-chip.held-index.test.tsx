/** A spec reference in an old message across a hold of the task's index. */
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
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  onTheLane,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { makeTraycerReference } from "../make-traycer-reference";

const spies = vi.hoisted(() => ({
  opened: [] as TileOpenIntent[],
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => spies.navigate,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      spies.opened.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-1",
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

const SpecReference = makeTraycerReference({
  icon: <span />,
  idAttr: "data-spec-id",
  refKind: "spec",
  requiresNode: true,
});

beforeEach(() => {
  resetIndexLaneTask();
  spies.opened.length = 0;
  spies.navigate.mockClear();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

/** The chip's button, or `null` where the reference is drawn as plain text. */
const chip = (): HTMLElement | null =>
  screen.queryByRole("button", { name: "The design" });

/** Whether the chip offers itself to a drag, as its grab cursor says. */
const draggable = (): boolean =>
  chip()?.classList.contains("cursor-grab") === true;

function renderReference(): void {
  render(
    <InIndexLaneTask>
      <TooltipProvider>
        <EpicViewTabContext value="tab-reference">
          <DndContext>
            <SpecReference data-epic-id={TASK_EPIC_ID} data-spec-id="doc">
              The design
            </SpecReference>
          </DndContext>
        </EpicViewTabContext>
      </TooltipProvider>
    </InIndexLaneTask>,
  );
}

describe("a spec reference across a hold of the task's index", () => {
  it("stays a chip that neither opens nor drags, and does both again after", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    renderReference();
    fireEvent.click(await screen.findByRole("button", { name: "The design" }));
    expect(spies.opened).toHaveLength(1);
    expect(draggable()).toBe(true);

    onTheLane(() => lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).toBeNull();

    const held = chip();
    expect(held).not.toBeNull();
    expect(draggable()).toBe(false);
    if (held !== null) fireEvent.click(held);
    expect(spies.opened).toHaveLength(1);
    expect(spies.navigate).not.toHaveBeenCalled();

    onTheLane(() => lane.setIndexConfirmed(true));
    await act(() => Promise.resolve());

    fireEvent.click(await screen.findByRole("button", { name: "The design" }));
    expect(spies.opened).toHaveLength(2);
    expect(draggable()).toBe(true);
  });

  it("becomes plain text once the hold ends on an artifact deleted during it", async () => {
    const lane = indexLaneWith([entryOf("doc", { title: "Design doc" })]);
    renderReference();
    await screen.findByRole("button", { name: "The design" });
    onTheLane(() => lane.setIndexConfirmed(false));
    onTheLane(() => lane.remove([markerOf("doc")]));
    expect(chip()).not.toBeNull();

    onTheLane(() => lane.setIndexConfirmed(true));

    await waitFor(() => expect(chip()).toBeNull());
    fireEvent.click(screen.getByText("The design"));
    expect(spies.opened).toEqual([]);
    expect(spies.navigate).not.toHaveBeenCalled();
  });
});
