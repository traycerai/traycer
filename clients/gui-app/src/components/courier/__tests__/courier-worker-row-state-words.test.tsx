import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import type { CourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __setAgentActivityStateForTests,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { courierWorker } from "./courier-workers-fixture";

vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

// The rows' model names are read from their hosts; this file is about the
// state words.
vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

const EPIC_ID = "worker-row-state-words-epic";
const CHAT_ID = "worker-row-state-words-bot";
const HOST_ID = "test-local-host";
const COMMAND_WORKER = "command-worker";
const FILE_WORKER = "file-worker";
const TOOL_WORKER = "tool-worker";
const WAITING_WORKER = "waiting-worker";
const COMMAND = `zsh -lc "tail -n 16 'output.log'"`;
const FILE = "Editing src/some-file.tsx";
const TOOL = "mcp__github__create_issue";
const WORKING_WORKERS = [COMMAND_WORKER, FILE_WORKER, TOOL_WORKER];
const WORKERS = [...WORKING_WORKERS, WAITING_WORKER];

const lists: CourierWorkerLists = {
  working: [
    courierWorker(COMMAND_WORKER, { activity: "working" }),
    courierWorker(FILE_WORKER, { activity: "working" }),
    courierWorker(TOOL_WORKER, { activity: "working" }),
    courierWorker(WAITING_WORKER, { activity: "waiting" }),
  ],
  failed: [],
};

function showRows(): void {
  render(
    <TabHostProvider hostId={HOST_ID}>
      <TooltipProvider>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          self={{
            id: CHAT_ID,
            title: "Bot",
            activity: "turn",
            hostId: HOST_ID,
          }}
          workers={lists}
          stopTargets={[]}
          working
          stepShown
        />
      </TooltipProvider>
    </TabHostProvider>,
  );
}

beforeEach(() => {
  act(() => {
    __setAgentActivityStateForTests(
      {
        [EPIC_ID]: {
          working: WORKERS,
          turn: WORKING_WORKERS,
          doing: {
            [COMMAND_WORKER]: COMMAND,
            [FILE_WORKER]: FILE,
            [TOOL_WORKER]: TOOL,
          },
        },
      },
      "local",
      "connected",
    );
    setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setWorkerListOpen(EPIC_ID, CHAT_ID, null);
  act(() => useAgentActivityStore.getState().reset());
});

async function flushUserEvent(operation: Promise<void>): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  await operation;
}

describe("worker row state words", () => {
  it("shows only Working or Waiting when the host reports command, file and tool activity", async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    showRows();

    const list = screen.getByRole("group", { name: "Workers working" });
    const rows = within(list).getAllByTestId("courier-worker-row");
    const title = within(rows[0]).getByRole("button");
    await flushUserEvent(user.hover(title));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByRole("tooltip").textContent).toContain(
      "Open this worker",
    );
    fireEvent.pointerLeave(title);
    await flushUserEvent(user.unhover(title));
    fireEvent.pointerMove(document, { clientX: 9999, clientY: 9999 });
    expect(screen.queryByRole("tooltip")).toBeNull();

    for (const row of rows.slice(0, 3)) {
      const state = row.querySelector("small");
      if (state === null) throw new Error("worker state is missing");
      await flushUserEvent(user.hover(state));
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(screen.queryByRole("tooltip")).toBeNull();
      await flushUserEvent(user.unhover(state));
    }
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();

    for (const row of rows.slice(0, 3)) {
      expect(row.querySelector("small")?.textContent).toBe("Working");
    }
    expect(rows[3].querySelector("small")?.textContent).toBe("Waiting");
    expect(list.textContent).not.toContain(COMMAND);
    expect(list.textContent).not.toContain(FILE);
    expect(list.textContent).not.toContain(TOOL);
  });
});
