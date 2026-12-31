import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import type {
  CourierWorker,
  CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setGivenPlaces } from "@/stores/task-bots/listening-agents-store";
import { givenPlace } from "@/stores/task-bots/__tests__/given-place-fixture";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { workerListOpen } from "@/stores/task-bots/__tests__/worker-list-open-probe";
import { courierWorker } from "./courier-workers-fixture";

const openTaskChat = vi.hoisted(() => vi.fn());
vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat,
}));

// Stopping is the host's call; the rows only say where it would go.
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: (props: {
    readonly agentId: string;
    readonly hostId: string;
    readonly label: string;
    readonly testId: string | undefined;
  }) => (
    <button
      type="button"
      data-testid={props.testId ?? "stop"}
      data-agent={props.agentId}
      data-host={props.hostId}
    >
      {props.label}
    </button>
  ),
}));

/** The rows of the two lists above a bot's message box. */

const EPIC_ID = "epic-rows";
const CHAT_ID = "chat-rows";

function stopTargetOf(worker: CourierWorker, hostId: string): AgentRow {
  return { id: worker.id, title: worker.title, activity: "turn", hostId };
}

/** Shows the lines with every working worker one this chat could always stop. */
function show(workers: CourierWorkerLists): void {
  showWithTargets(
    workers,
    workers.working.map((worker) => stopTargetOf(worker, "host-1")),
  );
}

function showWithTargets(
  workers: CourierWorkerLists,
  stopTargets: ReadonlyArray<AgentRow>,
): void {
  render(
    <TabHostProvider hostId="host-1">
      <TooltipProvider>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          self={{
            id: CHAT_ID,
            title: "Bot",
            activity: "turn",
            hostId: "host-1",
          }}
          workers={workers}
          stopTargets={stopTargets}
          working
          stepShown
        />
      </TooltipProvider>
    </TabHostProvider>,
  );
}

function rows(): ReadonlyArray<HTMLElement> {
  return screen.getAllByTestId("courier-worker-row");
}

beforeEach(() => {
  openTaskChat.mockClear();
});

afterEach(() => {
  cleanup();
  setWorkerListOpen(EPIC_ID, CHAT_ID, null);
  setGivenPlaces(EPIC_ID, CHAT_ID, "slack", []);
});

describe("the working list's rows", () => {
  const lists: CourierWorkerLists = {
    working: [
      courierWorker("turn-1", { title: "Build", activity: "working" }),
      courierWorker("bg-1", {
        title: "Watch logs",
        activity: "waiting",
        hostId: null,
      }),
    ],
    failed: [],
  };

  it("says Working with the typing dots for a worker in a turn, and Waiting without for one in the background", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show(lists);

    const [turn, background] = rows();
    expect(turn.getAttribute("data-worker-state")).toBe("working");
    expect(turn.textContent).toContain("Working");
    expect(background.getAttribute("data-worker-state")).toBe("waiting");
    expect(within(background).getByText("Waiting")).not.toBeNull();
    expect(background.textContent).not.toContain("Working");
  });

  it("puts a Stop on a row only for a worker this chat could always stop, to that record's host", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    // `bg-1` is counted through a thread: it is not among the stop targets.
    showWithTargets(lists, [stopTargetOf(lists.working[0], "host-of-record")]);

    const stops = screen.getAllByTestId("stop");
    expect(
      stops.map((stop) => [stop.dataset.agent, stop.dataset.host]),
    ).toEqual([["turn-1", "host-of-record"]]);
    const stopAll = screen.getByTestId("courier-workers-stop-all");
    expect([stopAll.dataset.agent, stopAll.dataset.host]).toEqual([
      CHAT_ID,
      "host-1",
    ]);
  });

  it("still shows Stop all for the chat itself when no listed working worker has a row stop", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    showWithTargets(lists, []);

    const stopAll = screen.getByTestId("courier-workers-stop-all");
    expect([stopAll.dataset.agent, stopAll.dataset.host]).toEqual([
      CHAT_ID,
      "host-1",
    ]);
  });
});

