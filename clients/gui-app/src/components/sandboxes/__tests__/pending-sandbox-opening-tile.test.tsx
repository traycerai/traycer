/**
 * The strip and the delivery of a held first message that an opening tile
 * draws: the real driver, strip and stores.
 */
// Load the shared boundary mocks before importing the components under test.
import {
  CODEX_READY,
  SANDBOX_HOST,
  SEEDED,
  SEND_ID,
  answerHost,
  createChatCalls,
  mount,
  seed,
  settleAsyncWork,
  waitForCreateChats,
} from "./pending-sandbox-send-fixture";

import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  holdOpeningText,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";

const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
const INSTANCE_ID = "opening-tile";

const OPENING_TILE: EpicCanvasTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

function record(): void {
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
}

/** The strip's tab, its pane holding `tiles`. */
function holdTiles(tiles: ReadonlyArray<EpicCanvasTileRef>): void {
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useEpicCanvasStore.setState({
    canvasByTabId: {
      "tab-1": {
        root: pane(
          "pane-1",
          tiles.map((tile) => tile.instanceId),
        ),
        activePaneId: "pane-1",
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
  });
}

function tileTypes(): ReadonlyArray<string> {
  const tiles =
    useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.tilesByInstanceId;
  return Object.values(tiles ?? {}).flatMap((tile) =>
    tile === undefined ? [] : [tile.type],
  );
}

/** The chat the delivered message is handed to, which opens it in its task. */
function handedChatId(): string | null {
  return (
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
      hostId: SANDBOX_HOST,
      userId: "user-1",
      epicId: "epic-1",
    })?.chatId ?? null
  );
}

beforeEach(() => {
  clearOpeningSends();
  seed(SEEDED);
});

afterEach(() => {
  reportChatTileComposing(INSTANCE_ID, false);
  clearOpeningSends();
  resetLandingDraftsForTests();
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
});

describe("the strip while an opening tile holds the message", () => {
  it("leaves the message to the tile that is in the tab", () => {
    record();
    holdTiles([OPENING_TILE]);

    mount();

    expect(screen.queryByTestId("pending-sandbox-send")).toBeNull();
  });

  it.each([
    [
      "this window has no record of it, after a reload or in another",
      false,
      true,
    ],
    ["the person closed the tile", true, false],
  ])("shows the message when %s", (_name, recorded, open) => {
    if (recorded) record();
    holdTiles(open ? [OPENING_TILE] : []);

    mount();

    expect(screen.getByTestId("pending-sandbox-send")).toBeTruthy();
  });
});

it("the driver leaves text typed in the tile in Drafts as it unmounts", () => {
  const typed = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "and then" }] },
    ],
  };
  record();
  holdTiles([OPENING_TILE]);
  const { unmount } = mount();
  act(() => holdOpeningText(CHAT_ID, typed));

  unmount();

  expect(
    useLandingDraftStore.getState().drafts.map(({ content }) => content),
  ).toEqual([typed]);
});

describe("delivery of a message an opening tile draws", () => {
  async function deliver(): Promise<void> {
    answerHost(SANDBOX_HOST, CODEX_READY);
    mount();
    await waitForCreateChats(1);
    await settleAsyncWork();
  }

  it("opens the chat once, in the opening tile's place", async () => {
    record();
    holdTiles([OPENING_TILE]);

    await deliver();

    expect(createChatCalls()).toHaveLength(1);
    expect(handedChatId()).toBe(CHAT_ID);
    expect(tileTypes()).toEqual(["chat"]);
  });

  it("opens the chat once with the tile closed, and puts no tile back", async () => {
    record();
    holdTiles([]);

    await deliver();

    expect(createChatCalls()).toHaveLength(1);
    expect(handedChatId()).toBe(CHAT_ID);
    expect(tileTypes()).toEqual([]);
  });

  it("hands the chat over only once the word being composed in the tile is done", async () => {
    record();
    holdTiles([OPENING_TILE]);
    reportChatTileComposing(INSTANCE_ID, true);

    await deliver();

    expect(handedChatId()).toBeNull();
    expect(tileTypes()).toEqual(["chat-opening"]);

    act(() => reportChatTileComposing(INSTANCE_ID, false));
    await settleAsyncWork();

    expect(createChatCalls()).toHaveLength(1);
    expect(handedChatId()).toBe(CHAT_ID);
    expect(tileTypes()).toEqual(["chat"]);
  });
});
