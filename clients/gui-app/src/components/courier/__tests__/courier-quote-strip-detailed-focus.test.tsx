import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  createNavigationHighlightStore,
  NavigationHighlightStoreContext,
} from "@/components/chat/chat-navigation-highlight";
import { BotChat } from "@/components/courier/__tests__/courier-bot-chat-harness";
import { openBotSession } from "@/components/courier/__tests__/courier-bot-session-fixture";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";

type DetailedLandingTarget =
  | { readonly kind: "block"; readonly blockId: string }
  | { readonly kind: "message"; readonly messageId: string };

afterEach(cleanup);

function renderDetailedStrip(
  target: DetailedLandingTarget,
  focusElsewhereOnJump: boolean,
): { readonly elsewhere: HTMLElement } {
  const store = createNavigationHighlightStore(null);
  let elsewhere: HTMLButtonElement | null = null;
  const originalId = "original-message";
  const messages: ReadonlyArray<ChatMessage> =
    target.kind === "block"
      ? [
          {
            ...makeMessage(0, "assistant"),
            segments: [personSend(target.blockId, "Original answer", 1)],
          },
        ]
      : [{ ...makeMessage(0, "user"), id: originalId }];
  const highlightTarget =
    target.kind === "block"
      ? { messageId: "assistant-original", blockId: target.blockId }
      : { messageId: originalId, blockId: null };
  render(
    <ChatExpansionTestProviders tileInstanceId="detailed-quote-focus">
      <TabHostProvider hostId="host-1">
        <TooltipProvider>
          <NavigationHighlightStoreContext value={store}>
            <CourierSkinContext value={false}>
              <BotChat
                session={openBotSession("Release helper")}
                botName="Release helper"
                detailed
                jump={() => {
                  if (focusElsewhereOnJump) {
                    if (elsewhere === null)
                      throw new Error("the other control is missing");
                    elsewhere.focus();
                  }
                  store.setHighlightedTarget(highlightTarget);
                }}
                messages={messages}
                transcriptWindow={null}
              >
                <div data-testid="chat-messages-scroll">
                  <button
                    ref={(node) => {
                      elsewhere = node;
                    }}
                    type="button"
                  >
                    Other control
                  </button>
                  <CourierQuoteStrip
                    side="person"
                    author={target.kind === "block" ? null : "Teammate"}
                    text="Original answer"
                    target={target}
                    findUnitId={null}
                  />
                  {target.kind === "block" ? (
                    <div data-block-id={target.blockId}>Original answer</div>
                  ) : (
                    <div data-message-id={originalId}>
                      <div data-courier-bubble-box="">Original answer</div>
                    </div>
                  )}
                </div>
              </BotChat>
            </CourierSkinContext>
          </NavigationHighlightStoreContext>
        </TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>,
  );
  return { elsewhere: screen.getByRole("button", { name: "Other control" }) };
}

describe("a Detailed reply quote's keyboard focus", () => {
  it.each(["Enter", "Space"] as const)(
    "%s moves focus to the message it lands on and clears its temporary tab stop on blur",
    async (key) => {
      renderDetailedStrip(
        { kind: "message", messageId: "original-message" },
        false,
      );
      const strip = screen.getByRole("button", { name: /go to message$/ });
      strip.focus();
      if (key === "Enter") {
        await userEvent.keyboard("{Enter}");
      } else {
        await userEvent.keyboard(" ");
      }

      const bubble = document.querySelector<HTMLElement>(
        "[data-message-id='original-message'] [data-courier-bubble-box]",
      );
      if (bubble === null) throw new Error("the target bubble is missing");
      await waitFor(() => expect(document.activeElement).toBe(bubble));
      expect(bubble.getAttribute("tabindex")).toBe("-1");
      screen.getByRole("button", { name: "Other control" }).focus();
      expect(bubble.hasAttribute("tabindex")).toBe(false);
    },
  );

  it("focuses the block named by the quote", async () => {
    renderDetailedStrip({ kind: "block", blockId: "send-1" }, false);
    const strip = screen.getByRole("button", { name: /go to message$/ });
    strip.focus();
    await userEvent.keyboard("{Enter}");

    const block = document.querySelector<HTMLElement>(
      "[data-block-id='send-1']",
    );
    if (block === null) throw new Error("the target block is missing");
    await waitFor(() => expect(document.activeElement).toBe(block));
    expect(block.getAttribute("tabindex")).toBe("-1");
    block.blur();
    expect(block.hasAttribute("tabindex")).toBe(false);
  });

  it("does not move focus for a mouse press", async () => {
    renderDetailedStrip(
      { kind: "message", messageId: "original-message" },
      false,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /go to message$/ }),
    );

    expect(document.activeElement).toBe(document.body);
    expect(
      document.querySelector<HTMLElement>(
        "[data-message-id='original-message'] [data-courier-bubble-box]",
      ),
    ).not.toBe(document.activeElement);
  });

  it("leaves focus alone when another control receives it before landing", async () => {
    const { elsewhere } = renderDetailedStrip(
      { kind: "message", messageId: "original-message" },
      true,
    );
    const strip = screen.getByRole("button", { name: /go to message$/ });
    strip.focus();
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(document.activeElement).toBe(elsewhere));
    expect(
      document
        .querySelector<HTMLElement>(
          "[data-message-id='original-message'] [data-courier-bubble-box]",
        )
        ?.hasAttribute("tabindex"),
    ).toBe(false);
  });
});
