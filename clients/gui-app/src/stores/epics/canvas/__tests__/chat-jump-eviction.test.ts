import { beforeEach, describe, expect, it } from "vitest";
import { epicCanvasKey } from "@/lib/persist";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_A,
  closeTileInTab,
  openInNewTab,
  SPEC_A,
} from "./canvas-test-fixtures";

const EPIC = "epic-jumps";
const OTHER_EPIC = "epic-without-the-jump";

interface World {
  /** The task tab holding the chat's tile and `SPEC_A`'s. */
  readonly chatTabId: string;
  /** Another task's tab, the active one. */
  readonly otherTabId: string;
  readonly closeChatTile: () => void;
}

/**
 * A jump parked for a chat's tile that never renders, and one for the whole
 * chat.
 */
function openWorld(): World {
  const chat = openInNewTab(EPIC, CHAT_A);
  useEpicCanvasStore.getState().openTileInTab(chat.tabId, SPEC_A);
  const other = openInNewTab(OTHER_EPIC, { ...SPEC_A, instanceId: "other" });
  const jumps = useChatTranscriptJumpStore.getState();
  jumps.requestTileJump(CHAT_A.instanceId, { kind: "end" });
  jumps.requestJump(CHAT_A.hostId, CHAT_A.id, { kind: "end" });
  return {
    chatTabId: chat.tabId,
    otherTabId: other.tabId,
    closeChatTile: chat.closeTile,
  };
}

const tabJumps = () =>
  Object.keys(useChatTranscriptJumpStore.getState().requestsByTab);
const chatJumps = () =>
  Object.keys(useChatTranscriptJumpStore.getState().requestsByChatId);

describe("a parked jump of a tile that never rendered", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useChatTranscriptJumpStore.setState(
      useChatTranscriptJumpStore.getInitialState(),
      true,
    );
  });

  it.each<{ readonly closing: string; readonly close: (w: World) => void }>([
    { closing: "the tile", close: (w) => w.closeChatTile() },
    {
      closing: "the task tab in view",
      close: (w) => {
        useEpicCanvasStore.getState().setActiveTab(w.chatTabId);
        useEpicCanvasStore.getState().closeTab(w.chatTabId);
      },
    },
    {
      closing: "the task tab in the background",
      close: (w) => useEpicCanvasStore.getState().closeTab(w.chatTabId),
    },
  ])("goes with $closing", ({ close }) => {
    const world = openWorld();
    const whole = chatJumps();

    close(world);

    expect(tabJumps()).toEqual([]);
    expect(chatJumps()).toEqual(whole);
  });

  it.each<{ readonly change: string; readonly make: (w: World) => void }>([
    {
      change: "another task tab closes",
      make: (w) => useEpicCanvasStore.getState().closeTab(w.otherTabId),
    },
    {
      change: "another tile closes",
      make: (w) => closeTileInTab(w.chatTabId, SPEC_A.instanceId),
    },
    {
      change: "the pane shows another tile",
      make: (w) => {
        const paneId =
          useEpicCanvasStore.getState().canvasByTabId[w.chatTabId]
            ?.activePaneId;
        if (paneId === undefined || paneId === null) throw new Error("no pane");
        for (const instanceId of [CHAT_A.instanceId, SPEC_A.instanceId]) {
          useEpicCanvasStore
            .getState()
            .setActiveTileTab(w.chatTabId, paneId, instanceId);
        }
      },
    },
    {
      change: "another task tab comes into view",
      make: (w) => {
        useEpicCanvasStore.getState().setActiveTab(w.chatTabId);
        useEpicCanvasStore.getState().setActiveTab(w.otherTabId);
      },
    },
    {
      change: "the task tabs are reordered",
      make: (w) => useEpicCanvasStore.getState().moveOpenTab(w.otherTabId, 0),
    },
  ])("stays when $change", ({ make }) => {
    const world = openWorld();
    const whole = chatJumps();
    const before = useEpicCanvasStore.getState();

    make(world);

    expect(useEpicCanvasStore.getState()).not.toBe(before);
    expect(tabJumps()).toEqual([CHAT_A.instanceId]);
    expect(chatJumps()).toEqual(whole);
  });
});
