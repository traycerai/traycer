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
  type CourierBubbleCopy,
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

function copyEntry(copied: boolean): CourierBubbleCopy {
  return { copied, onCopy: vi.fn() };
}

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
  // jsdom has no ResizeObserver for the message action capsule layout.
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  mobile.phone = false;
});

afterEach(() => {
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

describe("a bot's bubble in its conversation", () => {
  it("copies its text from the Copy button, and the status reads Copied once the write lands", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe("Copied");
    });
    expect(writeText).toHaveBeenCalledExactlyOnceWith("The deploy is done.");
  });
});

describe("on a phone", () => {
  it("draws Copy as a menu row in the focus overlay a tap on the bubble opens", () => {
    mobile.phone = true;
    renderIn(<TappableBubble />);
    expect(
      screen.queryByRole("dialog", { name: "Message actions" }),
    ).toBeNull();

    fireEvent.pointerDown(screen.getByText("hello"));
    fireEvent.click(screen.getByText("hello"));

    const dialog = screen.getByRole("dialog", { name: "Message actions" });
    const menu = within(dialog).getByRole("menu", { name: "Actions" });
    const copy = within(menu).getByRole("menuitem", { name: "Copy" });
    const reply = within(menu).getByRole("menuitem", { name: "Reply" });
    expect(copy.className).toBe(reply.className);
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
              anchor={{
                messageId: "m-1",
                at: null,
                text: "hello",
                from: "bot",
              }}
              rowId="m-1"
              quoted={{ kind: "message", messageId: "m-1" }}
              details={null}
              copy={copyEntry(false)}
              react={null}
              edit={null}
            />
          }
        />
      </div>
    </CourierTouchLayer>
  );
}
