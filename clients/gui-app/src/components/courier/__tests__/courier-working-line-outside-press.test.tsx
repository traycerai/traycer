import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));

vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

const EPIC_ID = "epic-standalone-outside";
const CHAT_ID = "chat-standalone-outside";
const HOST_ID = "host-standalone-outside";

describe("standalone CourierWorkingLine outside press on desktop", () => {
  afterEach(() => {
    cleanup();
    setWorkerListOpen(EPIC_ID, CHAT_ID, null);
  });

  it("closes the open worker list on a primary click outside the row and lets the click reach its target", () => {
    const onOutsideClick = vi.fn();
    render(
      <TooltipProvider>
        <button
          type="button"
          data-testid="standalone-outside-target"
          onClick={onOutsideClick}
        >
          Outside
        </button>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          self={{
            id: CHAT_ID,
            title: "Subagent",
            activity: false,
            hostId: HOST_ID,
          }}
          workers={courierWorkerLists({ working: 3, waiting: 0, failed: 0 })}
          stopTargets={[]}
          working={false}
          stepShown
        />
      </TooltipProvider>,
    );

    const chip = screen.getByTestId("courier-workers-chip");
    fireEvent.pointerDown(chip, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.pointerUp(chip, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.click(chip, { button: 0, detail: 1 });
    expect(
      document.querySelector('[data-worker-list="working"]'),
    ).not.toBeNull();

    const outside = screen.getByTestId("standalone-outside-target");
    fireEvent.pointerDown(outside, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.pointerUp(outside, {
      button: 0,
      pointerType: "mouse",
      pointerId: 1,
    });
    fireEvent.click(outside, { button: 0, detail: 1 });

    expect(document.querySelector('[data-worker-list="working"]')).toBeNull();
    expect(onOutsideClick).toHaveBeenCalledTimes(1);
  });
});
