/**
 * Delivery and ending of a new task's first message while its opening tile
 * waits: real canvas, opening, held-send and draft stores. The test plays the
 * window that drives the send, by writing its `delivery` or removing it.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { followOpeningSends } from "@/lib/sandboxes/opening-send-delivery";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
  type DraftSelection,
} from "@/stores/composer/composer-draft-store";
import {
  SPEC_A,
  SPEC_B,
  asPane,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  clearOpeningSends,
  holdOpeningSelection,
  holdOpeningText,
  noteOpeningLeavesTask,
  readOpeningSend,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const SEND_ID = "send-1";
const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
const INSTANCE_ID = "opening-tile";
const HOST_ID = "sandbox-host";

const OPENING_TILE: EpicCanvasTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

const CARET: DraftSelection = { from: 3, to: 3 };

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function canvasNow(): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId["tab-1"];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return canvas;
}

function chatTiles(): ReadonlyArray<EpicCanvasTileRef> {
  return Object.values(canvasNow().tilesByInstanceId).flatMap((tile) =>
    tile?.type === "chat" ? [tile] : [],
  );
}

/** The task's one pane holding `tiles`, with `front` showing. */
function seedPane(
  tiles: ReadonlyArray<EpicCanvasTileRef>,
  front: string,
): void {
  useEpicCanvasStore.setState({
    canvasByTabId: {
      "tab-1": {
        root: {
          ...pane(
            "pane-1",
            tiles.map((tile) => tile.instanceId),
          ),
          activeTabId: front,
        },
        activePaneId: "pane-1",
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
  });
}

function deliver(): void {
  usePendingSandboxSendStore.setState({
    sends: {
      [SEND_ID]: pendingSend({
        delivery: {
          chatId: CHAT_ID,
          hostId: HOST_ID,
          sandboxId: "sbx-1",
          readySeconds: 4,
        },
      }),
    },
  });
}

let stopFollowing: () => void = () => undefined;

beforeEach(() => {
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useComposerDraftStore.setState({ drafts: {} });
  clearOpeningSends();
  recordOpeningSend({
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: INSTANCE_ID,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  holdOpeningText(CHAT_ID, typed("and then the tests"));
  holdOpeningSelection(CHAT_ID, CARET);
  usePendingSandboxSendStore.setState({
    sends: { [SEND_ID]: pendingSend({}) },
  });
  stopFollowing = followOpeningSends();
});

afterEach(() => {
  stopFollowing();
  reportChatTileComposing(INSTANCE_ID, false);
  clearOpeningSends();
  usePendingSandboxSendStore.setState({ sends: {} });
  useComposerDraftStore.setState({ drafts: {} });
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
});

function chatDraft() {
  return readComposerDraftSnapshot({ epicId: "epic-1", chatId: CHAT_ID });
}

describe("a delivered opening", () => {
  it("gives its own slot to the delivered chat's tile, and its typed text to the chat's draft", () => {
    seedPane([SPEC_A, OPENING_TILE, SPEC_B], INSTANCE_ID);

    deliver();
    // Every later change to the held sends announces the delivery again.
    deliver();

    const shown = asPane(canvasNow().root);
    const [chat] = chatTiles();
    expect(chatTiles()).toEqual([
      {
        type: "chat",
        id: CHAT_ID,
        instanceId: chat.instanceId,
        name: "New chat",
        hostId: HOST_ID,
      },
    ]);
    expect(shown.tabInstanceIds).toEqual([
      SPEC_A.instanceId,
      chat.instanceId,
      SPEC_B.instanceId,
    ]);
    expect(shown.activeTabId).toBe(chat.instanceId);
    expect(chatDraft().content).toEqual(typed("and then the tests"));
    expect(chatDraft().selection).toEqual(CARET);
    expect(readOpeningSend(CHAT_ID)).toBeNull();
  });

  it("opens no tile when the person closed it, and still keeps the typed text", () => {
    seedPane([SPEC_A], SPEC_A.instanceId);

    deliver();

    expect(Object.keys(canvasNow().tilesByInstanceId)).toEqual([
      SPEC_A.instanceId,
    ]);
    expect(chatDraft().content).toEqual(typed("and then the tests"));
    expect(readOpeningSend(CHAT_ID)).toBeNull();
  });

  it("replaces a tile that was moved to another pane, there", () => {
    seedPane([SPEC_A, OPENING_TILE], INSTANCE_ID);
    useEpicCanvasStore.getState().splitPaneWithTab("tab-1", {
      sourcePaneId: "pane-1",
      tabId: INSTANCE_ID,
      targetPaneId: "pane-1",
      position: "right",
    });

    deliver();

    const [chat] = chatTiles();
    expect(
      collectPanes(canvasNow().root).map((each) => each.tabInstanceIds),
    ).toEqual([[SPEC_A.instanceId], [chat.instanceId]]);
  });

  it("waits for the word being composed in the box, then takes the text as it is at its end", () => {
    seedPane([OPENING_TILE], INSTANCE_ID);
    reportChatTileComposing(INSTANCE_ID, true);

    deliver();

    expect(chatTiles()).toEqual([]);
    expect(chatDraft().content).not.toEqual(typed("and then the tests"));

    holdOpeningText(CHAT_ID, typed("and then the tests too"));
    reportChatTileComposing(INSTANCE_ID, false);

    expect(chatTiles()).toHaveLength(1);
    expect(chatDraft().content).toEqual(typed("and then the tests too"));
  });
});

describe("a send that moves on while a word is composed", () => {
  beforeEach(() => {
    seedPane([OPENING_TILE], INSTANCE_ID);
    reportChatTileComposing(INSTANCE_ID, true);
  });

  it("is still delivered when it was delivered and then left the store", () => {
    deliver();
    usePendingSandboxSendStore.setState({ sends: {} });
    reportChatTileComposing(INSTANCE_ID, false);

    expect(chatTiles()).toHaveLength(1);
    expect(chatDraft().content).toEqual(typed("and then the tests"));
    expect(readOpeningSend(CHAT_ID)).toBeNull();
  });

  it("keeps its opening when it had gone and is held again", () => {
    usePendingSandboxSendStore.setState({ sends: {} });
    usePendingSandboxSendStore.setState({
      sends: { [SEND_ID]: pendingSend({}) },
    });
    reportChatTileComposing(INSTANCE_ID, false);

    expect(Object.keys(canvasNow().tilesByInstanceId)).toEqual([INSTANCE_ID]);
    expect(readOpeningSend(CHAT_ID)).not.toBeNull();
  });
});

describe("an opening whose send ends with no chat", () => {
  it("closes the tile and drops the record when its text is elsewhere, and it cannot be reopened", () => {
    seedPane([SPEC_A, OPENING_TILE], INSTANCE_ID);
    noteOpeningLeavesTask(SEND_ID, "text-elsewhere");

    usePendingSandboxSendStore.setState({ sends: {} });

    expect(Object.keys(canvasNow().tilesByInstanceId)).toEqual([
      SPEC_A.instanceId,
    ]);
    expect(readOpeningSend(CHAT_ID)).toBeNull();
    expect(
      Object.keys(
        useEpicCanvasStore.getState().closedTilePayloadsByTabId["tab-1"] ?? {},
      ),
    ).not.toContain(INSTANCE_ID);
  });
});