describe("the failed list's rows", () => {
  const failed: CourierWorkerLists = {
    working: [],
    failed: [
      courierWorker("bad-1", { title: "Deploy", activity: null, failed: true }),
    ],
  };

  it("says Failed and has no Stop or Stop all", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
    showWithTargets(failed, [stopTargetOf(failed.failed[0], "host-1")]);

    const [row] = rows();
    expect(row.getAttribute("data-worker-state")).toBe("failed");
    expect(within(row).getByText("Failed")).not.toBeNull();
    expect(screen.queryByTestId("stop")).toBeNull();
    expect(screen.queryByTestId("courier-workers-stop-all")).toBeNull();
    expect(
      screen.getByRole("group", { name: "Workers failed" }),
    ).not.toBeNull();
  });

  it("says a retrying worker Failed in this list and Working in the other", () => {
    const retry = courierWorker("retry", {
      title: "Retry",
      activity: "working",
      failed: true,
    });
    setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
    show({ working: [retry], failed: [retry] });
    expect(rows()[0].getAttribute("data-worker-state")).toBe("failed");

    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));

    expect(rows()[0].getAttribute("data-worker-state")).toBe("working");
  });
});

describe("a row's title and icon", () => {
  it("opens that worker's chat and closes the list when pressed", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
    show({
      working: [],
      failed: [
        courierWorker("bad-1", {
          title: "First",
          activity: null,
          failed: true,
        }),
        courierWorker("bad-2", {
          title: "Second",
          activity: null,
          failed: true,
        }),
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Second" }));

    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "bad-2", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });

  it("is disabled while the worker's chat is being moved, and its box still names it on hover", async () => {
    const user = userEvent.setup();
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("moving", { title: "Moving", pendingMove: true }),
      ],
      failed: [],
    });

    const title = screen.getByRole("button", { name: "Moving" });
    expect((title as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(title);
    expect(openTaskChat).not.toHaveBeenCalled();

    // The disabled button takes no pointer, so the name hangs on the box
    // around it: the name alone, with no "Open this worker".
    await user.hover(screen.getByTestId("courier-worker-pending-title"));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Moving");
    expect((title as HTMLButtonElement).disabled).toBe(true);

    // And it is out of the tab order.
    for (let step = 0; step < 4; step += 1) {
      await user.tab();
      expect(document.activeElement).not.toBe(title);
    }
  });

  it("leads the name of a worker that listens with the service's mark", () => {
    setGivenPlaces(EPIC_ID, CHAT_ID, "slack", [
      givenPlace("triage", {
        name: "#sentry-alerts",
        level: "everything",
        posts: null,
      }),
    ]);
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("triage", { title: "Sentry triage" }),
        courierWorker("build", { title: "Build" }),
      ],
      failed: [],
    });

    const [listening, other] = rows();
    const title = within(listening).getByRole("button", {
      name: /Sentry triage/,
    });
    expect(title.firstElementChild).toBe(
      within(listening).getByRole("img", { name: "Slack" }),
    );
    expect(within(other).queryByRole("img", { name: "Slack" })).toBeNull();
  });

  it("names an untitled worker", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({ working: [courierWorker("w", { title: "" })], failed: [] });

    expect(
      screen.getByRole("button", { name: "Untitled worker" }),
    ).not.toBeNull();
  });

  it("draws the harness's icon for a harness the app has one for, and the worker mark otherwise", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("known", { harnessId: "claude" }),
        courierWorker("none", { harnessId: null }),
        courierWorker("odd", { harnessId: "not-a-harness" }),
      ],
      failed: [],
    });

    const [known, none, odd] = rows();
    expect(within(known).queryByTestId("worker-mark")).toBeNull();
    expect(known.querySelector("svg")).not.toBeNull();
    expect(within(none).getByTestId("worker-mark")).not.toBeNull();
    expect(within(odd).getByTestId("worker-mark")).not.toBeNull();
  });
});

