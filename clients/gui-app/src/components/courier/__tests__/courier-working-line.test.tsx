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
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { courierWorkerLists } from "./courier-workers-fixture";

vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

// Stopping a worker is the host's call; this file is about the line.
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

const EPIC_ID = "epic-working-line";
const CHAT_ID = "chat-working-line";
const HOLD_MS = 600;
const viewport = vi.hoisted(() => ({ mobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
}));

const openTaskChat = vi.hoisted(() => vi.fn());
vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat,
}));

function line(input: {
  readonly doing: CourierBotDoing;
  readonly working: boolean;
  readonly count: number;
  readonly failed: number;
}): ReactElement {
  return (
    <TooltipProvider>
      <CourierBotDoingContext value={input.doing}>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          self={{
            id: CHAT_ID,
            title: "Bot",
            activity: input.working ? "turn" : false,
            hostId: "host-1",
          }}
          workers={courierWorkerLists({
            working: input.count,
            waiting: 0,
            failed: input.failed,
          })}
          stopTargets={[]}
          working={input.working}
          stepShown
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
    setWorkerListOpen(EPIC_ID, CHAT_ID, null);
    openTaskChat.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    viewport.mobile = false;
  });

  it("names the bot's step, as plain text and not a live region", () => {
    render(line({ doing: "reading", working: true, count: 0, failed: 0 }));

    const status = screen.getByTestId("courier-working-status");
    expect(status.textContent).toBe("Reading files");
    expect(status.closest("button")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(status.closest("[aria-live]")).toBeNull();
    expect(status.hasAttribute("data-waiting")).toBe(false);
  });

  describe("the 600 ms hold", () => {
    it("keeps a wording up for 600 ms, then lands on the latest step", () => {
      const view = render(
        line({ doing: "thinking", working: true, count: 0, failed: 0 }),
      );

      advance(100);
      view.rerender(
        line({ doing: "reading", working: true, count: 0, failed: 0 }),
      );
      advance(100);
      view.rerender(
        line({ doing: "searching", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS - 200 - 1);
      expect(statusText()).toBe("Thinking");

      advance(1);
      expect(statusText()).toBe("Searching");
    });

    it("replaces a wording shown for 600 ms at once", () => {
      const view = render(
        line({ doing: "thinking", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS);

      view.rerender(
        line({ doing: "reading", working: true, count: 0, failed: 0 }),
      );
      advance(0);

      expect(statusText()).toBe("Reading files");
    });

    it("never shows Working for a gap shorter than 600 ms", () => {
      const view = render(
        line({ doing: "reading", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS);

      view.rerender(
        line({ doing: "working", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS - 1);
      expect(statusText()).toBe("Reading files");

      view.rerender(
        line({ doing: "editing", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS);
      expect(statusText()).toBe("Editing files");
    });

    it("shows Working once the gap lasts 600 ms", () => {
      const view = render(
        line({ doing: "reading", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS);

      view.rerender(
        line({ doing: "working", working: true, count: 0, failed: 0 }),
      );
      advance(HOLD_MS);

      expect(statusText()).toBe("Working");
    });
  });

  it("goes from the bot's last step straight to Waiting on workers, never through Working", () => {
    const view = render(
      line({ doing: "runningCommand", working: true, count: 13, failed: 0 }),
    );
    advance(HOLD_MS);
    const seen: Array<string | null> = [statusText()];

    // The last step ends, and the turn ends a moment after.
    view.rerender(
      line({ doing: "working", working: true, count: 13, failed: 0 }),
    );
    advance(300);
    seen.push(statusText());
    view.rerender(
      line({ doing: "working", working: false, count: 13, failed: 0 }),
    );
    for (let elapsed = 0; elapsed < 2 * HOLD_MS; elapsed += 50) {
      advance(50);
      seen.push(statusText());
    }

    expect(seen).not.toContain("Working");
    expect(seen[0]).toBe("Running a command");
    expect(statusText()).toBe("Waiting on workers");
    const status = screen.getByTestId("courier-working-status");
    expect(status.hasAttribute("data-waiting")).toBe(true);
    expect(status.className).toContain("text-muted-foreground");
    expect(status.className).not.toContain("text-info-foreground");
  });

  describe("the wait on workers", () => {
    it("says no count, however many workers work, while the chip says it", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13, failed: 0 }),
      );
      expect(statusText()).toBe("Waiting on workers");
      expect(screen.getByTestId("courier-workers-chip").textContent).toBe("13");

      view.rerender(
        line({ doing: "working", working: false, count: 12, failed: 0 }),
      );

      expect(statusText()).toBe("Waiting on workers");
      expect(screen.getByTestId("courier-workers-chip").textContent).toBe("12");
    });

    it("keeps the wait through the hand-over to a new turn", () => {
      const view = render(
        line({ doing: "working", working: false, count: 3, failed: 0 }),
      );
      advance(100);
      view.rerender(
        line({ doing: "working", working: false, count: 2, failed: 0 }),
      );
      expect(statusText()).toBe("Waiting on workers");

      advance(100);
      view.rerender(
        line({ doing: "working", working: true, count: 2, failed: 0 }),
      );
      const seen: Array<string | null> = [];
      for (let elapsed = 0; elapsed < HOLD_MS - 200 - 1; elapsed += 50) {
        advance(Math.min(50, HOLD_MS - 200 - 1 - elapsed));
        seen.push(statusText());
      }

      expect(new Set(seen)).toEqual(new Set(["Waiting on workers"]));
      advance(1);
      expect(statusText()).toBe("Working");
    });

    it("ends at once when the last worker stops during the hand-over", () => {
      const view = render(
        line({ doing: "working", working: false, count: 3, failed: 0 }),
      );
      advance(200);
      view.rerender(
        line({ doing: "working", working: true, count: 3, failed: 0 }),
      );

      view.rerender(
        line({ doing: "working", working: true, count: 0, failed: 0 }),
      );

      expect(statusText()).toBe("Working");
      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    });

    it("leaves a bot step alone when the workers stop while the bot works", () => {
      const view = render(
        line({ doing: "reading", working: true, count: 3, failed: 0 }),
      );
      advance(100);

      view.rerender(
        line({ doing: "reading", working: true, count: 0, failed: 0 }),
      );

      expect(statusText()).toBe("Reading files");
    });

    it("gives way to Working at once for a new turn when it has been up for 600 ms", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13, failed: 0 }),
      );
      advance(HOLD_MS);

      view.rerender(
        line({ doing: "working", working: true, count: 13, failed: 0 }),
      );
      advance(0);

      expect(statusText()).toBe("Working");
      expect(
        screen
          .getByTestId("courier-working-status")
          .hasAttribute("data-waiting"),
      ).toBe(false);
    });

    it("gives way for a new turn after the rest of its 600 ms, not a full 600 ms more", () => {
      const view = render(
        line({ doing: "working", working: false, count: 13, failed: 0 }),
      );
      advance(200);

      view.rerender(
        line({ doing: "working", working: true, count: 13, failed: 0 }),
      );
      advance(HOLD_MS - 200 - 1);
      expect(statusText()).toBe("Waiting on workers");

      advance(1);
      expect(statusText()).toBe("Working");
    });
  });

  describe("the chips", () => {
    it("are absent with no workers", () => {
      render(line({ doing: "thinking", working: true, count: 0, failed: 0 }));

      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
      expect(screen.queryByTestId("courier-failed-workers-chip")).toBeNull();
    });

    it.each([
      [1, "Workers, 1 working"],
      [2, "Workers, 2 working"],
      [13, "Workers, 13 working"],
    ])("name %i working workers %s and show the count", (count, name) => {
      render(line({ doing: "thinking", working: true, count, failed: 0 }));

      const chip = screen.getByRole("button", { name });
      expect(chip.textContent).toBe(String(count));
      expect(chip.getAttribute("data-testid")).toBe("courier-workers-chip");
      expect(
        screen.getByTestId("courier-working-status").textContent,
      ).not.toMatch(/\d/);
    });

    it.each([
      [1, "1 failed"],
      [2, "2 failed"],
    ])("name %i failed workers %s and show the count", (count, name) => {
      render(
        line({ doing: "thinking", working: true, count: 0, failed: count }),
      );

      const chip = screen.getByRole("button", { name });
      expect(chip.textContent).toBe(String(count));
      expect(chip.getAttribute("data-testid")).toBe(
        "courier-failed-workers-chip",
      );
      expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    });

    it("show both side by side, the working one first", () => {
      render(line({ doing: "thinking", working: true, count: 6, failed: 2 }));

      const chips = screen
        .getAllByRole("button")
        .map((button) => button.getAttribute("data-testid"));
      expect(chips).toEqual([
        "courier-workers-chip",
        "courier-failed-workers-chip",
      ]);
    });

    it("shows only the failed chip with the working count folded into its name on a phone", () => {
      viewport.mobile = true;
      render(line({ doing: "thinking", working: true, count: 2, failed: 1 }));

      const chips = screen.getAllByRole("button");
      expect(chips).toHaveLength(1);
      expect(chips[0]?.getAttribute("data-testid")).toBe(
        "courier-failed-workers-chip",
      );
      expect(chips[0]?.querySelector("[data-chip-more]")?.textContent).toBe(
        "+1",
      );
      expect(chips[0]?.getAttribute("aria-label")).toBe(
        "1 failed; also Workers",
      );
    });

    it("opens one worker list with a switcher to the other, and no switcher for one list", () => {
      viewport.mobile = true;
      render(line({ doing: "thinking", working: true, count: 2, failed: 1 }));

      fireEvent.click(screen.getByTestId("courier-failed-workers-chip"));

      const switcher = screen.getByRole("tablist", { name: "Lists" });
      const failedTab = screen.getByTestId("chat-dock-switcher-failed");
      const workingTab = screen.getByTestId("chat-dock-switcher-working");
      expect(failedTab.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
        failedTab.id,
      );

      fireEvent.mouseDown(workingTab, { button: 0 });

      expect(workingTab.getAttribute("aria-selected")).toBe("true");
      expect(switcher.contains(workingTab)).toBe(true);
      const panel = screen.getByRole("tabpanel");
      expect(panel.getAttribute("aria-labelledby")).toBe(workingTab.id);
      expect(panel.getAttribute("data-worker-list")).toBe("working");

      cleanup();
      setWorkerListOpen(EPIC_ID, CHAT_ID, null);
      render(line({ doing: "thinking", working: true, count: 0, failed: 1 }));
      fireEvent.click(screen.getByTestId("courier-failed-workers-chip"));
      expect(screen.queryByRole("tablist", { name: "Lists" })).toBeNull();
    });

    it("returns Escape from the phone row's list to its chip", () => {
      viewport.mobile = true;
      render(line({ doing: "thinking", working: true, count: 2, failed: 1 }));
      const chip = screen.getByTestId("courier-failed-workers-chip");
      fireEvent.click(chip);

      const list = document.querySelector('[data-worker-list="failed"]');
      if (list === null) throw new Error("the failed worker list is missing");
      fireEvent.keyDown(list, { key: "Escape" });

      expect(document.querySelector('[data-worker-list="failed"]')).toBeNull();
      expect(document.activeElement).toBe(chip);
    });

    it("leave a failed-only row with no line text and no glyph", () => {
      render(line({ doing: "working", working: false, count: 0, failed: 1 }));

      expect(screen.queryByTestId("courier-working-status")).toBeNull();
      expect(screen.getByRole("button", { name: "1 failed" })).not.toBeNull();
    });

    it("open one list at a time: the same chip closes it, the other switches", () => {
      render(line({ doing: "thinking", working: true, count: 2, failed: 1 }));
      const working = screen.getByRole("button", {
        name: "Workers, 2 working",
      });
      const failed = screen.getByRole("button", { name: "1 failed" });
      expect(working.getAttribute("aria-pressed")).toBe("false");

      fireEvent.click(working);
      expect(
        screen.getByRole("group", { name: "Workers working" }),
      ).not.toBeNull();
      expect(working.getAttribute("aria-pressed")).toBe("true");

      fireEvent.click(failed);
      expect(
        screen.queryByRole("group", { name: "Workers working" }),
      ).toBeNull();
      expect(
        screen.getByRole("group", { name: "Workers failed" }),
      ).not.toBeNull();
      expect(working.getAttribute("aria-pressed")).toBe("false");
      expect(failed.getAttribute("aria-pressed")).toBe("true");

      fireEvent.click(failed);
      expect(screen.queryByRole("group")).toBeNull();
    });

    it("close on Escape in the list with focus on the chip that opened it", () => {
      render(line({ doing: "thinking", working: true, count: 2, failed: 1 }));
      const failed = screen.getByRole("button", { name: "1 failed" });
      fireEvent.click(failed);
      const list = screen.getByRole("group", { name: "Workers failed" });

      fireEvent.keyDown(list.querySelector("button") ?? list, {
        key: "Escape",
      });

      expect(screen.queryByRole("group")).toBeNull();
      expect(document.activeElement).toBe(failed);
    });

    it("close on Escape pressed on the chip itself", () => {
      render(line({ doing: "thinking", working: true, count: 2, failed: 0 }));
      const chip = screen.getByRole("button", { name: "Workers, 2 working" });
      chip.focus();
      fireEvent.click(chip);

      fireEvent.keyDown(chip, { key: "Escape" });

      expect(screen.queryByRole("group")).toBeNull();
      expect(document.activeElement).toBe(chip);
    });

    it("draw no list for an open list whose count is zero", () => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");

      render(line({ doing: "thinking", working: true, count: 2, failed: 0 }));

      expect(screen.queryByRole("group")).toBeNull();
    });
  });
});
