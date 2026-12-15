import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
  openBotSession,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import {
  BubbleActionButton,
  CourierBubbleActions,
} from "@/components/courier/courier-bubble-actions";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierMessageDetailsButton } from "@/components/courier/courier-message-details";
import { CourierReactionPicker } from "@/components/courier/courier-reaction-marks";
import {
  COURIER_STRIP_MOST_BUTTONS,
  COURIER_STRIP_ROOM_STYLE,
  courierStripWidthPx,
} from "@/components/courier/courier-strip-room";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: BOT_CHAT_ID,
  hostId: HOST_ID,
  botChatId: BOT_CHAT_ID,
  botName: "Release helper",
  botTitle: "Release helper",
  canCreateThread: true,
};

const NOOP = (): void => undefined;

const DETAILS = {
  sentAt: 1_000,
  steered: false,
  sentByStartedAgent: false,
  turn: null,
  openInDetailedView: null,
} as const;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function renderActions(actions: ReactNode): void {
  const session = openBotSession(SCOPE.botName);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={session}>{actions}</EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function renderedButtonLabels(): string[] {
  return screen
    .getAllByRole<HTMLButtonElement>("button")
    .map((button) => button.getAttribute("aria-label") ?? "");
}

describe("courier strip room", () => {
  it("fits every button a bot bubble's strip can offer", () => {
    renderActions(
      <CourierBubbleActions
        scope={SCOPE}
        author={SCOPE.botName}
        anchor={{ messageId: "seg-1", at: 1_000, text: "The deploy is done." }}
        quoted={{ kind: "block", blockId: "seg-1" }}
        react={
          <CourierReactionPicker blockId="seg-1" current={null} onPick={NOOP} />
        }
        details={<CourierMessageDetailsButton details={DETAILS} />}
        more={[{ kind: "copy-text", copied: false, onCopy: NOOP }]}
      />,
    );

    const labels = renderedButtonLabels();
    expect(labels).toEqual([
      "Reply",
      "React",
      "Create thread",
      "Message details",
      "Copy text",
    ]);
    expect(labels.length).toBeLessThanOrEqual(COURIER_STRIP_MOST_BUTTONS);
  });

  it("fits every button a person bubble's strip can offer, Edit included", () => {
    renderActions(
      <>
        <CourierBubbleActions
          scope={SCOPE}
          author="You"
          anchor={{
            messageId: "user-1",
            at: 1_000,
            text: "Check the release notes.",
          }}
          quoted={{ kind: "message", messageId: "user-1" }}
          react={null}
          details={<CourierMessageDetailsButton details={DETAILS} />}
          more={[{ kind: "copy-text", copied: false, onCopy: NOOP }]}
        />
        <BubbleActionButton label="Edit" onClick={NOOP}>
          <span aria-hidden />
        </BubbleActionButton>
      </>,
    );

    const labels = renderedButtonLabels();
    expect(labels).toEqual([
      "Reply",
      "Create thread",
      "Message details",
      "Copy text",
      "Edit",
    ]);
    expect(labels.length).toBeLessThanOrEqual(COURIER_STRIP_MOST_BUTTONS);
  });

  it("matches the CSS strip-room custom property to the measured width at 16px rem", () => {
    const measured = courierStripWidthPx(16, COURIER_STRIP_MOST_BUTTONS, true);
    expect(measured).toBe(157);

    const cssValue = Object.entries(COURIER_STRIP_ROOM_STYLE).find(
      ([key]) => key === "--courier-strip-room",
    )?.[1];
    expect(typeof cssValue).toBe("string");
    if (typeof cssValue !== "string") {
      throw new Error("missing --courier-strip-room");
    }

    const match = /^calc\(\s*([\d.]+)rem\s*\+\s*([\d.]+)px\s*\)$/.exec(
      cssValue,
    );
    expect(match).not.toBeNull();
    if (match === null) {
      throw new Error(`unexpected --courier-strip-room: ${cssValue}`);
    }
    const cssPx = Number(match[1]) * 16 + Number(match[2]);
    expect(cssPx).toBe(measured);
  });
});
