import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatDockKey,
  selectWorkerListEntry,
  useChatDockLineListOpen,
  useChatDockOpenSection,
  useChatDockOpenStore,
  useChatDockRequestsListOpen,
} from "@/stores/chats/chat-dock-open-store";

const EPIC = "epic-1";
const CHAT = "chat-a";
const KEY = chatDockKey(EPIC, CHAT);

function reset(): void {
  useChatDockOpenStore.setState({
    openByChat: new Map(),
    queueCollapsedByHostChat: new Map(),
  });
}

describe("chat dock open store: open requests list", () => {
  beforeEach(reset);
  afterEach(reset);

  it("opens and closes the requests list for a chat", () => {
    const { result } = renderHook(() => ({
      requestsOpen: useChatDockRequestsListOpen(KEY),
      lineListOpen: useChatDockLineListOpen(EPIC, CHAT),
      section: useChatDockOpenSection(KEY),
    }));

    expect(result.current).toEqual({
      requestsOpen: false,
      lineListOpen: false,
      section: null,
    });

    act(() => {
      useChatDockOpenStore.getState().setRequestsList(KEY, true);
    });
    expect(result.current).toEqual({
      requestsOpen: true,
      lineListOpen: true,
      section: null,
    });

    const whileOpen = useChatDockOpenStore.getState().openByChat;
    act(() => {
      useChatDockOpenStore.getState().setRequestsList(KEY, true);
    });
    expect(useChatDockOpenStore.getState().openByChat).toBe(whileOpen);

    act(() => {
      useChatDockOpenStore.getState().setRequestsList(KEY, false);
    });
    expect(result.current).toEqual({
      requestsOpen: false,
      lineListOpen: false,
      section: null,
    });
    expect(useChatDockOpenStore.getState().openByChat.has(KEY)).toBe(false);
  });

  it("replaces an open dock section and an open worker list when opened", () => {
    const store = useChatDockOpenStore.getState();
    store.toggleSection(KEY, "filesChanged");
    expect(useChatDockOpenStore.getState().openByChat.get(KEY)).toBe(
      "filesChanged",
    );

    store.setRequestsList(KEY, true);
    expect(useChatDockOpenStore.getState().openByChat.get(KEY)).toEqual({
      requests: true,
    });

    store.setWorkerList(EPIC, CHAT, { list: "working", shown: true });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC,
        CHAT,
      ),
    ).toEqual({ list: "working", shown: true });

    store.setRequestsList(KEY, true);
    expect(useChatDockOpenStore.getState().openByChat.get(KEY)).toEqual({
      requests: true,
    });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC,
        CHAT,
      ),
    ).toBeNull();
  });

  it("is replaced by a worker list or dock section opened after it", () => {
    const store = useChatDockOpenStore.getState();

    store.setRequestsList(KEY, true);
    store.setWorkerList(EPIC, CHAT, { list: "failed", shown: false });
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC,
        CHAT,
      ),
    ).toEqual({ list: "failed", shown: false });

    store.setRequestsList(KEY, true);
    store.toggleSection(KEY, "todo");
    expect(useChatDockOpenStore.getState().openByChat.get(KEY)).toBe("todo");
  });

  it("leaves another open list alone when closed", () => {
    const store = useChatDockOpenStore.getState();

    store.toggleSection(KEY, "todo");
    const withSection = useChatDockOpenStore.getState().openByChat;
    store.setRequestsList(KEY, false);
    expect(useChatDockOpenStore.getState().openByChat).toBe(withSection);
    expect(useChatDockOpenStore.getState().openByChat.get(KEY)).toBe("todo");

    store.setWorkerList(EPIC, CHAT, { list: "working", shown: true });
    const withWorker = useChatDockOpenStore.getState().openByChat;
    store.setRequestsList(KEY, false);
    expect(useChatDockOpenStore.getState().openByChat).toBe(withWorker);
    expect(
      selectWorkerListEntry(
        useChatDockOpenStore.getState().openByChat,
        EPIC,
        CHAT,
      ),
    ).toEqual({ list: "working", shown: true });
  });
});
