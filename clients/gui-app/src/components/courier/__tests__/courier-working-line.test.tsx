import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { CourierBotDoing } from "@/components/courier/courier-bot-doing";
import { CourierBotDoingContext } from "@/components/courier/courier-skin-context";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { setWorkingAgentsOpen } from "@/stores/task-bots/working-agents-open-store";

// Stopping a worker is the host's call; this file is about the line.
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

const EPIC_ID = "epic-working-line";
const CHAT_ID = "chat-working-line";
const HOLD_MS = 600;

function workers(count: number): ReadonlyArray<AgentRow> {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `agent-${String(index)}`,
    title: `Worker ${String(index)}`,
    activity: "turn",
    hostId: "host-1",
  }));
}

function line(input: {
  readonly doing: CourierBotDoing;
  readonly working: boolean;
  readonly count: number;
}): ReactElement {
  return (
    <TooltipProvider>
      <CourierBotDoingContext value={input.doing}>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          agents={workers(input.count)}
          working={input.working}
        />
      </CourierBotDoingContext>
    </TooltipProvider>
  );
}

function statusText(): string | null {
  return screen.getByTestId("courier-working-status").textContent;
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("CourierWorkingLine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setWorkingAgentsOpen(CHAT_ID, false);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("names the bot's step, as plain text and not a live region", () => {
    render(line({ doing: "reading", working: true, count: 0 }));

    const status = screen.getByTestId("courier-working-status");
    expect(status.textContent).toBe("Reading files…");
    expect(status.closest("button")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(status.closest("[aria-live]")).toBeNull();
    expect(status.hasAttribute("data-waiting")).toBe(false);
  });

  describe("the 600 ms hold", () => {
    it("keeps a wording up for 600 ms, then lands on the latest step", () => {
      const view = render(line({ doing: "thinking", working: true, count: 0 }));

      advance(100);
      view.rerender(line({ doing: "reading", working: true, count: 0 }));
      advance(100);
      view.rerender(line({ doing: "searching", working: true, count: 0 }));
      advance(HOLD_MS - 200 - 1);
      expect(statusText()).toBe("Thinking…");

      advance(1);
      expect(statusText()).toBe("Searching…");
    });

    it("replaces a wording shown for 600 ms at once", () => {
      const view = render(line({ doing: "thinking", working: true, count: 0 }));
      advance(HOLD_MS);

      view.rerender(line({ doing: "reading", working: true, count: 0 }));
      advance(0);

      expect(statusText()).toBe("Reading files…");
    });

    it("never shows Working… for a gap shorter than 600 ms", () => {
      const view = render(line({ doing: "reading", working: true, count: 0 }));
      advance(HOLD_MS);

      view.rerender(line({ doing: "working", working: true, count: 0 }));
      advance(HOLD_MS - 1);
      expect(statusText()).toBe("Reading files…");

      view.rerender(line({ doing: "editing", working: true, count: 0 }));
      advance(HOLD_MS);
      expect(statusText()).toBe("Editing files…");
    });

    it("shows Working… once the gap lasts 600 ms", () => {
      const view = render(line({ doing: "reading", working: true, count: 0 }));
      advance(HOLD_MS);

      view.rerender(line({ doing: "working", working: true, count: 0 }));
      advance(HOLD_MS);

      expect(statusText()).toBe("Working…");
    });
  });

  it("goes from the bot's last step straight to Waiting on N workers…, never through Working…", () => {
    const view = render(
      line({ doing: "runningCommand", working: true, count: 13 }),
    );
    advance(HOLD_MS);
    const seen: Array<string | null> = [statusText()];

    // The last step ends, and the turn ends a moment after.
    view.rerender(line({ doing: "working", working: true, count: 13 }));
    advance(300);
    seen.push(statusText());
    view.rerender(line({ doing: "working", working: false, count: 13 }));
    for (let elapsed = 0; elapsed < 2 * HOLD_MS; elapsed += 50) {
      advance(50);
      seen.push(statusText());
    }

    expect(seen).not.toContain("Working…");
    expect(seen[0]).toBe("Running a command…");
    expect(statusText()).toBe("Waiting on 13 workers…");
    const status = screen.getByTestId("courier-working-status");
    expect(status.hasAttribute("data-waiting")).toBe(true);
    expect(status.className).toContain("text-muted-foreground");
    expect(status.className).not.toContain("text-info-foreground");
  });

  describe("the wait on workers", () => {
    it("follows the workers chip's count at once", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13 }),
      );
      expect(statusText()).toBe("Waiting on 13 workers…");

      view.rerender(line({ doing: "working", working: false, count: 12 }));

      expect(statusText()).toBe("Waiting on 12 workers…");
    });

    it("keeps the live count through the hand-over to a new turn", () => {
      const view = render(line({ doing: "working", working: false, count: 3 }));
      advance(100);
      view.rerender(line({ doing: "working", working: false, count: 2 }));
      expect(statusText()).toBe("Waiting on 2 workers…");

      advance(100);
      view.rerender(line({ doing: "working", working: true, count: 2 }));
      const seen: Array<string | null> = [];
      for (let elapsed = 0; elapsed < HOLD_MS - 200 - 1; elapsed += 50) {
        advance(Math.min(50, HOLD_MS - 200 - 1 - elapsed));
        seen.push(statusText());
      }

      expect(new Set(seen)).toEqual(new Set(["Waiting on 2 workers…"]));
      advance(1);
      expect(statusText()).toBe("Working…");
    });

    it("ends at once when the last worker stops during the hand-over", () => {
      const view = render(line({ doing: "working", working: false, count: 3 }));
      advance(200);
      view.rerender(line({ doing: "working", working: true, count: 3 }));

      view.rerender(line({ doing: "working", working: true, count: 0 }));

      expect(statusText()).toBe("Working…");
      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    });

    it("leaves a bot step alone when the workers stop while the bot works", () => {
      const view = render(line({ doing: "reading", working: true, count: 3 }));
      advance(100);

      view.rerender(line({ doing: "reading", working: true, count: 0 }));

      expect(statusText()).toBe("Reading files…");
    });

    it("gives way to Working… at once for a new turn when it has been up for 600 ms", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13 }),
      );
      advance(HOLD_MS);

      view.rerender(line({ doing: "working", working: true, count: 13 }));
      advance(0);

      expect(statusText()).toBe("Working…");
      expect(
        screen
          .getByTestId("courier-working-status")
          .hasAttribute("data-waiting"),
      ).toBe(false);
    });

    it("gives way for a new turn after the rest of its 600 ms, not a full 600 ms more", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13 }),
      );
      advance(200);

      view.rerender(line({ doing: "working", working: true, count: 13 }));
      advance(HOLD_MS - 200 - 1);
      expect(statusText()).toBe("Waiting on 13 workers…");

      advance(1);
      expect(statusText()).toBe("Working…");
    });
  });

  describe("the workers chip", () => {
    it("is absent without workers", () => {
      render(line({ doing: "thinking", working: true, count: 0 }));

      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    });

    it.each([
      [1, "1 worker"],
      [13, "13 workers"],
    ])("with %i workers is named %s and shows the count", (count, name) => {
      render(line({ doing: "thinking", working: true, count }));

      const chip = screen.getByRole("button", { name });
      expect(chip.textContent).toBe(String(count));
      expect(
        screen.getByTestId("courier-working-status").textContent,
      ).not.toMatch(/\d/);
    });

    it("opens and closes the list, and Escape closes it with focus on the chip", () => {
      render(line({ doing: "thinking", working: true, count: 2 }));
      const chip = screen.getByRole("button", { name: "2 workers" });
      expect(chip.getAttribute("aria-pressed")).toBe("false");
      expect(
        screen.queryByRole("group", { name: "Workers working" }),
      ).toBeNull();

      fireEvent.click(chip);
      const list = screen.getByRole("group", { name: "Workers working" });
      expect(chip.getAttribute("aria-pressed")).toBe("true");
      expect(chip.getAttribute("aria-controls")).toBe(list.id);

      fireEvent.click(chip);
      expect(
        screen.queryByRole("group", { name: "Workers working" }),
      ).toBeNull();

      fireEvent.click(chip);
      const reopened = screen.getByRole("group", { name: "Workers working" });
      fireEvent.keyDown(reopened.querySelector("button") ?? reopened, {
        key: "Escape",
      });

      expect(
        screen.queryByRole("group", { name: "Workers working" }),
      ).toBeNull();
      expect(document.activeElement).toBe(chip);
    });

    it("closes on Escape pressed on the chip itself", () => {
      render(line({ doing: "thinking", working: true, count: 2 }));
      const chip = screen.getByRole("button", { name: "2 workers" });
      fireEvent.click(chip);

      fireEvent.keyDown(chip, { key: "Escape" });

      expect(
        screen.queryByRole("group", { name: "Workers working" }),
      ).toBeNull();
      expect(document.activeElement).toBe(chip);
    });
  });
});
