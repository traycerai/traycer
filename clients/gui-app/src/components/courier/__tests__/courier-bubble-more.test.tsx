import { useState, type ReactNode } from "react";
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
const restoreRectSpies: Array<() => void> = [];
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
  return { kind: "copy-text", copied, onCopy: vi.fn() };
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

beforeEach(() => {
  // jsdom has no ResizeObserver, which the strip beside a bubble measures with.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  mobile.phone = false;
});

afterEach(() => {
  for (const restore of restoreRectSpies.splice(0)) restore();
  cleanup();
  coolAllEpics();
  Reflect.deleteProperty(navigator, "clipboard");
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
    renderIn(<TappableBubble />);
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

  it("draws Copy text at Reply's edge-float size when a laid-out bubble has no side room", () => {
    renderIn(<EdgeFloat />);
    const bubble = screen.getByTestId("edge-bubble");
    const column = screen.getByTestId("edge-column");
    const bubbleRect = vi
      .spyOn(bubble, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 80, 24));
    const columnRect = vi
      .spyOn(column, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(-120, 0, 200, 24));
    restoreRectSpies.push(
      () => bubbleRect.mockRestore(),
      () => columnRect.mockRestore(),
    );
    act(() => DeliverableResizeObserver.deliver());

    expect(
      screen.getByTestId("courier-bubble-line").getAttribute("data-placement"),
    ).toBe("edge");
    expect(
      screen
        .getByRole("button", { name: "Copy text" })
        .getAttribute("data-size"),
    ).toBe("icon-2xs");
    expect(
      screen.getByRole("button", { name: "Reply" }).getAttribute("data-size"),
    ).toBe("icon-2xs");
  });

  it("keeps the initial beside form while its bubble has zero width", () => {
    renderIn(<EdgeFloat />);

    expect(
      screen.getByTestId("courier-bubble-line").getAttribute("data-placement"),
    ).toBe("beside");
    expect(
      screen.getByRole("button", { name: "Reply" }).getAttribute("data-size"),
    ).toBe("icon-sm");
  });
});

/** A bubble in a touch layer, as the conversation draws one, with its actions. */
function TappableBubble(): ReactNode {
  const [bubble, setBubble] = useState<HTMLElement | null>(null);
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const bindBubble = (el: HTMLDivElement | null): void => {
    if (el !== null) {
      el.getBoundingClientRect = () => new DOMRect(16, 300, 200, 40);
    }
    setBubble(el);
  };
  return (
    <CourierTouchLayer holdView={noHold}>
      <div ref={setColumn}>
        <div ref={bindBubble} data-courier-bubble-box="">
          hello
        </div>
        <CourierBubbleLine
          align="end"
          bubble={bubble}
          column={column}
          actions={
            <CourierBubbleActions
              scope={SCOPE}
              author="You"
              anchor={{ messageId: "m-1", at: null, text: "hello" }}
              rowId="m-1"
              quoted={{ kind: "message", messageId: "m-1" }}
              details={null}
              more={[copyEntry(false)]}
              react={null}
              edit={null}
            />
          }
        />
      </div>
    </CourierTouchLayer>
  );
}

/** A bubble line with no measured room beside it, so its actions float at the edge. */
function EdgeFloat(): ReactNode {
  const [bubble, setBubble] = useState<HTMLElement | null>(null);
  const [column, setColumn] = useState<HTMLElement | null>(null);
  return (
    <div ref={setColumn} data-testid="edge-column">
      <div ref={setBubble} data-testid="edge-bubble" />
      <CourierBubbleLine
        align="start"
        bubble={bubble}
        column={column}
        actions={
          <CourierBubbleActions
            scope={SCOPE}
            author="You"
            anchor={{ messageId: "m-1", at: null, text: "hello" }}
            rowId="m-1"
            quoted={{ kind: "message", messageId: "m-1" }}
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
