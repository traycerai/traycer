import type { ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskPanelBotsList } from "@/components/task-bots/task-panel/task-panel";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicArtifactRef,
  EpicCanvasTileRef,
  TilePane,
} from "@/stores/epics/canvas/types";

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));
vi.mock("@/components/task-bots/task-panel/task-chat-indicator-scope", () => ({
  TaskChatIndicatorScope: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/components/task-bots/task-panel/use-task-bots", () => ({
  TaskPanelCanvasScreenProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
  useOpenTaskChatRows: () => [],
  useOpenTaskBots: () => [],
  useFrontBotChatId: () => null,
}));
vi.mock(
  "@/components/task-bots/task-panel/use-teammate-task-bots",
  async () => {
    const { createContext } = await import("react");
    return {
      TeammateTaskBotsContext: createContext([]),
      useTeammateTaskBots: () => [],
    };
  },
);
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ hostId: "host-A" }),
}));
vi.mock("@/components/task-bots/task-panel/use-add-folder-action", () => ({
  useAddFolderAction: () => null,
}));
vi.mock("@/lib/links/link-target-provider", () => ({
  LinkTargetProvider: (props: { readonly children: ReactNode }) => (
    <>{props.children}</>
  ),
}));
vi.mock("@/components/task-bots/task-panel/task-panel-bots-tab", () => ({
  TaskPanelBotsTab: () => null,
}));

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const OTHER_TAB_ID = "tab-2";

function tileRef(id: string, instanceId: string): EpicArtifactRef {
  return { id, instanceId, type: "spec", name: id, hostId: "host-A" };
}

function seedTabCanvas(
  tabId: string,
  tilesByInstanceId: Record<string, EpicCanvasTileRef>,
  activeTabId: string,
): void {
  const root: TilePane = {
    kind: "pane",
    id: `pane-${tabId}`,
    tabInstanceIds: Object.keys(tilesByInstanceId),
    activeTabId,
    previewTabId: null,
    activationHistory: [activeTabId],
  };
  useEpicCanvasStore.setState((state) => ({
    tabsById: {
      ...state.tabsById,
      [tabId]: { tabId, epicId: EPIC_ID, name: tabId },
    },
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: {
        root,
        activePaneId: root.id,
        tilesByInstanceId,
        sizesByGroupId: {},
      },
    },
  }));
}

describe("<TaskPanelBotsList /> close on shown tile change", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("does not call onClose on initial render", () => {
    seedTabCanvas(TAB_ID, { "inst-1": tileRef("a1", "inst-1") }, "inst-1");
    const onClose = vi.fn();

    render(
      <TaskPanelBotsList epicId={EPIC_ID} tabId={TAB_ID} onClose={onClose} />,
    );

    expect(onClose).not.toHaveBeenCalled();
  });

  it("calls onClose once when the tab's front tile changes", () => {
    const tiles = {
      "inst-1": tileRef("a1", "inst-1"),
      "inst-2": tileRef("a2", "inst-2"),
    };
    seedTabCanvas(TAB_ID, tiles, "inst-1");
    const onClose = vi.fn();

    render(
      <TaskPanelBotsList epicId={EPIC_ID} tabId={TAB_ID} onClose={onClose} />,
    );
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      seedTabCanvas(TAB_ID, tiles, "inst-2");
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when the tab's second-slot tile is set", () => {
    const tiles = {
      "inst-1": tileRef("a1", "inst-1"),
      "inst-2": tileRef("a2", "inst-2"),
    };
    seedTabCanvas(TAB_ID, tiles, "inst-1");
    const onClose = vi.fn();

    render(
      <TaskPanelBotsList epicId={EPIC_ID} tabId={TAB_ID} onClose={onClose} />,
    );
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      useEpicCanvasStore.getState().setMobileSecondaryTile(TAB_ID, {
        instanceId: "inst-2",
        transient: false,
      });
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not call onClose on an unrelated store change for another tab", () => {
    seedTabCanvas(TAB_ID, { "inst-1": tileRef("a1", "inst-1") }, "inst-1");
    const otherTiles = {
      "other-1": tileRef("b1", "other-1"),
      "other-2": tileRef("b2", "other-2"),
    };
    seedTabCanvas(OTHER_TAB_ID, otherTiles, "other-1");
    const onClose = vi.fn();

    render(
      <TaskPanelBotsList epicId={EPIC_ID} tabId={TAB_ID} onClose={onClose} />,
    );

    act(() => {
      seedTabCanvas(OTHER_TAB_ID, otherTiles, "other-2");
    });

    expect(onClose).not.toHaveBeenCalled();
  });
});
