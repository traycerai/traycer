import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CourierDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import {
  hasThreadHeader,
  useCourierDetailedViewToggleInset,
  useHasThreadHeader,
  type TileChatOwner,
} from "@/components/courier/use-courier-chat";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * A thread carries its Detailed view eye in its header row, with no bell and
 * no menu, where the tile's owner is the thread record's owner.
 */

vi.mock("@/components/layout/header/use-mobile-header-active", () => ({
  useMobileHeaderActive: () => true,
}));

const EPIC_ID = "epic-thread-eye";
const HOST = "host-a";
const USER = "user-a";
const BOT = "thread-eye-bot";
const THREAD = "thread-eye-thread";

const OWNER: TileChatOwner = { hostId: HOST, userId: USER };

afterEach(() => {
  cleanup();
  coolAllEpics();
  setCourierDetailedView(BOT, false);
  setCourierDetailedView(THREAD, false);
});

function warm(oldHistory: ChatOldHistory | undefined): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, { hostId: HOST, chatKind: "bot", createdAt: 1 }),
    chatProjection(THREAD, {
      hostId: HOST,
      userId: USER,
      chatKind: "thread",
      threadOf: BOT,
      createdAt: 2,
      oldHistory,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return handle;
}

function inSession(
  children: ReactNode,
  oldHistory: ChatOldHistory | undefined,
): ReactNode {
  return (
    <EpicSessionContext value={warm(oldHistory)}>{children}</EpicSessionContext>
  );
}

function header(hasMessages: boolean, owner: TileChatOwner): ReactNode {
  return (
    <CourierThreadHeader
      taskId={EPIC_ID}
      chatId={THREAD}
      sessionHostId={HOST}
      owner={owner}
      hasMessages={hasMessages}
    />
  );
}

function eye(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("a thread's header", () => {
  it("has no bell and no menu", () => {
    render(inSession(header(true, OWNER), undefined));
    expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Follow(ing)? this thread/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.queryByTestId("courier-thread-follow")).toBeNull();
    expect(screen.queryByTestId("courier-thread-more")).toBeNull();
  });

  it("carries the one eye inside the row, which switches Detailed view on and off", () => {
    function Probe() {
      return (
        <span data-testid="probe">
          {String(useCourierDetailedView(THREAD))}
        </span>
      );
    }
    render(
      inSession(
        <>
          {header(true, OWNER)}
          <Probe />
        </>,
        undefined,
      ),
    );
    const row = screen.getByTestId("courier-thread-header");
    expect(screen.getAllByTestId("courier-detailed-view-toggle")).toHaveLength(
      1,
    );
    const button = within(row).getByTestId("courier-detailed-view-toggle");
    expect(button.getAttribute("aria-label")).toBe("Detailed view");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.className).not.toContain("absolute");

    fireEvent.click(button);

    expect(screen.getByTestId("probe").textContent).toBe("true");
    const pill = within(row).getByTestId("courier-detailed-view-toggle");
    expect(pill.getAttribute("aria-label")).toBe("Leave detailed view");
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    expect(pill.textContent).toBe("Detailed view");

    fireEvent.click(pill);

    expect(screen.getByTestId("probe").textContent).toBe("false");
    expect(eye()?.getAttribute("aria-label")).toBe("Detailed view");
  });

  it("keeps the keyboard focus on the eye or the pill that takes its place", () => {
    render(inSession(header(true, OWNER), undefined));
    const button = screen.getByTestId("courier-detailed-view-toggle");
    button.focus();

    fireEvent.click(button);

    const pill = screen.getByTestId("courier-detailed-view-toggle");
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(pill);

    fireEvent.click(pill);

    const back = screen.getByTestId("courier-detailed-view-toggle");
    expect(back.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(back);
  });

  it("does not take the focus when the switch was not made from the button", () => {
    render(inSession(header(true, OWNER), undefined));
    const button = screen.getByTestId("courier-detailed-view-toggle");
    expect(document.activeElement).not.toBe(button);

    fireEvent.click(button);

    expect(document.activeElement).not.toBe(
      screen.getByTestId("courier-detailed-view-toggle"),
    );
  });

  it("draws no eye for an empty thread, and the pill once it is in Detailed view", () => {
    render(inSession(header(false, OWNER), undefined));
    expect(eye()).toBeNull();
    cleanup();
    coolAllEpics();

    setCourierDetailedView(THREAD, true);
    render(inSession(header(false, OWNER), undefined));
    expect(
      within(screen.getByTestId("courier-thread-header"))
        .getByTestId("courier-detailed-view-toggle")
        .getAttribute("aria-label"),
    ).toBe("Leave detailed view");
  });

  it("keeps the eye in the tile the phone's header is for", () => {
    render(
      inSession(
        <MobileHeaderChatContext value={THREAD}>
          {header(true, OWNER)}
        </MobileHeaderChatContext>,
        undefined,
      ),
    );
    expect(
      within(screen.getByTestId("courier-thread-header")).queryByTestId(
        "courier-detailed-view-toggle",
      ),
    ).not.toBeNull();
  });

  it("draws no eye for an old thread nothing has been sent in since the update", () => {
    render(inSession(header(true, OWNER), { version: 1, state: "unfolded" }));
    expect(eye()).toBeNull();
  });

  it("is drawn for the owner of the thread's record, and for a tile that does not know its owner", () => {
    render(inSession(header(true, { hostId: null, userId: null }), undefined));
    expect(screen.queryByTestId("courier-thread-header")).not.toBeNull();
    expect(eye()).not.toBeNull();
  });

  it("is not drawn over another computer's or another person's chat of the same id", () => {
    render(
      inSession(header(true, { hostId: "host-b", userId: USER }), undefined),
    );
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    expect(eye()).toBeNull();
    cleanup();
    coolAllEpics();

    render(
      inSession(header(true, { hostId: HOST, userId: "user-b" }), undefined),
    );
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
    expect(eye()).toBeNull();
  });
});

describe("hasThreadHeader", () => {
  const thread = (overrides: {
    hostId: string | null;
    userId: string | null;
  }) => ({
    chats: {
      allIds: [THREAD],
      byId: {
        [THREAD]: chatProjection(THREAD, {
          chatKind: "thread",
          threadOf: BOT,
          ...overrides,
        }),
      },
    },
  });

  it("holds for the same computer and the same person", () => {
    expect(hasThreadHeader(thread(OWNER), THREAD, OWNER)).toBe(true);
  });

  it("does not hold for another computer's or another person's record of the same id", () => {
    expect(
      hasThreadHeader(thread(OWNER), THREAD, {
        hostId: "host-b",
        userId: USER,
      }),
    ).toBe(false);
    expect(
      hasThreadHeader(thread(OWNER), THREAD, {
        hostId: HOST,
        userId: "user-b",
      }),
    ).toBe(false);
  });

  it("holds where either side does not know the computer or the person", () => {
    expect(
      hasThreadHeader(thread(OWNER), THREAD, { hostId: null, userId: USER }),
    ).toBe(true);
    expect(
      hasThreadHeader(thread(OWNER), THREAD, { hostId: HOST, userId: null }),
    ).toBe(true);
    expect(
      hasThreadHeader(thread({ hostId: null, userId: USER }), THREAD, {
        hostId: "host-b",
        userId: USER,
      }),
    ).toBe(true);
    expect(
      hasThreadHeader(thread({ hostId: HOST, userId: null }), THREAD, {
        hostId: HOST,
        userId: "user-b",
      }),
    ).toBe(true);
  });

  it("does not hold for a chat that is no thread, or one the task does not hold", () => {
    const bot = {
      chats: {
        allIds: [BOT],
        byId: {
          [BOT]: chatProjection(BOT, { chatKind: "bot", hostId: HOST }),
        },
      },
    };
    expect(hasThreadHeader(bot, BOT, OWNER)).toBe(false);
    expect(hasThreadHeader(bot, THREAD, OWNER)).toBe(false);
  });

  it("is read from the open task's store", () => {
    const handle = warm(undefined);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EpicSessionContext value={handle}>{children}</EpicSessionContext>
    );
    expect(
      renderHook(() => useHasThreadHeader(THREAD, OWNER), { wrapper }).result
        .current,
    ).toBe(true);
    expect(
      renderHook(
        () => useHasThreadHeader(THREAD, { hostId: "host-b", userId: USER }),
        { wrapper },
      ).result.current,
    ).toBe(false);
  });
});

describe("the floating eye", () => {
  it("is still drawn at the top right of a bot's chat, as the eye and as the pill", () => {
    render(
      inSession(
        <CourierDetailedViewToggle chatId={BOT} loaded hasMessages />,
        undefined,
      ),
    );
    expect(eye()?.className).toContain("absolute");
    expect(eye()?.className).toContain("top-3");
    expect(eye()?.className).toContain("right-4");
    cleanup();
    coolAllEpics();

    setCourierDetailedView(BOT, true);
    render(
      inSession(
        <CourierDetailedViewToggle chatId={BOT} loaded hasMessages />,
        undefined,
      ),
    );
    expect(eye()?.getAttribute("aria-label")).toBe("Leave detailed view");
    expect(eye()?.className).toContain("absolute");
    expect(eye()?.className).toContain("right-4");
  });

  it("keeps room at the top for a bot's chat", () => {
    const handle = warm(undefined);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EpicSessionContext value={handle}>{children}</EpicSessionContext>
    );
    expect(
      renderHook(() => useCourierDetailedViewToggleInset(BOT, true, true), {
        wrapper,
      }).result.current,
    ).toBe("pt-12");
  });
});
