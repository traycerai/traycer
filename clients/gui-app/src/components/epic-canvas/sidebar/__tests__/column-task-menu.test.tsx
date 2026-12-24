import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { TaskPanelTaskItems } from "@/components/task-bots/task-panel/task-panel";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { ColumnTaskMenu, type ColumnTaskRename } from "../column-task-menu";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";

const pin = vi.hoisted(() => ({
  pinned: false,
  dispatch: vi.fn(),
}));

function reading(): TaskPinnedState {
  return {
    pinned: pin.pinned,
    home: undefined,
    hostId: null,
    pinnedKnown: true,
  };
}

// The menu around the rows has a suite of its own.
vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanelMoreMenu: (props: {
    readonly renderTaskItems: TaskPanelTaskItems;
  }) => (
    <DropdownMenu>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        {props.renderTaskItems((action) => action())}
      </DropdownMenuContent>
    </DropdownMenu>
  ),
}));
vi.mock("@/hooks/epic/use-epic-task-pinned-states-query", () => ({
  useEpicTaskPinnedStates: () => new Map([[EPIC_ID, reading()]]),
  useRetryUnansweredTaskPinReading: () => () => undefined,
}));
vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useEpicPinLocalHomeSupported: () => true,
}));
vi.mock("@/components/layout/tabs/tab-strip-controller", () => ({
  useTaskPinDispatch: () => pin.dispatch,
}));

function openMenu(rename: ColumnTaskRename | null): void {
  const client = new QueryClient();
  const Wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
  render(<ColumnTaskMenu epicId={EPIC_ID} tabId={TAB_ID} rename={rename} />, {
    wrapper: Wrapper,
  });
  fireEvent.keyDown(screen.getByRole("button", { name: "More" }), {
    key: "Enter",
  });
}

function rows(): readonly (string | null)[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

describe("<ColumnTaskMenu />", () => {
  beforeEach(() => {
    pin.pinned = false;
    pin.dispatch.mockReset();
    useAuthStore.setState({ status: "signed-in" });
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Fix uploads" }, []);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("offers Rename, Share and Pin, and starts the title's rename", () => {
    const start = vi.fn();
    openMenu({ start, busy: false });
    expect(rows()).toEqual(["Rename", "Share…", "Pin"]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    expect(start).toHaveBeenCalledOnce();
  });

  it("leaves Rename out where the title cannot be renamed", () => {
    openMenu(null);
    expect(rows()).toEqual(["Share…", "Pin"]);
  });

  it("opens the Sharing panel, and the column with it, from Share", () => {
    useLeftPanelStore.getState().setMainCollapsed(TAB_ID, true);
    openMenu(null);
    fireEvent.click(screen.getByRole("menuitem", { name: "Share…" }));

    const panels = useLeftPanelStore.getState();
    expect(panels.getActivePanelId(TAB_ID)).toBe("sharing");
    expect(panels.mainCollapsedByTabId[TAB_ID] ?? false).toBe(false);
  });

  it.each([
    [false, "Pin"],
    [true, "Unpin"],
  ])("turns a pin of %s around from %s", (pinned, label) => {
    pin.pinned = pinned;
    openMenu(null);
    fireEvent.click(screen.getByRole("menuitem", { name: label }));

    expect(pin.dispatch).toHaveBeenCalledExactlyOnceWith(
      EPIC_ID,
      !pinned,
      "Fix uploads",
      reading(),
    );
  });
});