describe("Escape from a focused worker title", () => {
  it.each(["working", "failed"] as const)(
    "closes the %s list in one press, with focus on its chip, though the title's tooltip is open",
    async (list) => {
      const user = userEvent.setup();
      const worker = courierWorker("w-1", {
        title: "Build",
        activity: list === "working" ? "working" : null,
        failed: list === "failed",
      });
      show({
        working: list === "working" ? [worker] : [],
        failed: list === "failed" ? [worker] : [],
      });
      const chip = screen.getByRole("button", {
        name: list === "working" ? "Workers, 1 working" : "1 failed",
      });
      await user.click(chip);
      await user.tab();
      // In the working list, Stop all precedes the first worker row in tab order.
      if (list === "working") {
        expect(document.activeElement).toBe(
          screen.getByTestId("courier-workers-stop-all"),
        );
        await user.tab();
      }
      const title = screen.getByRole("button", { name: "Build" });
      expect(document.activeElement).toBe(title);
      // The tooltip is open: it takes the first Escape of its own accord.
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        "BuildOpen this worker",
      );

      await user.keyboard("{Escape}");

      expect(screen.queryByRole("group")).toBeNull();
      expect(document.activeElement).toBe(chip);
    },
  );
});

interface Point {
  readonly x: number;
  readonly y: number;
}

function press(target: Element, downAt: Point, upAt: Point): void {
  fireEvent.pointerDown(target, {
    button: 0,
    pointerType: "mouse",
    clientX: downAt.x,
    clientY: downAt.y,
  });
  fireEvent.pointerUp(target, {
    button: 0,
    pointerType: "mouse",
    clientX: upAt.x,
    clientY: upAt.y,
  });
  fireEvent.click(target, {
    button: 0,
    clientX: upAt.x,
    clientY: upAt.y,
  });
}

const PRESS_POINT: Point = { x: 20, y: 10 };

