import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierThreadContext } from "@/components/courier/courier-thread-context";
import {
  ChatMessage,
  type ChatMessageUserActions,
} from "@/components/chat/chat-message";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  acceptedLocalSend,
  unacceptedLocalSend,
} from "@/stores/chats/__tests__/unaccepted-local-send";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { resetStatusAnimationClockForTests } from "@/lib/animation/status-animation-clock";
import { LayoutOverrideContext } from "@/lib/layout-overrides";
import {
  deliveryUserActions,
  MARKS,
  NO_BACKGROUND_TOOL_BLOCK_IDS,
  plainUserMessage,
  render,
  SENT_AT,
  sendingBar,
  stubResizeObserver,
  visibleStatusTexts,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import {
  Conversation,
  Stamped,
} from "@/components/chat/__tests__/chat-message-user-body-fixture-components";
import {
  courierBubbleTimeLabel,
  courierClockLabel,
  courierDayLabel,
  courierWidestClockLabel,
} from "@/components/courier/courier-time-label";
import type { CourierThreadMarks } from "@/components/courier/courier-thread-marks";
import { type ReactNode } from "react";

const openEpicHandleMocks = vi.hoisted(() => ({
  handle: null as {
    store: {
      getState: () => {
        chats: { byId: Record<string, never>; allIds: string[] };
      };
      subscribe: (listener: () => void) => () => void;
    };
  } | null,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => openEpicHandleMocks.handle,
  useOpenEpicHandle: () => {
    const handle = openEpicHandleMocks.handle;
    if (handle === null) {
      throw new Error("useOpenEpicHandle requires a handle in this test");
    }
    return handle;
  },
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
  useMaybeTabHostClient: () => null,
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));

vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({ hostIds: [], resolved: false }),
}));

vi.mock("@/hooks/host/use-host-query", async () => {
  const { stubHostQueryResult } =
    await import("@/lib/host/test-support/stub-host-query-result");
  return { useHostQuery: () => stubHostQueryResult(undefined) };
});

vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicLiveAgents: () => [],
  useEpicAgentReference: () => null,
  useMaybeOpenEpicId: () => "epic-1",
}));

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

beforeEach(() => {
  stubResizeObserver();
  resetStatusAnimationClockForTests();
  openEpicHandleMocks.handle = {
    store: {
      getState: () => ({
        chats: { byId: {}, allIds: [] },
      }),
      subscribe: () => () => undefined,
    },
  };
});

afterEach(() => {
  cleanup();
  resetStatusAnimationClockForTests();
  vi.unstubAllGlobals();
  openEpicHandleMocks.handle = null;
  useThemeLibraryStore.setState({ panelAnimations: true });
});

