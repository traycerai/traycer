/**
 * The wait for a created chat across an in-place swap of the task's session.
 * Its own file: `new-chat.test.ts` replaces the registry module, and the swap
 * here is the real registry's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openCreatedChatWhenProjected } from "@/lib/commands/actions";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatListRow,
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const reportableWarningToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableWarningToast,
}));

const EPIC_ID = "epic-new-chat-session-swap";
const TAB_ID = "tab-new-chat-session-swap";
const CHAT_ID = "host-chat";

function openTileIds(): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    paneTabRefs(canvas, pane).map((tab) => tab.id),
  );
}

describe("openCreatedChatWhenProjected across a session swap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Command Epic" }, []);
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
      id: "existing-spec",
      instanceId: "inst-existing-spec",
      type: "spec",
      name: "Existing spec",
      hostId: "test-host",
    });
    reportableWarningToast.mockClear();
  });

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["after", "before"] as const)(
    "opens a chat that lands only in the successor, %s the swap, with no expiry warning",
    (landed) => {
      const outgoing = openLoadedEpicSession(EPIC_ID);
      mountEpicSession(outgoing);
      openCreatedChatWhenProjected({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        chatId: CHAT_ID,
        hostId: "test-host",
        placement: null,
        source: "direct_ui",
        provenance: "user",
      });
      const successor = openLoadedEpicSession(EPIC_ID);
      const landInSuccessor = (): void => {
        successor.store
          .getState()
          .applyChatRecords([chatListRow(CHAT_ID, "Host chat", 1)], null);
        expect(successor.store.getState().chats.allIds).toEqual([CHAT_ID]);
      };
      expect(openTileIds()).toEqual(["existing-spec"]);

      if (landed === "before") landInSuccessor();
      replaceMountedEpicSession(outgoing, successor);
      if (landed === "after") landInSuccessor();
      const openedOnArrival = openTileIds().includes(CHAT_ID);
      vi.advanceTimersByTime(30_000);

      expect({
        openedOnArrival,
        expiryWarnings: reportableWarningToast.mock.calls.length,
      }).toEqual({ openedOnArrival: true, expiryWarnings: 0 });
    },
  );
});