describe("pressing anywhere on a worker row", () => {
  it.each(["icon", "row", "state"] as const)(
    "opens the worker once and closes the list when the %s is pressed",
    (target) => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
      show({
        working: [
          courierWorker("turn-1", { title: "Build", activity: "working" }),
          courierWorker("bg-1", {
            title: "Watch logs",
            harnessId: "claude",
            activity: "waiting",
          }),
        ],
        failed: [],
      });

      const row = rows()[1];
      if (target === "icon") {
        const icon = row.querySelector("svg");
        if (icon === null) {
          throw new Error("expected worker harness icon");
        }
        press(icon, PRESS_POINT, PRESS_POINT);
      } else if (target === "row") {
        press(row, PRESS_POINT, PRESS_POINT);
      } else {
        press(within(row).getByText("Waiting"), PRESS_POINT, PRESS_POINT);
      }

      expect(openTaskChat).toHaveBeenCalledTimes(1);
      expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "bg-1", null);
      expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
    },
  );

  it("opens a failed worker and closes the list when its row is pressed", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "failed");
    show({
      working: [],
      failed: [
        courierWorker("bad-1", {
          title: "Deploy",
          activity: null,
          failed: true,
        }),
      ],
    });

    const [row] = rows();
    press(within(row).getByText("Failed"), PRESS_POINT, PRESS_POINT);

    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "bad-1", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });

  it("opens once when the title is pressed and does not open when Stop is pressed", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const [row] = rows();
    press(within(row).getByTestId("stop"), PRESS_POINT, PRESS_POINT);
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");

    press(
      within(row).getByRole("button", { name: "Build" }),
      PRESS_POINT,
      PRESS_POINT,
    );
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "turn-1", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });

  it("does not open a worker whose chat is being moved when its row is pressed", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("moving", { title: "Moving", pendingMove: true }),
        courierWorker("ready", { title: "Ready", activity: "working" }),
      ],
      failed: [],
    });

    const [movingRow, readyRow] = rows();
    expect(movingRow.className).not.toContain("cursor-pointer");
    expect(readyRow.className).toContain("cursor-pointer");

    press(movingRow, PRESS_POINT, PRESS_POINT);
    press(within(movingRow).getByText("Working"), PRESS_POINT, PRESS_POINT);
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");

    press(readyRow, PRESS_POINT, PRESS_POINT);
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "ready", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });

  it("does not open the worker on a bare click without a pointer press", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const [row] = rows();
    fireEvent.click(row);
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");
  });

  it("ignores a mouse press that moves more than 4px and opens one that moves 2px", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const [row] = rows();
    press(row, { x: 10, y: 10 }, { x: 15, y: 10 });
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");

    press(row, { x: 10, y: 10 }, { x: 12, y: 10 });
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "turn-1", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });

  it("does not open when a press begins on Stop's cell and releases on the row", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const [row] = rows();
    const stopCell = within(row)
      .getByTestId("stop")
      .closest("[data-row-control]");
    expect(stopCell).not.toBeNull();
    if (stopCell === null) return;

    fireEvent.pointerDown(stopCell, {
      button: 0,
      pointerType: "mouse",
      clientX: 80,
      clientY: 10,
    });
    fireEvent.pointerUp(row, {
      button: 0,
      pointerType: "mouse",
      clientX: 80,
      clientY: 10,
    });
    fireEvent.click(row, { button: 0, clientX: 80, clientY: 10 });

    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");
  });

  it("does not open when a press lands on Stop's cell while Stop is disabled", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const [row] = rows();
    const stopCell = within(row)
      .getByTestId("stop")
      .closest("[data-row-control]");
    expect(stopCell).not.toBeNull();
    if (stopCell === null) return;

    press(stopCell, PRESS_POINT, PRESS_POINT);
    expect(openTaskChat).not.toHaveBeenCalled();
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");
  });

  it("does not open when a press lands inside an open tooltip's box", () => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const tooltip = document.createElement("div");
    tooltip.setAttribute("data-slot", "tooltip-content");
    document.body.append(tooltip);
    vi.spyOn(tooltip, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 10, 80, 30),
    );
    try {
      const [row] = rows();
      press(row, { x: 40, y: 20 }, { x: 40, y: 20 });
      expect(openTaskChat).not.toHaveBeenCalled();
      expect(workerListOpen(EPIC_ID, CHAT_ID)).toBe("working");
    } finally {
      tooltip.remove();
    }
  });

  it("keeps the row out of the tab order and opens from the title with Enter and Space", async () => {
    const user = userEvent.setup();
    show({
      working: [
        courierWorker("turn-1", { title: "Build", activity: "working" }),
      ],
      failed: [],
    });

    const chip = screen.getByRole("button", { name: "Workers, 1 working" });
    await user.click(chip);

    const [row] = rows();
    expect(row.getAttribute("role")).toBe("presentation");
    expect(row.tabIndex).toBe(-1);

    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByTestId("courier-workers-stop-all"),
    );
    await user.tab();
    const title = within(row).getByRole("button", { name: "Build" });
    expect(document.activeElement).toBe(title);
    await user.tab();
    expect(document.activeElement).toBe(within(row).getByTestId("stop"));

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(title);
    await user.keyboard("{Enter}");
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "turn-1", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();

    openTaskChat.mockClear();
    await user.click(chip);
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Build" }),
    );
    await user.keyboard(" ");
    expect(openTaskChat).toHaveBeenCalledTimes(1);
    expect(openTaskChat).toHaveBeenCalledWith(EPIC_ID, "turn-1", null);
    expect(workerListOpen(EPIC_ID, CHAT_ID)).toBeNull();
  });
});
