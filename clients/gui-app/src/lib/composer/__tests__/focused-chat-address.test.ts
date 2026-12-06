import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { emptyTabStripLayout } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  focusedChatAddress,
  restoredChatAddress,
} from "../focused-chat-address";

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

describe("focusedChatAddress", () => {
  it("is null with no tabs", () => {
    expect(focusedChatAddress()).toBeNull();
  });

  it("is null for a task tab whose focused tile is not a chat", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");
    expect(focusedChatAddress()).not.toBeNull();
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      type: "file",
      id: "file-1",
      instanceId: "file-1-instance",
      name: "file",
      hostId: "host-1",
    });

    expect(focusedChatAddress()).toBeNull();
  });

  it("names the focused tab's focused chat", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    expect(focusedChatAddress()).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
    });
  });

  it("follows the focused chat tile and the focused header tab", () => {
    const first = openEpicTab("epic-1");
    openChatTile(first, "chat-1");
    openChatTile(first, "chat-2");
    expect(focusedChatAddress()).toEqual({
      epicId: "epic-1",
      chatId: "chat-2",
    });

    const second = openEpicTab("epic-2");
    openChatTile(second, "chat-3");
    expect(focusedChatAddress()).toEqual({
      epicId: "epic-2",
      chatId: "chat-3",
    });

    useTabsStore.getState().focusRef({ kind: "epic", id: first });
    expect(focusedChatAddress()).toEqual({
      epicId: "epic-1",
      chatId: "chat-2",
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

    expect(focusedChatAddress()).toBeNull();
  });
});

describe("restoredChatAddress", () => {
  it("names the focused chat when the route opens the focused task tab", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    expect(restoredChatAddress(`/epics/epic-1/${tabId}`)).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
    });
    expect(restoredChatAddress(`/epics/epic-1/${tabId}/?x=1`)).toEqual({
      epicId: "epic-1",
      chatId: "chat-1",
    });
  });

  it("is null for a route of another tab, another surface or a draft", () => {
    const tabId = openEpicTab("epic-1");
    openChatTile(tabId, "chat-1");

    expect(restoredChatAddress("/epics/epic-1/other-tab")).toBeNull();
    expect(restoredChatAddress("/")).toBeNull();
    expect(restoredChatAddress("/settings")).toBeNull();
    expect(restoredChatAddress(`/epics/epic-1/${tabId}/extra`)).toBeNull();
    expect(restoredChatAddress("/epics/epic-1/%E0%A4%A")).toBeNull();
  });

  it("is null when no task tab is focused", () => {
    expect(restoredChatAddress("/epics/epic-1/tab-1")).toBeNull();
  });
});