describe("its time in the bubble", () => {
  it("keeps the same stamp in the corner as a send goes from unsent to taken, showing the waiting bar in place of the time while the host holds it", () => {
    const sending = {
      ...plainUserMessage("Investigate this failure."),
      statusLabel: "Sending",
    };
    const { rerender } = render(
      <Stamped bubbles hidden={false} message={sending} />,
    );
    const expectedLabel = courierBubbleTimeLabel(SENT_AT, Date.now());
    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.querySelector("time")?.textContent).toBe(expectedLabel);
    expect(stamp.textContent).toBe(expectedLabel);

    rerender(
      <Stamped
        bubbles
        hidden={false}
        message={{ ...sending, statusLabel: "Sent" }}
      />,
    );
    expect(screen.getByTestId("courier-bubble-stamp")).toBe(stamp);
    expect(stamp.querySelector("time")).toBeNull();
    const waiting = screen.getByTestId("courier-waiting");
    expect(
      waiting.querySelector("[data-testid=courier-waiting-bar]"),
    ).not.toBeNull();
    expect(waiting.getAttribute("aria-hidden")).toBe("true");
    expect(stamp.textContent).toBe("");

    rerender(
      <Stamped
        bubbles
        hidden={false}
        message={plainUserMessage("Investigate this failure.")}
      />,
    );
    expect(screen.getByTestId("courier-bubble-stamp")).toBe(stamp);
    expect(screen.queryByTestId("courier-waiting")).toBeNull();
    expect(stamp.querySelector("time")?.textContent).toBe(expectedLabel);
    expect(stamp.textContent).toBe(expectedLabel);
  });

  it("keeps the room for its corner the same for a status and for any clock", () => {
    const roomOf = (message: ChatMessageModel, marks: CourierThreadMarks) => {
      const { container } = render(
        <CourierThreadContext value={marks}>
          <Conversation bubbles>
            <UserMessageBody actions={null} message={message} />
          </Conversation>
        </CourierThreadContext>,
      );
      const frame = container.querySelector<HTMLElement>(
        "[data-courier-stamp-frame]",
      );
      cleanup();
      return frame?.style.getPropertyValue("--courier-stamp");
    };
    const marksAt = (at: number): CourierThreadMarks => ({
      ...MARKS,
      personBubbleTime: new Map([
        ["message-1", { at, label: courierClockLabel(at) }],
      ]),
    });
    const text = plainUserMessage("Investigate this failure.");

    const sending = roomOf({ ...text, statusLabel: "Sending" }, MARKS);
    const waiting = roomOf({ ...text, statusLabel: "Sent" }, MARKS);
    const beforeNoon = roomOf(
      text,
      marksAt(new Date(2026, 5, 10, 11, 59).getTime()),
    );
    const atNoon = roomOf(
      text,
      marksAt(new Date(2026, 5, 10, 12, 0).getTime()),
    );

    const now = Date.now();
    const sendingNow = roomOf(
      { ...text, statusLabel: "Sending" },
      marksAt(now),
    );
    const waitingFromYesterday = roomOf(
      { ...text, statusLabel: "Sent" },
      marksAt(now - 24 * 60 * 60_000),
    );
    const justNow = roomOf(text, marksAt(now));
    const oneMinuteAgo = roomOf(text, marksAt(now - 60_000));
    const tenMinutesAgo = roomOf(text, marksAt(now - 10 * 60_000));

    const expectedRoom = `${courierDayLabel(SENT_AT, Date.now())} at ${courierWidestClockLabel()}`;
    expect(sending).toBe(JSON.stringify(expectedRoom));
    expect(beforeNoon).toBe(sending);
    expect(atNoon).toBe(sending);
    expect(justNow).toBe(JSON.stringify("59 minutes ago"));
    expect(sendingNow).toBe(justNow);
    expect(waiting).toBe(justNow);
    expect(waitingFromYesterday).toBe(justNow);
    expect(oneMinuteAgo).toBe(justNow);
    expect(tenMinutesAgo).toBe(justNow);
  });

  it("is hidden by the Layout timestamps setting for sending and stored rows, with Waiting in its own room only while held", () => {
    const text = plainUserMessage("Investigate this failure.");
    const view = render(
      <Stamped bubbles hidden message={{ ...text, statusLabel: "Sending" }} />,
    );

    for (const message of [{ ...text, statusLabel: "Sending" }, text]) {
      view.rerender(<Stamped bubbles hidden message={message} />);
      expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
      expect(document.querySelector("time")).toBeNull();
      expect(
        view.container.querySelector("[data-courier-stamp-frame]"),
      ).toBeNull();
      expect(view.container.innerHTML).not.toContain("--courier-stamp");
    }

    view.rerender(
      <Stamped bubbles hidden message={{ ...text, statusLabel: "Sent" }} />,
    );
    expect(document.querySelector("time")).toBeNull();
    const waiting = screen.getByTestId("courier-waiting");
    expect(
      waiting.querySelector("[data-testid=courier-waiting-bar]"),
    ).not.toBeNull();
    expect(waiting.getAttribute("aria-hidden")).toBe("true");
    expect(
      view.container
        .querySelector<HTMLElement>("[data-courier-stamp-frame]")
        ?.style.getPropertyValue("--courier-stamp"),
    ).toBe(JSON.stringify("Waiting"));
  });

  it("keeps a 9.2em room for a short time label while sent, waiting and taken", () => {
    const now = Date.now();
    const marksAt = (at: number): CourierThreadMarks => ({
      ...MARKS,
      personBubbleTime: new Map([
        ["message-1", { at, label: courierClockLabel(at) }],
      ]),
    });
    const roomOf = (message: ChatMessageModel, marks: CourierThreadMarks) => {
      const { container } = render(
        <CourierThreadContext value={marks}>
          <Conversation bubbles>
            <UserMessageBody actions={null} message={message} />
          </Conversation>
        </CourierThreadContext>,
      );
      const frame = container.querySelector<HTMLElement>(
        "[data-courier-stamp-frame]",
      );
      const room = {
        label: frame?.style.getPropertyValue("--courier-stamp"),
        width: frame?.style.getPropertyValue("--courier-stamp-width"),
      };
      cleanup();
      return room;
    };
    const text = plainUserMessage("Investigate this failure.");
    const sending = roomOf({ ...text, statusLabel: "Sending" }, marksAt(now));
    const waiting = roomOf(
      { ...text, statusLabel: "Sent" },
      marksAt(now - 24 * 60 * 60_000),
    );
    const taken = roomOf(text, marksAt(now));

    expect(taken.label).toBe(JSON.stringify("59 minutes ago"));
    expect(sending).toEqual(taken);
    expect(waiting).toEqual(taken);
    expect(waiting.label).not.toContain("waiting for");
    expect(taken.width).toBe("9.2em");

    const dayAndClock = roomOf(text, marksAt(now - 21 * 24 * 60 * 60_000));
    expect(dayAndClock.label).toMatch(/\d+ at \d/u);
    expect(dayAndClock.width).toBe("auto");
  });

  it("draws a waiting message's bar in full strength, and a send not yet acknowledged faded with its time", () => {
    const text = plainUserMessage("Investigate this failure.");
    const view = render(
      <Stamped
        bubbles
        hidden={false}
        message={{ ...text, statusLabel: "Sent" }}
      />,
    );
    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(screen.getByTestId("courier-waiting-bar")).not.toBeNull();
    expect(stamp.textContent).toBe("");
    expect(
      view.container.querySelector("[data-courier-stamp-body].opacity-55"),
    ).toBeNull();

    view.rerender(
      <Stamped
        bubbles
        hidden={false}
        message={{ ...text, statusLabel: "Sending" }}
      />,
    );
    expect(screen.getByTestId("courier-bubble-stamp")).toBe(stamp);
    expect(screen.queryByTestId("courier-waiting")).toBeNull();
    expect(stamp.textContent).toBe(courierBubbleTimeLabel(SENT_AT, Date.now()));
    expect(
      view.container.querySelector("[data-courier-stamp-body].opacity-55"),
    ).not.toBeNull();
  });
});

