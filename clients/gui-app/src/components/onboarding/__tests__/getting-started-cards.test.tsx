import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SquarePen } from "lucide-react";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import type { GettingStartedEntry } from "../getting-started-checklist";
import { GettingStartedCards } from "../getting-started-cards";

const spies = vi.hoisted(() => ({
  startNewTask:
    vi.fn<
      (options: {
        readonly replace: boolean;
        readonly environmentId: string | null;
      }) => void
    >(),
  navigate: vi.fn(),
}));

vi.mock("@/components/task-bots/new-conversation-actions", () => ({
  startNewTask: spies.startNewTask,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => spies.navigate,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({ hostId: null, hostName: "this computer" }),
}));

const TASK_ENTRY: GettingStartedEntry = {
  card: {
    id: "task",
    icon: SquarePen,
    row: GETTING_STARTED.definitions.task,
    action: "Start a task",
  },
  presentation: { done: false, status: "To do", action: "Start a task" },
};

beforeEach(() => {
  spies.startNewTask.mockReset();
  spies.navigate.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("the Getting started task card", () => {
  it.each(["settings", "home"] as const)(
    "starts a new task the way every New task control does, on %s",
    (surface) => {
      render(<GettingStartedCards entries={[TASK_ENTRY]} surface={surface} />);

      fireEvent.click(screen.getByTestId("getting-started-card-task"));

      expect(spies.startNewTask).toHaveBeenCalledTimes(1);
      expect(spies.startNewTask).toHaveBeenCalledWith({
        replace: false,
        environmentId: null,
      });
      // It does not route to a plain draft of its own.
      expect(spies.navigate).not.toHaveBeenCalled();
    },
  );
});
