import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * The eye (and, in Detailed view, the pill) at the top right of a bot's chat.
 * On a phone the header's More already carries the switch for the chat the
 * header is for, so that chat draws no eye; any other chat, and any window
 * whose header is not the phone's, still does.
 */

const headerActive = vi.hoisted(() => ({ value: false }));
vi.mock("@/components/layout/header/use-mobile-header-active", () => ({
  useMobileHeaderActive: () => headerActive.value,
}));

const EPIC_ID = "epic-detailed-eye";
const HOST = "host-a";
const BOT = "eye-bot";
const OTHER_BOT = "eye-other-bot";
const TAB_ID = "eye-tab";

beforeEach(() => {
  headerActive.value = false;
  useEngagedMobileTileStore.setState({ byTabId: new Map() });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useEngagedMobileTileStore.setState({ byTabId: new Map() });
});

function engage(chatId: string): void {
  const tile = taskChatTileRef({
    taskId: EPIC_ID,
    chatId,
    name: "Bot",
    ownerHostId: HOST,
    ownerUserId: null,
    sessionHostId: HOST,
  });
  useEngagedMobileTileStore.setState({ byTabId: new Map([[TAB_ID, tile]]) });
}

/** The toggle for `BOT`, in a task whose bots are `BOT` and `OTHER_BOT`. */
function mountToggle(): void {
  const chats = [BOT, OTHER_BOT].map((id) =>
    chatProjection(id, { hostId: HOST, chatKind: "bot", createdAt: 1 }),
  );
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <EpicSessionContext value={handle}>
      <CourierDetailedViewToggle chatId={BOT} hasMessages />
    </EpicSessionContext>,
  );
}

function toggle(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("the Detailed view eye", () => {
  it("is not drawn on a phone for the chat its header is for", () => {
    setCourierDetailedView(BOT, false);
    headerActive.value = true;
    engage(BOT);

    mountToggle();

    expect(toggle()).toBeNull();
  });

  it("is not drawn as the pill either while that chat is in Detailed view", () => {
    setCourierDetailedView(BOT, true);
    headerActive.value = true;
    engage(BOT);

    mountToggle();

    expect(toggle()).toBeNull();
  });

  it("is drawn on a phone when the engaged tile is another chat", () => {
    setCourierDetailedView(BOT, false);
    headerActive.value = true;
    engage(OTHER_BOT);

    mountToggle();

    expect(toggle()).not.toBeNull();
  });

  it("is drawn on a phone when no tile is engaged", () => {
    setCourierDetailedView(BOT, false);
    headerActive.value = true;

    mountToggle();

    expect(toggle()).not.toBeNull();
  });

  it("is drawn when the header is not the phone's, even for the engaged chat (a narrow desktop window with its menu bar)", () => {
    setCourierDetailedView(BOT, false);
    headerActive.value = false;
    engage(BOT);

    mountToggle();

    expect(toggle()).not.toBeNull();
  });

  it("is drawn on desktop at the top right, as the eye and as the pill", () => {
    setCourierDetailedView(BOT, false);
    mountToggle();
    expect(toggle()?.className).toContain("top-3");
    expect(toggle()?.className).toContain("right-4");
    expect(toggle()?.getAttribute("aria-label")).toBe("Detailed view");
    cleanup();

    setCourierDetailedView(BOT, true);
    mountToggle();
    expect(toggle()?.className).toContain("top-3");
    expect(toggle()?.className).toContain("right-4");
    expect(toggle()?.getAttribute("aria-label")).toBe("Leave detailed view");
  });
});