describe("a message on its way: its time, a thin bar, and the waiting bar while the host holds it", () => {
  const TEXT = "Investigate this failure.";
  const input = { messageId: "message-1", text: TEXT, timestamp: SENT_AT };
  const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
  const nativeMatchMedia = window.matchMedia;

  /** The three ways a send is on its way, and the one that is not. */
  const STATES: readonly {
    readonly name: string;
    readonly message: ChatMessageModel;
    readonly actions: ChatMessageUserActions | null;
    readonly announced: string;
    readonly onItsWay: boolean;
  }[] = [
    {
      name: "sending",
      message: unacceptedLocalSend(input),
      actions: null,
      announced: "Sending",
      onItsWay: true,
    },
    {
      name: "setting up",
      message: plainUserMessage(TEXT),
      actions: deliveryUserActions("preparing"),
      announced: "Setting up",
      onItsWay: true,
    },
    {
      name: "waiting",
      message: acceptedLocalSend(input),
      actions: null,
      announced: "Sent · waiting for Deploy bot",
      onItsWay: true,
    },
    {
      name: "taken",
      message: plainUserMessage(TEXT),
      actions: null,
      announced: "",
      onItsWay: false,
    },
  ];

  function row(
    message: ChatMessageModel,
    actions: ChatMessageUserActions | null,
    options: { readonly bubbles?: boolean; readonly hidden?: boolean },
  ): ReactNode {
    return (
      <LayoutOverrideContext
        value={
          options.hidden === true
            ? { values: { timestamps: { shown: "hidden" } } }
            : {}
        }
      >
        <CourierThreadContext value={MARKS}>
          <Conversation bubbles={options.bubbles ?? true}>
            <ChatMessage
              message={message}
              actions={actions}
              backgroundToolBlockIds={NO_BACKGROUND_TOOL_BLOCK_IDS}
              nextStepActions={null}
            />
          </Conversation>
        </CourierThreadContext>
      </LayoutOverrideContext>
    );
  }

  function stubReducedMotion(reduced: boolean): void {
    // The shared clock keeps the media query it first read until reset.
    resetStatusAnimationClockForTests();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === REDUCED_MOTION_QUERY && reduced,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
  }

  beforeEach(() => {
    resetStatusAnimationClockForTests();
    useThemeLibraryStore.setState({ panelAnimations: true });
  });

  afterEach(() => {
    resetStatusAnimationClockForTests();
    vi.stubGlobal("matchMedia", nativeMatchMedia);
    useThemeLibraryStore.setState({ panelAnimations: true });
  });

  it.each(STATES)(
    "$name: the corner shows the waiting bar while the host holds it, and the time otherwise",
    ({ name, message, actions }) => {
      render(row(message, actions, {}));

      const stamp = screen.getByTestId("courier-bubble-stamp");
      expect(visibleStatusTexts()).toEqual([]);
      const bubble = screen.getByText(TEXT).closest(".rounded-4xl");
      if (name === "waiting") {
        expect(stamp.querySelector("time")).toBeNull();
        const waiting = screen.getByTestId("courier-waiting");
        expect(
          waiting.querySelector("[data-testid=courier-waiting-bar]"),
        ).not.toBeNull();
        expect(waiting.getAttribute("aria-hidden")).toBe("true");
        expect(screen.queryByRole("button", { name: /^Waiting/ })).toBeNull();
        expect(stamp.textContent).toBe("");
        expect(bubble?.textContent).toBe(TEXT);
      } else {
        const expectedLabel = courierBubbleTimeLabel(SENT_AT, Date.now());
        expect(screen.queryByTestId("courier-waiting")).toBeNull();
        expect(stamp.textContent).toBe(expectedLabel);
        expect(stamp.querySelector("time")?.getAttribute("datetime")).toBe(
          new Date(SENT_AT).toISOString(),
        );
        expect(bubble?.textContent).toBe(`${TEXT}${expectedLabel}`);
      }
    },
  );

  it.each(STATES)(
    "$name: the bar is drawn only while the message is on its way, and says nothing to a screen reader",
    ({ message, actions, onItsWay }) => {
      render(row(message, actions, {}));

      const bar = sendingBar();
      if (!onItsWay) {
        expect(bar).toBeNull();
        return;
      }
      expect(bar).not.toBeNull();
      expect(bar?.getAttribute("aria-hidden")).toBe("true");
      expect(bar?.textContent).toBe("");
      // Over the bubble, not in the flow, so it takes no room.
      expect(bar?.className).toContain("absolute");
      expect(bar?.parentElement).toBe(
        screen.getByText(TEXT).closest(".rounded-4xl"),
      );
    },
  );

  it("moves from one state to the next in one mounted row: the corner and the bar keep their elements, the waiting bar replaces the time while held, and the bar goes once taken", () => {
    const view = render(row(STATES[0].message, null, {}));
    const stamp = screen.getByTestId("courier-bubble-stamp");
    const bar = sendingBar();
    const expectedLabel = courierBubbleTimeLabel(SENT_AT, Date.now());
    expect(bar).not.toBeNull();
    expect(screen.queryByTestId("courier-waiting")).toBeNull();
    expect(stamp.textContent).toBe(expectedLabel);

    view.rerender(row(STATES[2].message, null, {}));
    expect(screen.getByTestId("courier-bubble-stamp")).toBe(stamp);
    expect(sendingBar()).toBe(bar);
    expect(stamp.querySelector("time")).toBeNull();
    expect(screen.getByTestId("courier-waiting-bar")).not.toBeNull();
    expect(stamp.textContent).toBe("");

    view.rerender(row(STATES[3].message, null, {}));
    expect(screen.getByTestId("courier-bubble-stamp")).toBe(stamp);
    expect(screen.queryByTestId("courier-waiting")).toBeNull();
    expect(stamp.textContent).toBe(expectedLabel);
    expect(sendingBar()).toBeNull();
  });

  it("keeps the live region's words changing with the state, as the one place the status is read", () => {
    const view = render(row(STATES[0].message, null, {}));
    const rowRegion = (): Element | null =>
      view.container.querySelector('.group\\/message > [role="status"]');
    const region = rowRegion();
    expect(region?.classList.contains("sr-only")).toBe(true);

    for (const state of [STATES[0], STATES[1], STATES[2], STATES[3]]) {
      view.rerender(row(state.message, state.actions, {}));
      expect(rowRegion()).toBe(region);
      expect(region?.textContent).toBe(state.announced);
      expect(visibleStatusTexts()).toEqual([]);
    }
  });

  it("draws the bar as a sweep by default, still for reduced motion, and still with the app's panel animations off", () => {
    stubReducedMotion(false);
    const view = render(row(STATES[2].message, null, {}));
    const sweeping = sendingBar();
    expect(sweeping?.getAttribute("data-motion")).toBe("sweep");
    expect(sweeping?.style.maskImage).not.toBe("");
    view.unmount();

    stubReducedMotion(true);
    const reduced = render(row(STATES[2].message, null, {}));
    const reducedBar = sendingBar();
    expect(reducedBar?.getAttribute("data-motion")).toBe("still");
    expect(reducedBar?.style.maskImage).toBe("");
    reduced.unmount();

    stubReducedMotion(false);
    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: false });
    });
    render(row(STATES[2].message, null, {}));
    const offBar = sendingBar();
    expect(offBar?.getAttribute("data-motion")).toBe("still");
    expect(offBar?.style.maskImage).toBe("");
  });

  it.each(STATES)(
    "$name: with times hidden only a waiting row draws the corner in its own room, and the bar is still drawn while on its way",
    ({ name, message, actions, onItsWay }) => {
      const view = render(row(message, actions, { hidden: true }));

      expect(view.container.querySelector("time")).toBeNull();
      expect(visibleStatusTexts()).toEqual([]);
      expect(sendingBar() !== null).toBe(onItsWay);
      if (name === "waiting") {
        const waiting = screen.getByTestId("courier-waiting");
        expect(
          waiting.querySelector("[data-testid=courier-waiting-bar]"),
        ).not.toBeNull();
        expect(waiting.getAttribute("aria-hidden")).toBe("true");
        const frame = view.container.querySelector<HTMLElement>(
          "[data-courier-stamp-frame]",
        );
        expect(frame?.style.getPropertyValue("--courier-stamp")).toBe(
          JSON.stringify("Waiting"),
        );
        return;
      }
      expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
      expect(
        view.container.querySelector("[data-courier-stamp-frame]"),
      ).toBeNull();
      expect(view.container.innerHTML).not.toContain("--courier-stamp");
    },
  );

  it.each(STATES.slice(0, 3))(
    "$name: the Detailed view keeps its sender line status, with no bar and no corner time",
    ({ message, actions, announced }) => {
      render(row(message, actions, { bubbles: false }));

      expect(sendingBar()).toBeNull();
      expect(screen.queryByTestId("courier-bubble-stamp")).toBeNull();
      // A waiting row still reads "Sending" there, with no bot named.
      const line = announced === "Setting up" ? "Setting up" : "Sending";
      screen.getByText(`You - ${line}`);
    },
  );

  it("draws the person's time in the foreground colour, as the bot's draws its own muted", () => {
    render(row(STATES[3].message, null, {}));

    const stamp = screen.getByTestId("courier-bubble-stamp");
    expect(stamp.className).toContain("text-ui-xs");
    expect(stamp.className).toContain("tabular-nums");
    expect(stamp.className).toContain("text-foreground");
    expect(stamp.className).not.toContain("text-muted-foreground");
  });
});
