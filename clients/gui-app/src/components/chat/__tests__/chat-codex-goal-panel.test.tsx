import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatCodexGoalAction,
  ChatCodexGoalResponse,
  CodexGoal,
  CodexGoalStatus,
} from "@traycer/protocol/host/agent/gui/codex-goal";
import { ChatCodexGoalPanel } from "@/components/chat/chat-codex-goal-panel";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { codexGoal } from "@/components/chat/__tests__/codex-goal-fixture";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";

interface HeldRequest {
  readonly method: string;
  readonly params: unknown;
  readonly answer: (response: ChatCodexGoalResponse) => void;
}

// The tab's host is the one boundary faked: each `chat.codexGoal` request is
// held until the test answers it.
const host = vi.hoisted(() => ({ requests: [] as HeldRequest[] }));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: (method: string, params: unknown) =>
      new Promise((resolve) => {
        host.requests.push({ method, params, answer: resolve });
      }),
  }),
}));

const APPLIED: ChatCodexGoalResponse = { outcome: "applied", codexGoal: null };

let queryClient = new QueryClient();

afterEach(() => {
  cleanup();
  host.requests = [];
  queryClient = new QueryClient();
});

/** The panel as the dock draws it: a full row, or the open Goal pill's panel. */
function panelElement(goal: CodexGoal, canAct: boolean, attached: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <TabHostProvider hostId="host-1">
        <ChatDockCompactStripProvider
          value={{
            chips: [],
            openSection: attached ? "goal" : null,
            panelId: "dock-panel-1",
            onToggle: () => undefined,
          }}
        >
          <ChatCodexGoalPanel
            epicId="epic-1"
            chatId="chat-1"
            goal={goal}
            canAct={canAct}
            separated={false}
          />
        </ChatDockCompactStripProvider>
      </TabHostProvider>
    </QueryClientProvider>
  );
}

function renderPanel(goal: CodexGoal, canAct: boolean) {
  return render(panelElement(goal, canAct, false));
}

function openPanel(): HTMLElement {
  const panel = screen.getByTestId("codex-goal-panel");
  fireEvent.click(rowTrigger(panel));
  return panel;
}

function rowTrigger(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("button", { name: /^Goal/ });
}

function isDisabled(scope: HTMLElement, name: string): boolean {
  return within(scope).getByRole("button", { name }).hasAttribute("disabled");
}

function controlNames(panel: HTMLElement): string[] {
  return within(panel)
    .getAllByRole("button")
    .map((button) => button.textContent)
    .filter((name) => !name.startsWith("Goal"));
}

/**
 * Holds TanStack's notifications, so a press made inside meets no pending
 * state a notification would have drawn, then lets them go.
 */
async function holdingNotifications(run: () => Promise<void>): Promise<void> {
  const held: Array<() => void> = [];
  notifyManager.setScheduler((callback) => {
    held.push(callback);
  });
  try {
    await run();
  } finally {
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    for (const callback of held) callback();
  }
}

