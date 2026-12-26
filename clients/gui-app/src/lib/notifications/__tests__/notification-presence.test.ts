import { afterEach, describe, expect, it, vi } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import {
  holdChatNotificationPresence,
  isDocumentFocused,
  readFocusedHostNotificationPresence,
  readHostNotificationPresenceFrame,
  setAppSuspended,
  subscribeHostNotificationPresence,
} from "@/lib/notifications/notification-presence";

describe("notification presence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __setBrowserDocumentHiddenForTests(false);
    setAppSuspended(false);
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      modalCanvasByTabId: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
  });

  it("projects focused active epic and chat into the v1.1 presence frame", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "chat-1",
        instanceId: "chat-instance-1",
        type: "chat",
        name: "Chat",
        hostId: "host-1",
      }),
    );

    expect(
      readHostNotificationPresenceFrame({
        windowId: "window-1",
        now: () => 123,
      }),
    ).toEqual({
      kind: "presence",
      hasBinaryPayload: false,
      windowId: "window-1",
      focused: true,
      entity: { epicId: "epic-1", chatId: "chat-1" },
      at: 123,
    });
    const release = holdChatNotificationPresence("chat-instance-1");
    try {
      expect(readFocusedHostNotificationPresence()).toEqual({
        originHostId: "host-1",
        entity: { epicId: "epic-1" },
      });
      expect(
        readHostNotificationPresenceFrame({
          windowId: "window-1",
          now: () => 124,
        }).entity,
      ).toEqual({ epicId: "epic-1" });
    } finally {
      release();
    }
    expect(readFocusedHostNotificationPresence()).toEqual({
      originHostId: "host-1",
      entity: { epicId: "epic-1", chatId: "chat-1" },
    });
  });

  it("projects a terminal tile into the presence entity", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");

    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "terminal-1",
      instanceId: "terminal-instance-1",
      type: "terminal",
      name: "Terminal",
      titleSource: "default",
      hostId: "host-1",
      cwd: "/repo",
    });
    expect(
      readHostNotificationPresenceFrame({ windowId: "window-1", now: () => 1 })
        .entity,
    ).toEqual({ epicId: "epic-1", chatId: "terminal-1" });
  });

  it("emits presence updates on focus and active route changes", () => {
    const sendPresence = vi.fn();
    const unsubscribe = subscribeHostNotificationPresence(sendPresence);

    window.dispatchEvent(new Event("focus"));
    useEpicCanvasStore.getState().openEpicTab("epic-2", "Epic 2");

    expect(sendPresence).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it("publishes what a tab's modal covers and uncovers", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "chat-1",
        instanceId: "chat-instance-1",
        type: "chat",
        name: "Chat",
        hostId: "host-1",
      }),
    );
    const published: unknown[] = [];
    const unsubscribe = subscribeHostNotificationPresence(() => {
      published.push(
        readHostNotificationPresenceFrame({
          windowId: "window-1",
          now: () => 1,
        }).entity,
      );
    });

    useEpicCanvasStore.getState().placeTileInModalFromSource(
      tabId,
      makeOpenableNodeRef({
        id: "spec-1",
        instanceId: "spec-instance-1",
        type: "spec",
        name: "Spec",
        hostId: "host-1",
      }),
      "direct_ui",
      undefined,
    );
    useEpicCanvasStore.getState().closeTileModal(tabId);

    expect(published).toEqual([
      { epicId: "epic-1" },
      { epicId: "epic-1", chatId: "chat-1" },
    ]);
    unsubscribe();
  });

  it("does not claim focus from a hidden document that still has focus", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic 1");
    useEpicCanvasStore.getState().openTileInTab(
      tabId,
      makeOpenableNodeRef({
        id: "chat-1",
        instanceId: "chat-instance-1",
        type: "chat",
        name: "Chat",
        hostId: "host-1",
      }),
    );
    const sendPresence = vi.fn();
    const unsubscribe = subscribeHostNotificationPresence(sendPresence);

    __setBrowserDocumentHiddenForTests(true);

    expect(sendPresence).toHaveBeenCalledTimes(1);
    expect(isDocumentFocused()).toBe(false);
    expect(
      readHostNotificationPresenceFrame({ windowId: "window-1", now: () => 1 })
        .focused,
    ).toBe(false);
    expect(readFocusedHostNotificationPresence()).toBeNull();
    unsubscribe();
  });

  it("stops claiming focus from the shell's background edge and restores it on foreground", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const sendPresence = vi.fn();
    const unsubscribe = subscribeHostNotificationPresence(sendPresence);

    setAppSuspended(true);
    expect(sendPresence).toHaveBeenCalledTimes(1);
    expect(isDocumentFocused()).toBe(false);

    setAppSuspended(false);
    expect(sendPresence).toHaveBeenCalledTimes(2);
    expect(isDocumentFocused()).toBe(true);
    unsubscribe();
  });
});
