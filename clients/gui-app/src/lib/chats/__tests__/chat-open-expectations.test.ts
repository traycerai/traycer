import { act, renderHook } from "@testing-library/react";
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
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  setChatOpenExpectation,
  useChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
const TAB = "tab-1";
const neverOpens = (): boolean => false;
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
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(
      ADDRESS,
      { ...EXPECTED },
      "agt-public-1",
      neverOpens,
    );

    expect(tokenOf(ADDRESS)).toBe(first);
  });

  it.each([
    ["the asked text", EXPECTED, "AGT-PUBLIC-1"],
    ["the owner", { ...EXPECTED, ownerUserId: "owner-2" }, "agt-public-1"],
    ["the public id", { ...EXPECTED, publicId: null }, "agt-public-1"],
  ])("mints a new token when %s differs", (_name, expected, askedText) => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    const first = tokenOf(ADDRESS);

    setChatOpenExpectation(ADDRESS, expected, askedText, neverOpens);

    expect(tokenOf(ADDRESS)).not.toBe(first);
    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      expected,
      askedText,
    });
  });

  it("files an expectation unchecked, carrying the rule it was filed with", () => {
    const opens = (): boolean => true;

    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", opens);

    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
    expect(readChatOpenExpectation(ADDRESS)?.belowLineOpens()).toBe(true);
  });

  it("keeps the token and what was checked when an equal expectation is filed again, and takes the new rule", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    const first = tokenOf(ADDRESS);
    markChatOpenExpectationChecked(ADDRESS, first);

    setChatOpenExpectation(
      ADDRESS,
      { ...EXPECTED },
      "agt-public-1",
      () => true,
    );

    expect(tokenOf(ADDRESS)).toBe(first);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);
    expect(readChatOpenExpectation(ADDRESS)?.belowLineOpens()).toBe(true);
  });

  it("files a different expectation unchecked, whatever the one it replaces had checked", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));

    setChatOpenExpectation(
      ADDRESS,
      { ...EXPECTED, ownerUserId: "owner-2" },
      "agt-public-1",
      neverOpens,
    );

    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
  });

  it("keys an expectation by task, chat and host, so another host's tile for the chat id holds none", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

    expect(
      readChatOpenExpectation({ ...ADDRESS, hostId: "host-sibling" }),
    ).toBeNull();
    expect(
      readChatOpenExpectation({ ...ADDRESS, epicId: "task-2" }),
    ).toBeNull();
  });

  it("forgets an expectation on request", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

    clearChatOpenExpectation(ADDRESS);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });
});

describe("marking an open expectation checked", () => {
  it("marks the expectation of that token, and tells its readers", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    const { result } = renderHook(() => useChatOpenExpectation(ADDRESS));
    expect(result.current?.checked).toBe(false);

    act(() => {
      markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    });

    expect(result.current?.checked).toBe(true);
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);
  });

  it("marks nothing for another token: an earlier expectation's open does not check a later one", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    const earlier = tokenOf(ADDRESS);
    setChatOpenExpectation(
      ADDRESS,
      { ...EXPECTED, ownerUserId: "owner-2" },
      "agt-public-1",
      neverOpens,
    );

    markChatOpenExpectationChecked(ADDRESS, earlier);

    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(false);
  });

  it("marks nothing for an address that holds no expectation", () => {
    markChatOpenExpectationChecked(ADDRESS, "expectation-1");

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  });

  it("keeps the mark when the expectation's tile stays open, and drops it with the entry when the last tile closes", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-1", "host-1"));
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);
    markChatOpenExpectationChecked(ADDRESS, tokenOf(ADDRESS));
    expect(readChatOpenExpectation(ADDRESS)?.checked).toBe(true);

    closeTile(TAB, "inst-1");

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
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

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
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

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
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

    useEpicCanvasStore.getState().setActiveTab(OTHER_TAB);
    useEpicCanvasStore.getState().setActiveTab(TAB);

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });

  it("waits for a tile not opened yet, and survives an unrelated canvas change meanwhile", () => {
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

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
    setChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1", neverOpens);

    closeTile(TAB, "inst-sibling");

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
  });
});
