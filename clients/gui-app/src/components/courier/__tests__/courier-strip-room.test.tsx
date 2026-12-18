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
  COURIER_STRIP_ROOM,
  courierCapsuleFoldPx,
  courierCapsuleGapPx,
  courierCapsuleRowRoomPx,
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
  it("fits every button a bot bubble's capsule can offer", () => {
    renderActions(
      <CourierBubbleActions
        scope={SCOPE}
        author={SCOPE.botName}
        anchor={{ messageId: "seg-1", at: 1_000, text: "The deploy is done." }}
        rowId="assistant-1"
        quoted={{ kind: "block", blockId: "seg-1" }}
        react={
          <CourierReactionPicker blockId="seg-1" current={null} onPick={NOOP} />
        }
        edit={null}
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

  it("fits every button a person bubble's capsule can offer, Edit second", () => {
    renderActions(
      <CourierBubbleActions
        scope={SCOPE}
        author="You"
        anchor={{
          messageId: "user-1",
          at: 1_000,
          text: "Check the release notes.",
        }}
        rowId="user-1"
        quoted={{ kind: "message", messageId: "user-1" }}
        react={null}
        edit={
          <BubbleActionButton label="Edit" onClick={NOOP}>
            <span aria-hidden />
          </BubbleActionButton>
        }
        details={<CourierMessageDetailsButton details={DETAILS} />}
        more={[{ kind: "copy-text", copied: false, onCopy: NOOP }]}
      />,
    );

    const labels = renderedButtonLabels();
    expect(labels).toEqual([
      "Reply",
      "Edit",
      "Create thread",
      "Message details",
      "Copy text",
    ]);
    expect(labels.length).toBeLessThanOrEqual(COURIER_STRIP_MOST_BUTTONS);
  });

  it("keeps as much room in CSS as the widest one-row capsule measures, at a 16px rem", () => {
    const measured = courierCapsuleRowRoomPx(16, COURIER_STRIP_MOST_BUTTONS);
    expect(measured).toBe(156);
    expect(courierCapsuleRowRoomPx(16, 4)).toBe(128);
    expect(courierCapsuleFoldPx(16)).toEqual({ width: 100, height: 64 });
    expect(courierCapsuleGapPx(16)).toBe(8);

    expect(COURIER_STRIP_ROOM).toBe("calc(9.75rem + 1px)");
    const reservedAt16px = 9.75 * 16 + 1;
    expect(reservedAt16px).toBe(measured + 1);
  });
});
