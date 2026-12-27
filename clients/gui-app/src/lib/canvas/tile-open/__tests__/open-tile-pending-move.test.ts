import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { chatTileIntent } from "../intent";
import { MANUAL_TILE_OPEN, openTileWithNavigation } from "../open-tile";

const EPIC_ID = "epic-pending-move-open-gate";
const CHAT_ID = "chat-pending-move";

const pendingChatRecord: CompatibleChatRecordSummary = {
  chatId: CHAT_ID,
  ownerUserId: "user-test",
  originHostId: "host-test",
  title: "Moving chat",
  isTitleEditedByUser: false,
  parentChatId: null,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  runSettingsSummary: null,
  revision: 1,
  visibility: "private",
  origin: "own",
  docResident: false,
  evicted: false,
  pendingMove: true,
  ownerEpoch: 0,
};

function chatNode(id: string) {
  return makeOpenableNodeRef({
    id,
    instanceId: `instance-${id}`,
    type: "chat",
    name: "Chat",
    hostId: "host-test",
  });
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const session = newEmptyEpicSession(EPIC_ID, "host-test").handle;
  session.store.getState().applyChatRecords([pendingChatRecord], null);
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("openTileWithNavigation while a chat is pending conversion", () => {
  it("refuses a chat ref for the pending chat before it can create or focus a tab", () => {
    const navigateCalls: string[] = [];
    const navigateNested: NavigateNestedFocus = (epicId, _tabId, prepare) => {
      navigateCalls.push(epicId);
      return prepare();
    };
    const before = useEpicCanvasStore.getState().openTabOrder;

    const target = openTileWithNavigation(
      chatTileIntent(
        { node: chatNode(CHAT_ID), chatOwnerUserId: "user-test" },
        { epicId: EPIC_ID },
        "explicit",
        "direct_ui",
      ),
      navigateNested,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    expect(target).toBeNull();
    expect(navigateCalls).toEqual([]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(before);
  });

  it("opens a converted chat", () => {
    const convertedId = "chat-converted";
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error("expected the open session");
    session.store
      .getState()
      .applyChatRecords(
        [{ ...pendingChatRecord, chatId: convertedId, pendingMove: false }],
        null,
      );
    const navigateCalls: string[] = [];
    const navigateNested: NavigateNestedFocus = (epicId, _tabId, prepare) => {
      navigateCalls.push(epicId);
      return prepare();
    };
    const before = useEpicCanvasStore.getState().openTabOrder;

    const target = openTileWithNavigation(
      chatTileIntent(
        { node: chatNode(convertedId), chatOwnerUserId: "user-test" },
        { epicId: EPIC_ID },
        "explicit",
        "direct_ui",
      ),
      navigateNested,
      { ...MANUAL_TILE_OPEN, provenance: "user" },
    );

    expect(target).not.toBeNull();
    expect(navigateCalls).toEqual([EPIC_ID]);
    expect(useEpicCanvasStore.getState().openTabOrder).not.toEqual(before);
  });
});
