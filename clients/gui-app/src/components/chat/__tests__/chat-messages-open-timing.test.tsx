import { act, cleanup, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { holdTileSurfacePaint } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { appLogger, type AppLogFields } from "@/lib/logger";
import { installOpenSelection } from "@/lib/perf/open-selection";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_A,
  SPEC_A,
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  BOT,
  EPIC_ID,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  scene,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

it.each([
  {
    view: "empty chat",
    transcript: { ...scene(null, []), courierSkin: false },
    label: "Start the conversation",
  },
  {
    view: "bot hiding all source messages",
    transcript: scene(null, [proseRow(1, "Hidden prose", 200, false)]),
    label: "Old bot",
  },
])("times the spec then the split $view", async ({ transcript, label }) => {
  installOldHistoryEnvironment();
  const originalTabs = useTabsStore.getState();
  const originalCanvas = useEpicCanvasStore.getState();
  const tabId = "task-tab";
  const chat = { ...CHAT_A, id: BOT, instanceId: "instance-fold" };
  const ref = { kind: "epic", id: tabId } as const;
  const id = tabItemId(ref);
  const lines: AppLogFields[] = [];
  const shown = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<void>();
  const log = vi
    .spyOn(appLogger, "info")
    .mockImplementation((message, fields) => {
      if (message !== "[open-timing]") return;
      lines.push(fields);
      if (fields.outcome === "shown") shown.resolve();
      if (fields.kind === "chat") completed.resolve();
    });
  const stop = installOpenSelection();
  const release = holdTileSurfacePaint(chat.instanceId);
  try {
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId, name: "Test" }, []);
    useEpicCanvasStore.setState({
      canvasByTabId: {
        [tabId]: {
          root: group("split", "horizontal", [
            pane("left", [SPEC_A.instanceId]),
            pane("right", [chat.instanceId]),
          ]),
          tilesByInstanceId: {
            [SPEC_A.instanceId]: SPEC_A,
            [chat.instanceId]: chat,
          },
          activePaneId: "left",
          sizesByGroupId: {},
        },
      },
    });
    mount(transcript);
    expect(screen.queryByText(label)).not.toBeNull();
    expect(screen.queryByTestId("chat-messages-scroll")).toBeNull();
    render(
      <TileFindScope
        node={SPEC_A}
        epicId={EPIC_ID}
        viewTabId={tabId}
        tileId="left"
        isActive
      >
        <div>Spec</div>
      </TileFindScope>,
    );
    vi.setTimerTickMode("nextTimerAsync");
    await act(async () => {
      useTabsStore.setState({
        items: [{ kind: "tab", id, ref }],
        activeItemId: id,
        stripOrder: [ref],
      });
      await shown.promise;
    });
    expect(lines).toEqual([
      expect.objectContaining({
        kind: "spec",
        chatId: null,
        outcome: "shown",
        rowsPaintedMs: null,
      }),
    ]);
    act(() => {
      useEpicCanvasStore.getState().setActiveTilePane(tabId, "right");
    });
    expect(lines).toHaveLength(1);
    await act(async () => {
      release();
      await completed.promise;
    });
    expect(lines[1]).toMatchObject({
      kind: "chat",
      chatId: BOT,
      outcome: "empty",
      rowsPaintedMs: null,
    });
    expect(lines[1].tileShownMs).toBeTypeOf("number");
    expect(lines[0].openId).not.toBe(lines[1].openId);
  } finally {
    vi.setTimerTickMode("manual");
    stop();
    release();
    cleanup();
    cleanUpOldHistoryEnvironment();
    useTabsStore.setState(originalTabs, true);
    useEpicCanvasStore.setState(originalCanvas, true);
    log.mockRestore();
  }
});
