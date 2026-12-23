import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  newThreadStartQueryClient,
  threadStartHost,
} from "@/components/courier/__tests__/thread-start-host-fixture";
import { ThreadStartProviders } from "@/components/courier/__tests__/thread-start-providers";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import {
  hasThreadHeader,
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
  setDefaultDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * A thread's header row holds the bot's name and the thread's title, with no
 * bell, no menu and no eye, where the tile's owner is the thread record's
 * owner. The thread's view eye floats over its conversation.
 */

vi.mock("@/components/layout/header/use-mobile-header-active", () => ({
  useMobileHeaderActive: () => true,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => null,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => {
  const { threadStartReadinessModule } =
    await import("@/components/courier/__tests__/thread-start-host-fixture");
  return { ...(await importOriginal<object>()), ...threadStartReadinessModule };
});
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => {
  const { threadStartHostClient } =
    await import("@/components/courier/__tests__/thread-start-host-fixture");
  return {
    ...(await importOriginal<object>()),
    resolveNamedHostClient: () => threadStartHostClient,
  };
});
const EPIC_ID = "epic-thread-eye";
const HOST = "host-a";
const USER = "user-a";
const BOT = "thread-eye-bot";
const THREAD = "thread-eye-thread";
const DEFAULT_THREAD = "thread-eye-never-switched";

const OWNER: TileChatOwner = { hostId: HOST, userId: USER };
const TILE: ThreadStartTile = {
  live: true,
  owner: OWNER,
  sessionHostId: HOST,
};

function inTile(children: ReactNode): ReactNode {
  return (
    <ThreadStartProviders
      queryClient={newThreadStartQueryClient()}
      taskId={EPIC_ID}
      chatId={THREAD}
      tile={TILE}
      visible
    >
      {children}
    </ThreadStartProviders>
  );
}

beforeEach(() => {
  threadStartHost.reset();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setCourierDetailedView(BOT, false);
  setCourierDetailedView(THREAD, false);
  setDefaultDetailedView(false);
});

function warmWithThread(
  threadId: string,
  oldHistory: ChatOldHistory | undefined,
  anchorMessageId: string | undefined,
): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      hostId: HOST,
      chatKind: "bot",
      oldHistory: { version: 1, state: "new" },
    }),
    chatProjection(threadId, {
      hostId: HOST,
      userId: USER,
      chatKind: "thread",
      threadOf: BOT,
      createdAt: 2,
      oldHistory: oldHistory ?? { version: 1, state: "new" },
      anchorMessageId,
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return handle;
}

function warm(
  oldHistory: ChatOldHistory | undefined,
  anchorMessageId: string | undefined,
): OpenEpicStoreHandle {
  return warmWithThread(THREAD, oldHistory, anchorMessageId);
}

function inSession(
  children: ReactNode,
  oldHistory: ChatOldHistory | undefined,
): ReactNode {
  return (
    <EpicSessionContext value={warm(oldHistory, undefined)}>
      {inTile(children)}
    </EpicSessionContext>
  );
}

function header(owner: TileChatOwner): ReactNode {
  return (
    <CourierThreadHeader
      taskId={EPIC_ID}
      chatId={THREAD}
      sessionHostId={HOST}
      owner={owner}
      instanceId="thread-tile"
      live
      sessionOwnerUserId={owner.userId}
      readSessionOwnerUserId={() => owner.userId}
    />
  );
}

function eye(): HTMLElement | null {
  return screen.queryByTestId("courier-detailed-view-toggle");
}

describe("a thread's header", () => {
  it("has no bell and no menu", () => {
    render(inSession(header(OWNER), undefined));
    expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Follow(ing)? this thread/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.queryByTestId("courier-thread-follow")).toBeNull();
    expect(screen.queryByTestId("courier-thread-more")).toBeNull();
  });

  it.each([false, true])(
    "holds no eye, in Detailed view %s, on a phone or not",
    (detailed) => {
      setCourierDetailedView(THREAD, detailed);
      render(
        inSession(
          <MobileHeaderChatContext value={THREAD}>
            {header(OWNER)}
          </MobileHeaderChatContext>,
          undefined,
        ),
      );
      expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
      expect(eye()).toBeNull();
    },
  );

  it("is drawn for the owner of the thread's record, and for a tile that does not know its owner", () => {
    render(inSession(header({ hostId: null, userId: null }), undefined));
    expect(screen.queryByTestId("courier-thread-header")).not.toBeNull();
  });

  it("is not drawn over another computer's or another person's chat of the same id", () => {
    render(inSession(header({ hostId: "host-b", userId: USER }), undefined));
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    cleanup();
    coolAllEpics();

    render(inSession(header({ hostId: HOST, userId: "user-b" }), undefined));
    expect(screen.queryByTestId("courier-thread-header")).toBeNull();
  });
});

