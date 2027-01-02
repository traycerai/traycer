import { CourierActionRoom } from "@/components/courier/courier-action-room";
import { TranscriptEndInsetContext } from "@/components/chat/transcript-end-inset-context";
import {
  useLayoutStore,
  DEFAULT_LAYOUT_SNAPSHOT,
} from "@/stores/layout/layout-store";
import { useRef, type ReactNode } from "react";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  CourierBubbleActions,
  CourierBubbleLine,
  CourierBubbleMore,
  type CourierBubbleMoreEntry,
} from "@/components/courier/courier-bubble-actions";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierTouchLayer } from "@/components/courier/courier-touch-actions";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";

/** The conversation's view needs no holding here: nothing follows its end. */
function noHold(): () => void {
  return () => undefined;
}

/**
 * A bubble's More with one entry is a Copy button, not a menu of one; with
 * two or more it is the three-dots menu; with none it is nothing.
 */

const EPIC_ID = "epic-bubble-more";
const HOST = "host-bubble-more";
const BOT = "bot-1";

const mobile = vi.hoisted(() => ({ phone: false }));
// A bubble's actions are drawn when the page is idle, which it is here at once.
vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    run();
    return () => undefined;
  },
}));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobile.phone,
}));

const SCOPE: CourierChatScope = {
  taskId: "task-1",
  chatId: BOT,
  hostId: HOST,
  botChatId: BOT,
  botName: "Deploy bot",
  botTitle: "Deploy bot",
  canCreateThread: false,
};

function copyEntry(copied: boolean): CourierBubbleMoreEntry {
  return { kind: "copy-text", copying: false, copied, onCopy: vi.fn() };
}

/** Two entries of one kind: the menu has two items though only Copy exists. */
const TWO_ENTRIES = [copyEntry(false), { ...copyEntry(false), copied: true }];

function installClipboard(): Mock<(value: string) => Promise<void>> {
  const writeText = vi.fn((_value: string) => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    writable: true,
    value: { writeText },
  });
  return writeText;
}

/** How far down `TappableBubble`'s message is drawn. */
let bubbleTop = 300;

beforeEach(() => {
  // jsdom has no ResizeObserver for the message action capsule layout.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  useLayoutStore.setState(DEFAULT_LAYOUT_SNAPSHOT);
  mobile.phone = false;
  bubbleTop = 300;
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.useRealTimers();
});

