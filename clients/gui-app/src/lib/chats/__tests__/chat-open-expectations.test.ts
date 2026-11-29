import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import {
  __resetChatOpenExpectationsForTests,
  clearChatOpenExpectation,
  hasOpenChatTileAt,
  readChatOpenExpectation,
  setChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
const TAB = "tab-1";
const OTHER_TAB = "tab-2";

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB, ADDRESS.epicId, "Task");
});

afterEach(() => {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

function chatTile(instanceId: string, hostId: string): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: ADDRESS.chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId,
  });
}

/** Closes the tile `instanceId` wherever it sits on `tabId`'s canvas. */
function closeTile(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a canvas");
  for (const pane of collectPanes(canvas.root)) {
    if (!pane.tabInstanceIds.includes(instanceId)) continue;
    useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
    return;
  }
  throw new Error(`no open tile ${instanceId}`);
}

function tokenOf(address: ChatOpenAddress): string {
  const entry = readChatOpenExpectation(address);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

describe("filing an open expectation", () => {
  it("keeps an equal entry and its token, so opening the same agent again does not resubscribe an open tile", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(ADDRESS, { ...EXPECTED }, "agt-public-1");

    expect(tokenOf(ADDRESS)).toBe(first);
  });

  it.each([
    ["the asked text", EXPECTED, "AGT-PUBLIC-1"],
    ["the owner", { ...EXPECTED, ownerUserId: "owner-2" }, "agt-public-1"],
    ["the public id", { ...EXPECTED, publicId: null }, "agt-public-1"],
  ])("mints a new token when %s differs", (_name, expected, askedText) => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(ADDRESS, expected, askedText);

    expect(tokenOf(ADDRESS)).not.toBe(first);
    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      expected,
      askedText,
    });
  });

  it("keys an expectation by task, chat and host, so another host's tile for the chat id holds none", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    expect(
      readChatOpenExpectation({ ...ADDRESS, hostId: "host-sibling" }),
    ).toBeNull();
    expect(
      readChatOpenExpectation({ ...ADDRESS, epicId: "task-2" }),
    ).toBeNull();
  });

  it("forgets an expectation on request", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    clearChatOpenExpectation(ADDRESS);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("an open expectation while its tile is open", () => {
  it("reads whether a chat tile at an address (task, chat id, bound host) is open", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    const state = useEpicCanvasStore.getState();

    expect(hasOpenChatTileAt(state, ADDRESS)).toBe(true);
    expect(
      hasOpenChatTileAt(state, { ...ADDRESS, hostId: "host-sibling" }),
    ).toBe(false);
    expect(hasOpenChatTileAt(state, { ...ADDRESS, epicId: "task-2" })).toBe(
      false,
    );
  });

  it("is dropped when the last tile at its address closes, so a later ordinary open states nothing", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("is kept when one of two tiles at its address closes: the same task open in two tabs", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task again");
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile("inst-2", "host-1"));
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-1");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
    closeTile(OTHER_TAB, "inst-2");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("is kept on a tab switch: the tile stays on its canvas while the active tab changes", () => {
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(OTHER_TAB, "task-2", "Other");
    useEpicCanvasStore.getState().setActiveTab(TAB);
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    useEpicCanvasStore.getState().setActiveTab(OTHER_TAB);
    useEpicCanvasStore.getState().setActiveTab(TAB);

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });

  it("waits for a tile not opened yet, and survives an unrelated canvas change meanwhile", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    useEpicCanvasStore.getState().openTileInTab(
      TAB,
      makeOpenableNodeRef({
        id: "another-chat",
        instanceId: "inst-other",
        type: "chat",
        name: "Another",
        hostId: "host-1",
      }),
    );
    closeTile(TAB, "inst-other");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });

  it("is dropped only at its own address: another host's tile closing leaves it", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-sibling", "host-sibling"));
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");

    closeTile(TAB, "inst-sibling");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });
});