describe("a thread's header, for a thread started from a message", () => {
  const NOTE = "Started from a deleted message";

  function renderAnswered(start: "present" | "removed" | "unknown"): void {
    threadStartHost.answerWith({ chatId: THREAD, ownerUserId: USER }, start);
    render(
      <EpicSessionContext value={warm(undefined, "m-1")}>
        {inTile(header(OWNER))}
      </EpicSessionContext>,
    );
  }

  it("says it started from a deleted message when the computer says removed", async () => {
    renderAnswered("removed");
    expect(
      await within(screen.getByTestId("courier-thread-header")).findByText(
        NOTE,
      ),
    ).toBeTruthy();
  });

  it.each(["present", "unknown"] as const)(
    "says nothing of the message when the computer answers %s",
    async (start) => {
      renderAnswered(start);
      await vi.waitFor(() => {
        expect(threadStartHost.requests).toHaveLength(1);
      });
      await act(async () => {
        await Promise.all(threadStartHost.replies);
      });
      expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
      expect(screen.queryByText(NOTE)).toBeNull();
    },
  );

  it("says nothing of the message for a published copy, and asks nothing", () => {
    threadStartHost.answerWith(
      { chatId: THREAD, ownerUserId: USER },
      "removed",
    );
    render(
      <EpicSessionContext value={warm(undefined, "m-1")}>
        <ThreadStartProviders
          queryClient={newThreadStartQueryClient()}
          taskId={EPIC_ID}
          chatId={THREAD}
          tile={{ ...TILE, live: false }}
          visible
        >
          {header(OWNER)}
        </ThreadStartProviders>
      </EpicSessionContext>,
    );
    expect(screen.getByTestId("courier-thread-header")).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(threadStartHost.requests).toEqual([]);
  });
});

describe("a thread's view eye", () => {
  function inPane(hasMessages: boolean): ReactNode {
    return inPaneFor(THREAD, hasMessages);
  }

  function inPaneFor(threadId: string, hasMessages: boolean): ReactNode {
    return (
      <>
        {header(OWNER)}
        <CourierViewEyeScope chatId={threadId} loaded hasMessages={hasMessages}>
          <CourierFloatingEye hidden={false} dock={null} />
        </CourierViewEyeScope>
      </>
    );
  }

  it("floats over the conversation and nowhere else, in both views", () => {
    for (const detailed of [false, true]) {
      setCourierDetailedView(THREAD, detailed);
      render(inSession(inPane(true), undefined));
      expect(
        screen.getAllByTestId("courier-detailed-view-toggle"),
      ).toHaveLength(1);
      expect(
        within(screen.getByTestId("courier-floating-eye"))
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-pressed"),
      ).toBe(String(detailed));
      expect(
        within(screen.getByTestId("courier-thread-header")).queryByTestId(
          "courier-detailed-view-toggle",
        ),
      ).toBeNull();
      cleanup();
      coolAllEpics();
    }
  });

  it("is not drawn for an empty thread, and is once it is in Detailed view", () => {
    render(inSession(inPane(false), undefined));
    expect(eye()).toBeNull();
    cleanup();
    coolAllEpics();

    setCourierDetailedView(THREAD, true);
    render(inSession(inPane(false), undefined));
    expect(eye()?.getAttribute("aria-label")).toBe("Leave detailed view");
  });

  it("lets an empty thread leave the Detailed default without changing it", () => {
    setDefaultDetailedView(true);
    const defaultView = renderHook(() => useDefaultDetailedView());
    const handle = warmWithThread(DEFAULT_THREAD, undefined, undefined);
    render(
      <EpicSessionContext value={handle}>
        {inTile(inPaneFor(DEFAULT_THREAD, false))}
      </EpicSessionContext>,
    );

    expect(eye()?.getAttribute("aria-label")).toBe("Leave detailed view");
    fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));

    expect(defaultView.result.current).toBe(true);
    expect(eye()).toBeNull();
  });

  it("is not drawn for an old thread nothing has been sent in since the update", () => {
    render(inSession(inPane(true), { version: 1, state: "unfolded" }));
    expect(eye()).toBeNull();
  });

  it("draws no eye for a thread started from a message until its first message", () => {
    const handle = warm(undefined, "m-1");
    const { rerender } = render(
      <EpicSessionContext value={handle}>
        {inTile(inPane(false))}
      </EpicSessionContext>,
    );
    expect(eye()).toBeNull();

    rerender(
      <EpicSessionContext value={handle}>
        {inTile(inPane(true))}
      </EpicSessionContext>,
    );
    expect(eye()?.getAttribute("aria-label")).toBe("Detailed view");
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
});