describe("<ChatCodexGoalPanel />", () => {
  it.each<{
    readonly status: CodexGoalStatus;
    readonly label: string;
    readonly controls: ReadonlyArray<string>;
  }>([
    { status: "active", label: "Active", controls: ["Pause", "Edit", "Clear"] },
    {
      status: "paused",
      label: "Paused",
      controls: ["Resume", "Edit", "Clear"],
    },
    {
      status: "blocked",
      label: "Blocked",
      controls: ["Resume", "Edit", "Clear"],
    },
    {
      status: "usageLimited",
      label: "Usage limit",
      controls: ["Resume", "Edit", "Clear"],
    },
    {
      status: "budgetLimited",
      label: "Budget limit",
      controls: ["Resume", "Edit", "Clear"],
    },
    { status: "complete", label: "Complete", controls: ["Clear"] },
    { status: "unknown", label: "Unknown", controls: ["Edit", "Clear"] },
  ])(
    "shows $status as '$label' with $controls",
    ({ status, label, controls }) => {
      renderPanel(codexGoal({ status }), true);

      expect(screen.getByTestId("codex-goal-status").textContent).toBe(label);
      expect(screen.getByTestId("codex-goal-objective").textContent).toBe(
        "Ship the release notes",
      );
      expect(controlNames(openPanel())).toEqual(controls);
    },
  );

  it.each<{
    readonly tokenBudget: number | null;
    readonly usage: string;
  }>([
    { tokenBudget: null, usage: "1.2k tokens · 1m 30s" },
    { tokenBudget: 48_500, usage: "1.2k of 48.5k tokens · 1m 30s" },
  ])(
    "shows the tokens and time used once opened, budget $tokenBudget",
    ({ tokenBudget, usage }) => {
      renderPanel(codexGoal({ tokenBudget }), true);

      expect(screen.queryByTestId("codex-goal-usage")).toBeNull();
      openPanel();
      expect(screen.getByTestId("codex-goal-usage").textContent).toBe(usage);
    },
  );

  it("shows a viewer the goal and its usage with no controls", () => {
    renderPanel(codexGoal({ status: "paused" }), false);

    const panel = openPanel();
    expect(within(panel).getByTestId("codex-goal-usage")).toBeTruthy();
    expect(controlNames(panel)).toEqual([]);
  });

  it.each<{
    readonly status: CodexGoalStatus;
    readonly control: string;
    readonly action: ChatCodexGoalAction;
  }>([
    { status: "active", control: "Pause", action: { kind: "pause" } },
    { status: "blocked", control: "Resume", action: { kind: "resume" } },
    { status: "paused", control: "Clear", action: { kind: "clear" } },
  ])(
    "sends one $action.kind request for two quick presses of $control",
    async ({ status, control, action }) => {
      renderPanel(codexGoal({ status }), true);
      const button = within(openPanel()).getByRole("button", {
        name: control,
      });

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(button);
          fireEvent.click(button);
          await Promise.resolve();
        });
        await waitFor(() => expect(host.requests).toHaveLength(1));
        await act(async () => {
          host.requests[0]?.answer(APPLIED);
          await Promise.resolve();
        });
      });
      // Counted once the first write has settled and freed the row: a second
      // request would have reached the host by now.
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));

      expect(
        host.requests.map(({ method, params }) => ({ method, params })),
      ).toEqual([
        {
          method: "chat.codexGoal",
          params: { epicId: "epic-1", chatId: "chat-1", action },
        },
      ]);
    },
  );

  it("disables every control while one write is pending, then sends again", async () => {
    renderPanel(codexGoal({ status: "active" }), true);
    const panel = openPanel();

    fireEvent.click(within(panel).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(host.requests).toHaveLength(1));
    expect(
      ["Pause", "Edit", "Clear"].map((name) => isDisabled(panel, name)),
    ).toEqual([true, true, true]);

    await act(async () => {
      host.requests[0]?.answer(APPLIED);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        ["Pause", "Edit", "Clear"].map((name) => isDisabled(panel, name)),
      ).toEqual([false, false, false]),
    );

    fireEvent.click(within(panel).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(host.requests).toHaveLength(2));
  });

  it("says the goal could not change when the host refuses", async () => {
    renderPanel(codexGoal({ status: "paused" }), true);
    const before = toast.getToasts().length;
    const resume = within(openPanel()).getByRole("button", { name: "Resume" });

    fireEvent.click(resume);
    await waitFor(() => expect(host.requests).toHaveLength(1));
    await act(async () => {
      host.requests[0]?.answer({ outcome: "refused", reason: "no_session" });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(
        toast
          .getToasts()
          .slice(before)
          .map((notice) => ("title" in notice ? notice.title : null)),
      ).toEqual(["Couldn't change the goal."]),
    );
  });

  it("opens Edit on the objective and cancels without a request", () => {
    renderPanel(codexGoal({ status: "active" }), true);
    const panel = openPanel();

    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const input = within(panel).getByRole("textbox", { name: "Goal" });
    expect(within(panel).getByDisplayValue("Ship the release notes")).toBe(
      input,
    );
    // Nothing to save until the objective changes.
    expect(isDisabled(panel, "Save")).toBe(true);

    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(controlNames(panel)).toEqual(["Pause", "Edit", "Clear"]);
    expect(host.requests).toEqual([]);
  });

  it("saves a paused goal's edit as one set of the trimmed objective, and no resume", async () => {
    renderPanel(codexGoal({ status: "paused", tokenBudget: 48_500 }), true);
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
      target: { value: "  Ship the notes and tag the build  " },
    });
    const save = within(panel).getByRole("button", { name: "Save" });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(save);
        fireEvent.click(save);
        await Promise.resolve();
      });
      await waitFor(() => expect(host.requests).toHaveLength(1));
      await act(async () => {
        host.requests[0]?.answer(APPLIED);
        await Promise.resolve();
      });
    });
    // Counted once the applied answer has closed the editor.
    await waitFor(() =>
      expect(within(panel).queryByRole("textbox")).toBeNull(),
    );

    // `set` with no budget keeps an existing goal's status and budget.
    expect(
      host.requests.map(({ method, params }) => ({ method, params })),
    ).toEqual([
      {
        method: "chat.codexGoal",
        params: {
          epicId: "epic-1",
          chatId: "chat-1",
          action: {
            kind: "set",
            objective: "Ship the notes and tag the build",
            tokenBudget: null,
          },
        },
      },
    ]);
  });
  it("drops the draft when the goal's objective changes while editing", () => {
    const { rerender } = renderPanel(codexGoal({ status: "active" }), true);
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
      target: { value: "A draft for the old goal" },
    });

    rerender(
      panelElement(
        codexGoal({ status: "active", objective: "Ship the docs" }),
        true,
        false,
      ),
    );
    expect(within(panel).queryByRole("textbox")).toBeNull();

    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(within(panel).getByDisplayValue("Ship the docs")).toBe(
      within(panel).getByRole("textbox", { name: "Goal" }),
    );
    expect(isDisabled(panel, "Save")).toBe(true);
  });

  it("drops the draft when the row collapses", () => {
    renderPanel(codexGoal({ status: "active" }), true);
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
      target: { value: "A draft left behind" },
    });

    fireEvent.click(rowTrigger(panel));
    fireEvent.click(rowTrigger(panel));
    expect(within(panel).queryByRole("textbox")).toBeNull();

    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(within(panel).getByDisplayValue("Ship the release notes")).toBe(
      within(panel).getByRole("textbox", { name: "Goal" }),
    );
    expect(isDisabled(panel, "Save")).toBe(true);
  });

  it("draws the body with its controls, and no row, as the open pill's panel", () => {
    render(panelElement(codexGoal({ status: "paused" }), true, true));

    expect(screen.queryByTestId("codex-goal-panel")).toBeNull();
    const attached = screen.getByTestId("chat-dock-attached-panel");
    expect(attached.getAttribute("data-dock-section")).toBe("goal");
    const body = within(attached).getByTestId("codex-goal-body");
    expect(within(body).getByTestId("codex-goal-usage").textContent).toBe(
      "1.2k tokens · 1m 30s",
    );
    expect(
      within(body)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Resume", "Edit", "Clear"]);
  });
});
