import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
  useCourierDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The floating view eye at the top right of a chat's conversation: where the
 * chat offers the switch, once it has loaded. On a phone the chat the header
 * is for draws it too, as every other chat does, though the panel drawer holds
 * the switch as well.
 */

// The installed app's phone layout: the header is on and the tile is engaged,
// as in every tile of the phone shell, the pane form included. Only the
// context says whether the panel drawer's switch is for this tile.
vi.mock("@/components/layout/header/use-mobile-header-active", () => ({
  useMobileHeaderActive: () => true,
}));

const EPIC_ID = "epic-detailed-eye";
const HOST = "host-a";
const BOT = "eye-bot";
const OTHER_BOT = "eye-other-bot";

beforeEach(() => {
  const tile = taskChatTileRef({
    taskId: EPIC_ID,
    chatId: BOT,
    name: "Bot",
    ownerHostId: HOST,
    ownerUserId: null,
    sessionHostId: HOST,
  });
  useEngagedMobileTileStore.setState({
    byTabId: new Map([["eye-tab", tile]]),
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  DeliverableResizeObserver.instances.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useEngagedMobileTileStore.setState({ byTabId: new Map() });
});

/** The toggle for `BOT`, in a tile whose header is for `headerChat`. */
function mountToggle(headerChat: string | null): void {
  mountToggleFor({
    headerChat,
    oldHistory: { version: 1, state: "new" },
    hasMessages: true,
    loaded: true,
    hidden: false,
  });
}

/** The toggle for `BOT` whose host states `oldHistory` for it. */
function mountToggleFor(options: {
  readonly headerChat: string | null;
  readonly oldHistory: ChatOldHistory | undefined;
  readonly hasMessages: boolean;
  readonly loaded: boolean;
  readonly hidden: boolean;
}): void {
  const { headerChat, oldHistory, hasMessages, loaded, hidden } = options;
  const chats = [BOT, OTHER_BOT].map((id) =>
    chatProjection(id, {
      hostId: HOST,
      chatKind: "bot",
      oldHistory:
        id === BOT
          ? (oldHistory ?? { version: 1, state: "new" })
          : { version: 1, state: "new" },
    }),
  );
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <EpicSessionContext value={handle}>
      <MobileHeaderChatContext value={headerChat}>
        <CourierViewEyeScope
          chatId={BOT}
          loaded={loaded}
          hasMessages={hasMessages}
        >
          <CourierFloatingEye hidden={hidden} dock={null} />
        </CourierViewEyeScope>
      </MobileHeaderChatContext>
    </EpicSessionContext>,
  );
}

function toggle(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("the Detailed view eye", () => {
  it.each([null, BOT, OTHER_BOT])(
    "is drawn in both views whichever chat the phone's header is for (%s)",
    (headerChat) => {
      setCourierDetailedView(BOT, false);
      mountToggle(headerChat);
      expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
      expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
      cleanup();

      setCourierDetailedView(BOT, true);
      mountToggle(headerChat);
      expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");
      expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    },
  );

  it("floats at the top right of the chat pane inside its opaque plate", () => {
    setCourierDetailedView(BOT, false);
    mountToggle(null);
    const wrapper = screen.getByTestId("courier-floating-eye");
    expect(wrapper.contains(toggle())).toBe(true);
    expect(wrapper.className).toContain("absolute");
    expect(wrapper.style.right).toBe("4px");
    expect(wrapper.className).toContain("bg-canvas");
  });

  it("moves left of the minimap rail when the two meet vertically", () => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    setCourierDetailedView(BOT, true);
    const chats = [
      chatProjection(BOT, {
        hostId: HOST,
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
      }),
    ];
    warmEpic(EPIC_ID, chats);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);

    render(
      <EpicSessionContext value={handle}>
        <div data-testid="pane">
          <div data-chat-transcript="" />
          <div data-testid="chat-turn-minimap">
            <div aria-label="Message minimap controls" role="group" />
          </div>
          <CourierViewEyeScope chatId={BOT} loaded hasMessages>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        </div>
      </EpicSessionContext>,
    );

    const pane = screen.getByTestId("pane");
    const wrapper = screen.getByTestId("courier-floating-eye");
    const rail = screen.getByLabelText("Message minimap controls");
    const transcript = pane.querySelector("[data-chat-transcript]");
    if (!(transcript instanceof HTMLElement)) {
      throw new Error("missing transcript");
    }

    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 360, 360),
    );
    vi.spyOn(transcript, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 360, 360),
    );
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(332, 6, 24, 24),
    );
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(
      new DOMRect(330, 10, 18, 120),
    );

    act(() => {
      DeliverableResizeObserver.deliver();
    });

    // paneBox.right (360) - rail.left (330) + 6 = 36px
    expect(wrapper.style.right).toBe("36px");
    expect(pane.style.getPropertyValue("--courier-eye-bottom")).toBe("");
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "beside" });
    });
    expect(pane.style.getPropertyValue("--courier-eye-bottom")).toBe("30px");
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "below" });
    });
    expect(pane.style.getPropertyValue("--courier-eye-bottom")).toBe("");
  });

  it("moves left of the minimap rail when minimapSide flips from left to right with no resize", () => {
    vi.useFakeTimers();
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    const layout = useLayoutStore.getState();
    layout.setArrangement({ ...layout.arrangement, minimapSide: "left" });
    setCourierDetailedView(BOT, true);
    const chats = [
      chatProjection(BOT, {
        hostId: HOST,
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
      }),
    ];
    warmEpic(EPIC_ID, chats);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);

    render(
      <EpicSessionContext value={handle}>
        <div data-testid="pane">
          <div data-chat-transcript="" />
          <div data-testid="chat-turn-minimap">
            <div aria-label="Message minimap controls" role="group" />
          </div>
          <CourierViewEyeScope chatId={BOT} loaded hasMessages>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        </div>
      </EpicSessionContext>,
    );

    const pane = screen.getByTestId("pane");
    const wrapper = screen.getByTestId("courier-floating-eye");
    const rail = screen.getByLabelText("Message minimap controls");
    const transcript = pane.querySelector("[data-chat-transcript]");
    if (!(transcript instanceof HTMLElement)) {
      throw new Error("missing transcript");
    }

    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 360, 360),
    );
    vi.spyOn(transcript, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 360, 360),
    );
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(332, 6, 24, 24),
    );
    const railRect = vi
      .spyOn(rail, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(12, 10, 18, 120));

    act(() => {
      DeliverableResizeObserver.deliver();
      vi.advanceTimersByTime(16);
    });
    expect(wrapper.style.right).toBe("4px");

    // Flip minimap to the right edge with no resize event.
    railRect.mockReturnValue(new DOMRect(330, 10, 18, 120));
    act(() => {
      const current = useLayoutStore.getState();
      current.setArrangement({ ...current.arrangement, minimapSide: "right" });
    });
    act(() => {
      vi.advanceTimersByTime(16);
    });

    expect(wrapper.style.right).toBe("36px");
  });

  it("hides with invisible when a sibling restored dock reaches the eye's vertical space", () => {
    vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
    setCourierDetailedView(BOT, false);
    const chats = [
      chatProjection(BOT, {
        hostId: HOST,
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
      }),
    ];
    warmEpic(EPIC_ID, chats);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST);

    function PaneWithSiblingDock() {
      const [dock, setDock] = useState<HTMLDivElement | null>(null);
      return (
        <>
          <div data-testid="pane">
            <div data-chat-transcript="" />
            <CourierViewEyeScope chatId={BOT} loaded hasMessages>
              <CourierFloatingEye hidden={false} dock={dock} />
            </CourierViewEyeScope>
          </div>
          <div ref={setDock} data-testid="restored-dock" />
        </>
      );
    }

    render(
      <EpicSessionContext value={handle}>
        <PaneWithSiblingDock />
      </EpicSessionContext>,
    );

    const pane = screen.getByTestId("pane");
    const wrapper = screen.getByTestId("courier-floating-eye");
    const dock = screen.getByTestId("restored-dock");
    const transcript = pane.querySelector("[data-chat-transcript]");
    if (!(transcript instanceof HTMLElement)) {
      throw new Error("missing transcript");
    }

    const paneRect = vi
      .spyOn(pane, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 660, 180));
    vi.spyOn(transcript, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 660, 180),
    );
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(
      new DOMRect(632, 6, 24, 24),
    );
    const dockRect = vi
      .spyOn(dock, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 20, 660, 160));

    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(wrapper.classList.contains("invisible")).toBe(true);

    paneRect.mockReturnValue(new DOMRect(0, 0, 660, 560));
    dockRect.mockReturnValue(new DOMRect(0, 400, 660, 160));
    act(() => {
      DeliverableResizeObserver.deliver();
    });
    expect(wrapper.classList.contains("invisible")).toBe(false);
  });

  it("is hidden while a subagent's conversation is open", () => {
    setCourierDetailedView(BOT, false);
    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: true,
      loaded: true,
      hidden: true,
    });
    expect(screen.queryByTestId("courier-floating-eye")).toBeNull();
    expect(toggle()).toBeNull();
  });

  it("keeps the focus where it was when the view is switched from somewhere else, as the menu does", () => {
    setCourierDetailedView(BOT, false);
    mountToggle(null);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    elsewhere.focus();

    act(() => {
      setCourierDetailedView(BOT, true);
    });

    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  describe("on an old chat", () => {
    const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };
    const FOLDED: ChatOldHistory = {
      version: 1,
      state: "folded",
      messageId: "message-1",
      at: 1,
    };

    it("explains how to switch and ignores a press until the chat folds", () => {
      setCourierDetailedView(BOT, false);

      mountToggleFor({
        headerChat: null,
        oldHistory: UNFOLDED,
        hasMessages: true,
        loaded: true,
        hidden: false,
      });

      const eye = screen.getByRole("button", {
        name: "Send a message to switch to Focused view",
      });
      expect(eye.getAttribute("aria-disabled")).toBe("true");
      eye.focus();
      expect(document.activeElement).toBe(eye);
      fireEvent.click(eye);
      expect(toggle()?.getAttribute("aria-disabled")).toBe("true");
    });

    it("is drawn pressed when the chat is kept in Detailed view, and disabled once the person leaves it", () => {
      setCourierDetailedView(BOT, true);
      mountToggleFor({
        headerChat: null,
        oldHistory: UNFOLDED,
        hasMessages: true,
        loaded: true,
        hidden: false,
      });
      expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(toggle()?.getAttribute("aria-disabled")).toBe("true");
    });

    it("is drawn once her first message has folded the old conversation", () => {
      setCourierDetailedView(BOT, false);

      mountToggleFor({
        headerChat: null,
        oldHistory: FOLDED,
        hasMessages: true,
        loaded: true,
        hidden: false,
      });

      expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
    });
  });

  it("is drawn pressed in Detailed view before the chat holds a message, and as the eye in a bot nothing has been written in", () => {
    setCourierDetailedView(BOT, true);
    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: false,
      loaded: true,
      hidden: false,
    });
    expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");
    cleanup();

    setCourierDetailedView(BOT, false);
    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: false,
      loaded: true,
      hidden: false,
    });
    expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
  });

  it("is not drawn before the chat's snapshot has loaded, empty or not", () => {
    setCourierDetailedView(BOT, false);

    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: false,
      loaded: false,
      hidden: false,
    });
    expect(toggle()).toBeNull();
    cleanup();

    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: true,
      loaded: false,
      hidden: false,
    });
    expect(toggle()).toBeNull();
    cleanup();

    setCourierDetailedView(BOT, true);
    mountToggleFor({
      headerChat: null,
      oldHistory: undefined,
      hasMessages: true,
      loaded: false,
      hidden: false,
    });
    expect(toggle()).toBeNull();
  });

  describe("as the pick of the view new bots start in", () => {
    function Default(): string {
      return useDefaultDetailedView() ? "detailed" : "focused";
    }
    function ChatView(): string {
      return useCourierDetailedView(BOT) ? "detailed" : "focused";
    }

    function mountWithReaders(hasMessages: boolean): void {
      mountToggleFor({
        headerChat: null,
        oldHistory: undefined,
        hasMessages,
        loaded: true,
        hidden: false,
      });
      render(
        <>
          <span data-testid="default">
            <Default />
          </span>
          <span data-testid="chat-view">
            <ChatView />
          </span>
        </>,
      );
    }

    it("sets the chat and the default from an empty bot", () => {
      setDefaultDetailedView(false);
      setCourierDetailedView(BOT, false);
      mountWithReaders(false);

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
      expect(screen.getByTestId("default").textContent).toBe("detailed");
    });

    it("sets only the chat from a bot with messages", () => {
      setDefaultDetailedView(false);
      setCourierDetailedView(BOT, false);
      mountWithReaders(true);

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
      expect(screen.getByTestId("default").textContent).toBe("focused");
    });
  });
});
