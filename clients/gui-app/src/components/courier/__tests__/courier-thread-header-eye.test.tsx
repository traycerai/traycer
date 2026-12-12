import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CourierDetailedViewToggle } from "@/components/courier/courier-detailed-view-toggle";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import { useCourierDetailedViewToggleInset } from "@/components/courier/use-courier-chat";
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

/**
 * A thread carries its Detailed view eye in its header row, with no bell and
 * no menu; the floating eye is for a bot's own chat only.
 */

vi.mock("@/components/layout/header/use-mobile-header-active", () => ({
  useMobileHeaderActive: () => true,
}));

const EPIC_ID = "epic-thread-eye";
const HOST = "host-a";
const BOT = "thread-eye-bot";
const THREAD = "thread-eye-thread";

afterEach(() => {
  cleanup();
  coolAllEpics();
  setCourierDetailedView(BOT, false);
  setCourierDetailedView(THREAD, false);
});

function warm(oldHistory: ChatOldHistory | undefined): ReactNode {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, { hostId: HOST, chatKind: "bot", createdAt: 1 }),
    chatProjection(THREAD, {
      hostId: HOST,
      chatKind: "thread",
      threadOf: BOT,
      createdAt: 2,
      oldHistory,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return handle as unknown as ReactNode;
}

function inSession(
  children: ReactNode,
  oldHistory?: ChatOldHistory,
): ReactNode {
  const handle = warm(oldHistory);
  return (
    <EpicSessionContext value={handle as never}>{children}</EpicSessionContext>
  );
}

function header(hasMessages: boolean): ReactNode {
  return (
    <CourierThreadHeader
      taskId={EPIC_ID}
      chatId={THREAD}
      sessionHostId={HOST}
      hasMessages={hasMessages}
    />
  );
}

function eye(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("a thread's header", () => {
  it("has no bell and no menu", () => {
    render(inSession(header(true)));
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
          {header(true)}
          <Probe />
        </>,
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

  it("draws no eye for an empty thread, and the pill once it is in Detailed view", () => {
    render(inSession(header(false)));
    expect(eye()).toBeNull();
    cleanup();
    coolAllEpics();

    setCourierDetailedView(THREAD, true);
    render(inSession(header(false)));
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
          {header(true)}
        </MobileHeaderChatContext>,
      ),
    );
    expect(
      within(screen.getByTestId("courier-thread-header")).queryByTestId(
        "courier-detailed-view-toggle",
      ),
    ).not.toBeNull();
  });

  it("draws no eye for an old thread nothing has been sent in since the update", () => {
    render(inSession(header(true), { version: 1, state: "unfolded" }));
    expect(eye()).toBeNull();
  });
});

describe("the floating eye", () => {
  it("is not drawn over a thread, as the eye or as the pill", () => {
    render(
      inSession(<CourierDetailedViewToggle chatId={THREAD} hasMessages />),
    );
    expect(eye()).toBeNull();
    cleanup();
    coolAllEpics();

    setCourierDetailedView(THREAD, true);
    render(
      inSession(<CourierDetailedViewToggle chatId={THREAD} hasMessages />),
    );
    expect(eye()).toBeNull();
  });

  it("is still drawn at the top right of a bot's chat, as the eye and as the pill", () => {
    render(inSession(<CourierDetailedViewToggle chatId={BOT} hasMessages />));
    expect(eye()?.className).toContain("absolute");
    expect(eye()?.className).toContain("top-3");
    expect(eye()?.className).toContain("right-4");
    cleanup();
    coolAllEpics();

    setCourierDetailedView(BOT, true);
    render(inSession(<CourierDetailedViewToggle chatId={BOT} hasMessages />));
    expect(eye()?.getAttribute("aria-label")).toBe("Leave detailed view");
    expect(eye()?.className).toContain("absolute");
    expect(eye()?.className).toContain("right-4");
  });

  it("insets a bot's chat for the eye and a thread's not", () => {
    const handle = warm(undefined);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <EpicSessionContext value={handle as never}>
        {children}
      </EpicSessionContext>
    );
    const thread = renderHook(
      () => useCourierDetailedViewToggleInset(THREAD, true),
      { wrapper },
    );
    expect(thread.result.current).toBe("");
    const bot = renderHook(() => useCourierDetailedViewToggleInset(BOT, true), {
      wrapper,
    });
    expect(bot.result.current).toBe("pt-12");
  });
});
