import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { emptyTabStripLayout } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { focusedChatTile, restoredChatTile } from "../focused-chat-tile";

function resetStores(): void {
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
}

beforeEach(resetStores);
afterEach(resetStores);

function openEpicTab(epicId: string): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Task");
  useTabsStore.getState().ensurePresent({ kind: "epic", id: tabId });
  useTabsStore.getState().focusRef({ kind: "epic", id: tabId });
  return tabId;
}

function openChatTile(tabId: string, chatId: string): void {
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    type: "chat",
    id: chatId,
    instanceId: `${chatId}-instance`,
    name: chatId,
    hostId: "host-1",
  });
}

describe("focusedChatTile", () => {
  it("is null with no tabs", () => {
    expect(focusedChatTile()).toBeNull();
  });

  it("is null for a task tab whose focused tile is not a chat", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");
    expect(focusedChatTile()).not.toBeNull();
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      type: "file",
      id: "file-1",
      instanceId: "file-1-instance",
      name: "file",
      hostId: "host-1",
    });

    expect(focusedChatTile()).toBeNull();
  });

  it("names the focused tab's focused chat", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    expect(focusedChatTile()).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
      viewTabId: tabId,
      tileInstanceId: "chat-1-instance",
    });
  });

  it("follows the focused chat tile and the focused header tab", () => {
    const first = openEpicTab("epic-1");
    openChatTile(first, "chat-1");
    openChatTile(first, "chat-2");
    expect(focusedChatTile()).toEqual({
      epicId: "epic-1",
      chatId: "chat-2",
      viewTabId: first,
      tileInstanceId: "chat-2-instance",
    });

    const second = openEpicTab("epic-2");
    openChatTile(second, "chat-3");
    expect(focusedChatTile()).toEqual({
      epicId: "epic-2",
      chatId: "chat-3",
      viewTabId: second,
      tileInstanceId: "chat-3-instance",
    });

    useTabsStore.getState().focusRef({ kind: "epic", id: first });
    expect(focusedChatTile()).toEqual({
      epicId: "epic-1",
      chatId: "chat-2",
      viewTabId: first,
      tileInstanceId: "chat-2-instance",
    });
  });

  it("is null when the focused header tab is not a task", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings",
    });

    expect(focusedChatTile()).toBeNull();
  });
});

describe("restoredChatTile", () => {
  it("names the focused chat when the route opens the focused task tab", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    const tile = {
      epicId: "epic-1",
      chatId: "chat-1",
      viewTabId: tabId,
      tileInstanceId: "chat-1-instance",
    };

    expect(restoredChatTile(`/epics/epic-1/${tabId}`)).toEqual(tile);
    expect(restoredChatTile(`/epics/epic-1/${tabId}/?x=1`)).toEqual(tile);
  });

  it("is null for a route of another tab, another surface or a draft", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    expect(restoredChatTile("/epics/epic-1/other-tab")).toBeNull();
    expect(restoredChatTile("/")).toBeNull();
    expect(restoredChatTile("/settings")).toBeNull();
    expect(restoredChatTile(`/epics/epic-1/${tabId}/extra`)).toBeNull();
    expect(restoredChatTile("/epics/epic-1/%E0%A4%A")).toBeNull();
  });

  it("is null when no task tab is focused", () => {
    expect(restoredChatTile("/epics/epic-1/tab-1")).toBeNull();
  });
});