function renderIn(ui: React.ReactNode): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "A bot",
      userId: "owner-1",
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider delayDuration={0}>
        <EpicSessionContext value={handle}>{ui}</EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe("CourierBubbleMore", () => {
  it("draws one copy-text entry as a Copy text button, with no More menu", () => {
    renderIn(<CourierBubbleMore entries={[copyEntry(false)]} />);

    screen.getByRole("button", { name: "Copy text" });
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("draws two entries as the More menu with one item each, and no standalone Copy text button", () => {
    renderIn(<CourierBubbleMore entries={TWO_ENTRIES} />);

    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
    // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
    fireEvent.pointerDown(screen.getByRole("button", { name: "More" }), {
      button: 0,
    });
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });

  it("draws nothing for no entries", () => {
    renderIn(<CourierBubbleMore entries={[]} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("a bot's bubble in its conversation", () => {
  it("keeps Copy text focused as the same actions move, clearing the composer inset on leaving Below", () => {
    renderIn(
      <CourierActionRoom enabled marksAtRight={false}>
        <TranscriptEndInsetContext value={72}>
          <TappableBubble words="hello" />
        </TranscriptEndInsetContext>
      </CourierActionRoom>,
    );
    const line = screen.getByTestId("courier-bubble-line");
    // Leave Beside after it measured a narrow pane. The pane may have
    // widened while the measuring node was gone.
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "beside" });
    });
    const room = screen.getByTestId("courier-action-room");
    const rem = room.firstElementChild?.firstElementChild;
    if (!(rem instanceof HTMLElement)) throw new Error("missing rem probe");
    rem.style.height = "16px";
    Object.defineProperty(room, "clientWidth", { value: 100 });
    Object.defineProperty(rem, "offsetWidth", { value: 100 });
    act(() => DeliverableResizeObserver.deliver());
    expect(
      within(line).getByRole("button", { name: "Message actions" }),
    ).not.toBeNull();
    act(() => {
      useLayoutStore
        .getState()
        .setRegionValues("messageButtons", { position: "above" });
    });
    const copy = within(line).getByRole("button", { name: "Copy text" });
    act(() => copy.focus());
    expect(document.activeElement).toBe(copy);
    for (const position of ["below", "beside", "above"] as const) {
      act(() => {
        useLayoutStore
          .getState()
          .setRegionValues("messageButtons", { position });
      });
      expect(document.activeElement).toBe(copy);
      expect(line.style.bottom).toBe(position === "below" ? "72px" : "");
      expect(screen.queryByTestId("courier-action-room") !== null).toBe(
        position === "beside",
      );
    }
  });

  it("copies its text from the Copy text button, and the status reads Copied once the write lands", async () => {
    const writeText = installClipboard();
    renderIn(
      <CourierSkinContext value>
        <CourierChatScopeContext value={SCOPE}>
          <ChatExpansionTestProviders tileInstanceId="bubble-more-tile">
            <AssistantMessageBody
              turnId={null}
              segments={[
                {
                  id: "seg-1",
                  kind: "text",
                  markdown: "The deploy is done.",
                  isStreaming: false,
                },
              ]}
              backgroundToolBlockIds={new Set<string>()}
              runState={null}
              messageId="assistant:turn-1"
              elapsedStartedAt={0}
              turnHasOnlyAutonomousResumeSegments={false}
              autonomousResumeOwed={false}
              foldedBackgroundEvents={undefined}
              showCompletionFooter
              pausedDurationMs={0}
              pausedSinceMs={null}
              completedAt={null}
              stopped={null}
              meta={null}
              manualRungAnchorId={null}
              nextStepActions={null}
              forkAction={null}
              interviewDeliveryRetry={null}
              routingSettledNoticeId={null}
            />
          </ChatExpansionTestProviders>
        </CourierChatScopeContext>
      </CourierSkinContext>,
    );

    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("Copied");
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith("The deploy is done.");
  });
});

describe("on a phone", () => {
  it("draws Copy text as a menu row in the focus overlay a tap on the bubble opens", () => {
    mobile.phone = true;
    renderIn(
      <CourierTouchLayer holdView={noHold}>
        <TappableBubble words="hello" />
      </CourierTouchLayer>,
    );
    expect(
      screen.queryByRole("dialog", { name: "Message actions" }),
    ).toBeNull();

    fireEvent.pointerDown(screen.getByText("hello"));
    fireEvent.click(screen.getByText("hello"));

    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    const menu = within(dialog).getByRole("menu", { name: "Actions" });
    const copy = within(menu).getByRole("menuitem", { name: "Copy text" });
    const reply = within(menu).getByRole("menuitem", { name: "Reply" });
    expect(copy.className).toBe(reply.className);
  });

  it("opens a message tapped while typing only once it and the chat's foot have come to rest", () => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    mobile.phone = true;
    let footBottom = 500;
    renderIn(
      <>
        <input aria-label="Composer" />
        <div
          data-chat-transcript=""
          ref={(chat) => {
            if (chat !== null) {
              chat.getBoundingClientRect = () =>
                new DOMRect(0, 0, 400, footBottom);
            }
          }}
        >
          <CourierTouchLayer holdView={noHold}>
            <TappableBubble words="hello" />
            <TappableBubble words="goodbye" />
          </CourierTouchLayer>
        </div>
      </>,
    );
    screen.getByRole("textbox", { name: "Composer" }).focus();
    const tap = (words: string): void => {
      fireEvent.pointerDown(screen.getByText(words));
      fireEvent.click(screen.getByText(words));
    };
    const actions = (): HTMLElement | null =>
      screen.queryByRole("dialog", { name: "Message actions" });

    tap("hello");
    // The tap put the keyboard away: the chat glides down into its room, and
    // the message with it, so a second tap lands on another message.
    expect(document.activeElement).toBe(document.body);
    tap("goodbye");
    eightFrames(() => {
      bubbleTop += 20;
    });
    expect(actions()).toBeNull();

    // The message stands, cut off at the chat's foot, as the chat grows.
    eightFrames(() => {
      footBottom += 20;
    });
    expect(actions()).toBeNull();

    act(() => {
      vi.advanceTimersByTime(100);
    });
    // Each message's own control for its actions, in the chat's order.
    expect(
      screen
        .getAllByRole("button", { name: "Message actions", hidden: true })
        .map((trigger) => trigger.getAttribute("aria-expanded")),
    ).toEqual(["true", "false"]);
  });
});

/** Eight animation frames, `move` ahead of each: more than a still wait takes. */
function eightFrames(move: () => void): void {
  for (let frame = 0; frame < 8; frame += 1) {
    move();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
  }
}

/** A bubble as the conversation draws one in its touch layer, with its actions. */
function TappableBubble(props: { readonly words: string }): ReactNode {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const bindBubble = (el: HTMLDivElement | null): void => {
    if (el !== null) {
      el.getBoundingClientRect = () => new DOMRect(16, bubbleTop, 200, 40);
    }
    bubbleRef.current = el;
  };
  return (
    <div data-courier-bubble-group="">
      <div ref={bindBubble} data-courier-bubble-box="">
        {props.words}
      </div>
      <CourierBubbleLine
        align="end"
        bubbleRef={bubbleRef}
        actions={
          <CourierBubbleActions
            scope={SCOPE}
            author="You"
            anchor={{
              messageId: props.words,
              at: null,
              text: props.words,
              from: "bot",
            }}
            rowId={props.words}
            quoted={{ kind: "message", messageId: props.words }}
            details={null}
            more={[copyEntry(false)]}
            react={null}
            edit={null}
          />
        }
      />
    </div>
  );
}
