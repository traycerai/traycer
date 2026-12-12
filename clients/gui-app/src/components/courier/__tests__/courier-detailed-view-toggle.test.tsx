import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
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
  setCourierDetailedView,
  setNewBotsDetailedView,
  useCourierDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye (and, in Detailed view, the pill) at the top right of a bot's chat.
 * On a phone the task's panel drawer already carries the switch for the chat
 * the header is for, which the tile says through `MobileHeaderChatContext`;
 * that chat draws no eye. Any other chat, and a tile whose own bar carries the
 * controls (the pane form, a narrow desktop window, desktop) says `null` and
 * still draws it.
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
  useEngagedMobileTileStore.setState({ byTabId: new Map() });
});

/** The toggle for `BOT`, in a tile whose header is for `headerChat`. */
function mountToggle(headerChat: string | null): void {
  mountToggleFor(headerChat, undefined, true, true);
}

/** The toggle for `BOT` whose host states `oldHistory` for it. */
function mountToggleFor(
  headerChat: string | null,
  oldHistory: ChatOldHistory | undefined,
  hasMessages: boolean,
  loaded: boolean,
): void {
  const chats = [BOT, OTHER_BOT].map((id) =>
    chatProjection(id, {
      hostId: HOST,
      chatKind: "bot",
      createdAt: 1,
      oldHistory: id === BOT ? oldHistory : undefined,
    }),
  );
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <EpicSessionContext value={handle}>
      <MobileHeaderChatContext value={headerChat}>
        <CourierDetailedViewToggle
          chatId={BOT}
          loaded={loaded}
          hasMessages={hasMessages}
        />
      </MobileHeaderChatContext>
    </EpicSessionContext>,
  );
}

function toggle(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("the Detailed view eye", () => {
  it("is not drawn for the chat the phone's header is for", () => {
    setCourierDetailedView(BOT, false);

    mountToggle(BOT);

    expect(toggle()).toBeNull();
  });

  it("is not drawn as the pill either while that chat is in Detailed view", () => {
    setCourierDetailedView(BOT, true);

    mountToggle(BOT);

    expect(toggle()).toBeNull();
  });

  it("is drawn when the header is for another chat", () => {
    setCourierDetailedView(BOT, false);

    mountToggle(OTHER_BOT);

    expect(toggle()).not.toBeNull();
  });

  it("is drawn when no header is for the tile: the pane form's own bar has no switch", () => {
    setCourierDetailedView(BOT, false);
    mountToggle(null);
    expect(toggle()).not.toBeNull();
    cleanup();

    setCourierDetailedView(BOT, true);
    mountToggle(null);
    expect(toggle()).not.toBeNull();
  });

  it("is drawn on desktop at the top right, as the eye and as the pill", () => {
    setCourierDetailedView(BOT, false);
    mountToggle(null);
    expect(toggle()?.className).toContain("top-3");
    expect(toggle()?.className).toContain("right-4");
    expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
    cleanup();

    setCourierDetailedView(BOT, true);
    mountToggle(null);
    expect(toggle()?.className).toContain("top-3");
    expect(toggle()?.className).toContain("right-4");
    expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");
  });

  describe("on an old chat", () => {
    const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };
    const FOLDED: ChatOldHistory = {
      version: 1,
      state: "folded",
      messageId: "message-1",
      at: 1,
    };

    it("is not drawn while nothing has been sent since the update", () => {
      setCourierDetailedView(BOT, false);

      mountToggleFor(null, UNFOLDED, true, true);

      expect(toggle()).toBeNull();
    });

    it("is drawn as the pill when the chat is kept in Detailed view, and gone once the person leaves it", () => {
      setCourierDetailedView(BOT, true);
      mountToggleFor(null, UNFOLDED, true, true);
      expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(toggle()).toBeNull();
    });

    it("is drawn once her first message has folded the old conversation", () => {
      setCourierDetailedView(BOT, false);

      mountToggleFor(null, FOLDED, true, true);

      expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
    });
  });

  it("is drawn as the pill in Detailed view before the chat holds a message, and as the eye in a bot nothing has been written in", () => {
    setCourierDetailedView(BOT, true);
    mountToggleFor(null, undefined, false, true);
    expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");
    cleanup();

    setCourierDetailedView(BOT, false);
    mountToggleFor(null, undefined, false, true);
    expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
  });

  it("is not drawn for an empty bot that has not loaded yet", () => {
    setCourierDetailedView(BOT, false);

    mountToggleFor(null, undefined, false, false);

    expect(toggle()).toBeNull();
  });

  describe("as the pick of the view new bots start in", () => {
    function Default(): string {
      return useNewBotsDetailedView() ? "detailed" : "focused";
    }
    function ChatView(): string {
      return useCourierDetailedView(BOT) ? "detailed" : "focused";
    }

    function mountWithReaders(hasMessages: boolean): void {
      mountToggleFor(null, undefined, hasMessages, true);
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
      setNewBotsDetailedView(false);
      setCourierDetailedView(BOT, false);
      mountWithReaders(false);

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
      expect(screen.getByTestId("default").textContent).toBe("detailed");
    });

    it("sets only the chat from a bot with messages", () => {
      setNewBotsDetailedView(false);
      setCourierDetailedView(BOT, false);
      mountWithReaders(true);

      fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

      expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
      expect(screen.getByTestId("default").textContent).toBe("focused");
    });
  });
});
