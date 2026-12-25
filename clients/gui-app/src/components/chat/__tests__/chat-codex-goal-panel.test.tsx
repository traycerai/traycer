import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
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
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatCodexGoalPanel } from "@/components/chat/chat-codex-goal-panel";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { codexGoal } from "@/components/chat/__tests__/codex-goal-fixture";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { useChatCodexGoalMutation } from "@/hooks/chats/use-chat-codex-goal-mutation";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

interface HeldRequest {
  readonly method: string;
  readonly params: unknown;
  readonly answer: (response: ChatCodexGoalResponse) => void;
  readonly reject: (error: Error) => void;
}

// The tab's host is the one boundary faked: each `chat.codexGoal` request is
// held until the test answers it.
const host = vi.hoisted(() => ({ requests: [] as HeldRequest[] }));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: (method: string, params: unknown) =>
      new Promise<ChatCodexGoalResponse>((resolve, reject) => {
        host.requests.push({ method, params, answer: resolve, reject });
      }),
  }),
}));

const APPLIED: ChatCodexGoalResponse = { outcome: "applied", codexGoal: null };

let queryClient = new QueryClient();

afterEach(() => {
  cleanup();
  __resetEpicDraftGuardForTests();
  coolAllEpics();
  resetNegotiatedManifests();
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
            scrollRegionMaxHeightClass="max-h-40"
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

const LONG_MULTILINE_OBJECTIVE =
  "Ship_the_release_notes_and_verify_every_artifact_signature_before_tagging_main\nPublish the release announcement";

function classesOf(element: Element): ReadonlyArray<string> {
  return element.getAttribute("class")?.split(/\s+/).filter(Boolean) ?? [];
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

  it.each([true, false])(
    "truncates the objective in the collapsed row header and wraps it once expanded (canAct=%s)",
    (canAct) => {
      renderPanel(
        codexGoal({ status: "paused", objective: LONG_MULTILINE_OBJECTIVE }),
        canAct,
      );

      expect(screen.queryByTestId("codex-goal-body-objective")).toBeNull();
      const headerObjective = screen.getByTestId("codex-goal-objective");
      expect(headerObjective.textContent).toBe(LONG_MULTILINE_OBJECTIVE);
      expect(classesOf(headerObjective)).toContain("truncate");

      const panel = openPanel();
      const bodyObjective = within(panel).getByTestId(
        "codex-goal-body-objective",
      );
      expect(bodyObjective.textContent).toBe(LONG_MULTILINE_OBJECTIVE);
      expect(classesOf(bodyObjective)).toEqual(
        expect.arrayContaining(["wrap-break-word", "whitespace-pre-wrap"]),
      );
      expect(classesOf(bodyObjective)).not.toContain("truncate");
    },
  );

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

  it.each<{
    readonly kind: string;
    readonly settle: (request: HeldRequest) => void;
  }>([
    {
      kind: "refuses",
      settle: (request) => {
        request.answer({ outcome: "refused", reason: "no_session" });
      },
    },
    {
      kind: "rejects at transport",
      settle: (request) => {
        request.reject(new Error("transport closed"));
      },
    },
  ])(
    "locks the input and Save while keeping Cancel enabled, then retries after the host $kind",
    async ({ settle }) => {
      renderPanel(codexGoal({ status: "paused", tokenBudget: 48_500 }), true);
      const panel = openPanel();
      fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
      fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
        target: { value: "  Ship the notes and tag the build  " },
      });

      fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(host.requests).toHaveLength(1));

      expect(
        within(panel)
          .getByRole("textbox", { name: "Goal" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(isDisabled(panel, "Save")).toBe(true);
      expect(isDisabled(panel, "Cancel")).toBe(false);

      await act(async () => {
        settle(host.requests[0]);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          within(panel)
            .getByRole("textbox", { name: "Goal" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(isDisabled(panel, "Save")).toBe(false);
      });
      expect(isDisabled(panel, "Cancel")).toBe(false);
      expect(
        within(panel).getByDisplayValue(
          "  Ship the notes and tag the build  ",
          { normalizer: (value) => value },
        ),
      ).toBe(within(panel).getByRole("textbox", { name: "Goal" }));

      fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(host.requests).toHaveLength(2));
      await act(async () => {
        host.requests[1].answer(APPLIED);
        await Promise.resolve();
      });

      await waitFor(() =>
        expect(within(panel).queryByRole("textbox")).toBeNull(),
      );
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
    },
  );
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

  it.each([true, false])(
    "draws the full wrapping objective beside usage in the open pill's panel (canAct=%s)",
    (canAct) => {
      render(
        panelElement(
          codexGoal({ status: "paused", objective: LONG_MULTILINE_OBJECTIVE }),
          canAct,
          true,
        ),
      );

      expect(screen.queryByTestId("codex-goal-panel")).toBeNull();
      const attached = screen.getByTestId("chat-dock-attached-panel");
      expect(attached.getAttribute("data-dock-section")).toBe("goal");
      const body = within(attached).getByTestId("codex-goal-body");
      const bodyObjective = within(body).getByTestId(
        "codex-goal-body-objective",
      );
      expect(bodyObjective.textContent).toBe(LONG_MULTILINE_OBJECTIVE);
      expect(classesOf(bodyObjective)).toEqual(
        expect.arrayContaining(["wrap-break-word", "whitespace-pre-wrap"]),
      );
      expect(classesOf(bodyObjective)).not.toContain("truncate");
      expect(within(body).getByTestId("codex-goal-usage").textContent).toBe(
        "1.2k tokens · 1m 30s",
      );
      expect(
        within(body)
          .queryAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(canAct ? ["Resume", "Edit", "Clear"] : []);
    },
  );

  it("serializes distinct actions per chat across tiles while another chat dispatches immediately", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <TabHostProvider hostId="host-1">
          <ChatDockCompactStripProvider
            value={{
              chips: [],
              openSection: null,
              panelId: "dock-panel-1",
              onToggle: () => undefined,
            }}
          >
            <div data-testid="tile-a">
              <ChatCodexGoalPanel
                epicId="epic-1"
                chatId="chat-1"
                goal={codexGoal({ status: "active" })}
                canAct
                scrollRegionMaxHeightClass="max-h-40"
                separated={false}
              />
            </div>
            <div data-testid="tile-b">
              <ChatCodexGoalPanel
                epicId="epic-1"
                chatId="chat-1"
                goal={codexGoal({ status: "active" })}
                canAct
                scrollRegionMaxHeightClass="max-h-40"
                separated={false}
              />
            </div>
            <div data-testid="tile-other-chat">
              <ChatCodexGoalPanel
                epicId="epic-1"
                chatId="chat-2"
                goal={codexGoal({ status: "active" })}
                canAct
                scrollRegionMaxHeightClass="max-h-40"
                separated={false}
              />
            </div>
          </ChatDockCompactStripProvider>
        </TabHostProvider>
      </QueryClientProvider>,
    );

    const tileA = screen.getByTestId("tile-a");
    fireEvent.click(rowTrigger(within(tileA).getByTestId("codex-goal-panel")));
    fireEvent.click(within(tileA).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(tileA).getByRole("textbox", { name: "Goal" }), {
      target: { value: "Updated objective" },
    });
    fireEvent.click(within(tileA).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(host.requests).toHaveLength(1));

    const tileB = screen.getByTestId("tile-b");
    fireEvent.click(rowTrigger(within(tileB).getByTestId("codex-goal-panel")));
    await act(async () => {
      fireEvent.click(within(tileB).getByRole("button", { name: "Clear" }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.requests).toHaveLength(1);

    const tileOtherChat = screen.getByTestId("tile-other-chat");
    fireEvent.click(
      rowTrigger(within(tileOtherChat).getByTestId("codex-goal-panel")),
    );
    fireEvent.click(
      within(tileOtherChat).getByRole("button", { name: "Pause" }),
    );
    await waitFor(() => expect(host.requests).toHaveLength(2));

    await act(async () => {
      host.requests[0].answer(APPLIED);
      await Promise.resolve();
    });
    await waitFor(() => expect(host.requests).toHaveLength(3));

    await act(async () => {
      host.requests[1].answer(APPLIED);
      host.requests[2].answer(APPLIED);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(within(tileA).queryByRole("textbox")).toBeNull();
      expect(isDisabled(tileB, "Clear")).toBe(false);
    });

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
            objective: "Updated objective",
            tokenBudget: null,
          },
        },
      },
      {
        method: "chat.codexGoal",
        params: {
          epicId: "epic-1",
          chatId: "chat-2",
          action: { kind: "pause" },
        },
      },
      {
        method: "chat.codexGoal",
        params: {
          epicId: "epic-1",
          chatId: "chat-1",
          action: { kind: "clear" },
        },
      },
    ]);
  });
});

describe("negotiated chat.codexGoal capability gate", () => {
  function attachedControlNames(): string[] {
    return within(screen.getByTestId("codex-goal-body"))
      .queryAllByRole("button")
      .map((button) => button.textContent);
  }

  it("hides Pause, Resume, Edit, and Clear in the expanded row when the host manifest omits chat.codexGoal, and shows them once advertised", () => {
    recordNegotiatedHostMethods("host-1", ["host.status"]);
    const goal = codexGoal({});
    const view = render(panelElement(goal, true, false));
    const panel = openPanel();

    expect(
      within(panel).getByTestId("codex-goal-body-objective").textContent,
    ).toBe(goal.objective);
    expect(
      within(panel).getByTestId("codex-goal-usage").textContent,
    ).toBeTruthy();
    expect(controlNames(panel)).toEqual([]);

    view.rerender(panelElement(codexGoal({ status: "paused" }), true, false));
    expect(controlNames(panel)).toEqual([]);

    act(() => {
      recordNegotiatedHostMethods("host-1", ["host.status", "chat.codexGoal"]);
    });
    expect(controlNames(panel)).toEqual(["Resume", "Edit", "Clear"]);

    view.rerender(panelElement(goal, true, false));
    expect(controlNames(panel)).toEqual(["Pause", "Edit", "Clear"]);
  });

  it("hides Pause, Resume, Edit, and Clear in the attached panel when the host manifest omits chat.codexGoal, and shows them once advertised", () => {
    recordNegotiatedHostMethods("host-1", ["host.status"]);
    const goal = codexGoal({});
    const view = render(panelElement(goal, true, true));
    const attachedBody = screen.getByTestId("codex-goal-body");

    expect(
      within(attachedBody).getByTestId("codex-goal-body-objective").textContent,
    ).toBe(goal.objective);
    expect(
      within(attachedBody).getByTestId("codex-goal-usage").textContent,
    ).toBeTruthy();
    expect(attachedControlNames()).toEqual([]);

    view.rerender(panelElement(codexGoal({ status: "paused" }), true, true));
    expect(attachedControlNames()).toEqual([]);

    act(() => {
      recordNegotiatedHostMethods("host-1", ["host.status", "chat.codexGoal"]);
    });
    expect(attachedControlNames()).toEqual(["Resume", "Edit", "Clear"]);

    view.rerender(panelElement(goal, true, true));
    expect(attachedControlNames()).toEqual(["Pause", "Edit", "Clear"]);
  });

  it("drops an open edit draft if host-1 re-handshakes without chat.codexGoal", () => {
    recordNegotiatedHostMethods("host-1", ["host.status", "chat.codexGoal"]);
    renderPanel(codexGoal({}), true);
    const panel = openPanel();

    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
      target: { value: "Unsent draft" },
    });
    expect(within(panel).getByDisplayValue("Unsent draft")).toBeTruthy();

    act(() => {
      recordNegotiatedHostMethods("host-1", ["host.status"]);
    });
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(controlNames(panel)).toEqual([]);

    // Re-negotiating chat.codexGoal must not revive the dropped draft.
    act(() => {
      recordNegotiatedHostMethods("host-1", ["host.status", "chat.codexGoal"]);
    });
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(controlNames(panel)).toEqual(["Pause", "Edit", "Clear"]);
  });

  it("rejects useChatCodexGoalMutation with E_HOST_UNSUPPORTED, sends zero requests, and toasts when chat.codexGoal is absent", async () => {
    recordNegotiatedHostMethods("host-1", ["host.status"]);
    const toastError = vi.spyOn(toast, "error");
    function Wrapper(props: { readonly children: ReactNode }) {
      return (
        <QueryClientProvider client={queryClient}>
          <TabHostProvider hostId="host-1">{props.children}</TabHostProvider>
        </QueryClientProvider>
      );
    }

    try {
      const { result } = renderHook(
        () => useChatCodexGoalMutation({ epicId: "epic-1", chatId: "chat-1" }),
        { wrapper: Wrapper },
      );

      await act(async () => {
        await expect(
          result.current.mutateAsync({ kind: "pause" }),
        ).rejects.toMatchObject({
          code: "E_HOST_UNSUPPORTED",
        });
      });

      expect(host.requests).toEqual([]);
      expect(toastError).toHaveBeenCalledTimes(1);
    } finally {
      toastError.mockRestore();
    }
  });

  it("refuses a queued Clear on a second tile with E_HOST_UNSUPPORTED without sending a request if host-1 drops chat.codexGoal while Save is in flight", async () => {
    recordNegotiatedHostMethods("host-1", ["host.status", "chat.codexGoal"]);
    const toastError = vi.spyOn(toast, "error");

    try {
      render(
        <QueryClientProvider client={queryClient}>
          <TabHostProvider hostId="host-1">
            <ChatDockCompactStripProvider
              value={{
                chips: [],
                openSection: null,
                panelId: "dock-panel-1",
                onToggle: () => undefined,
              }}
            >
              <div data-testid="tile-a">
                <ChatCodexGoalPanel
                  epicId="epic-1"
                  chatId="chat-1"
                  goal={codexGoal({ status: "active" })}
                  canAct
                  scrollRegionMaxHeightClass="max-h-40"
                  separated={false}
                />
              </div>
              <div data-testid="tile-b">
                <ChatCodexGoalPanel
                  epicId="epic-1"
                  chatId="chat-1"
                  goal={codexGoal({ status: "active" })}
                  canAct
                  scrollRegionMaxHeightClass="max-h-40"
                  separated={false}
                />
              </div>
            </ChatDockCompactStripProvider>
          </TabHostProvider>
        </QueryClientProvider>,
      );

      const tileA = screen.getByTestId("tile-a");
      fireEvent.click(
        rowTrigger(within(tileA).getByTestId("codex-goal-panel")),
      );
      fireEvent.click(within(tileA).getByRole("button", { name: "Edit" }));
      fireEvent.change(within(tileA).getByRole("textbox", { name: "Goal" }), {
        target: { value: "Updated objective" },
      });
      fireEvent.click(within(tileA).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(host.requests).toHaveLength(1));

      const tileB = screen.getByTestId("tile-b");
      fireEvent.click(
        rowTrigger(within(tileB).getByTestId("codex-goal-panel")),
      );
      await act(async () => {
        fireEvent.click(within(tileB).getByRole("button", { name: "Clear" }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(host.requests).toHaveLength(1);

      act(() => {
        recordNegotiatedHostMethods("host-1", ["host.status"]);
      });
      expect(
        controlNames(within(tileB).getByTestId("codex-goal-panel")),
      ).toEqual([]);

      await act(async () => {
        host.requests[0].answer(APPLIED);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(queryClient.isMutating()).toBe(0);
        expect(toastError).toHaveBeenCalledTimes(1);
      });

      expect(host.requests).toHaveLength(1);
      const mutations = queryClient.getMutationCache().getAll();
      expect(mutations).toHaveLength(2);
      expect(mutations[1].state.status).toBe("error");
      expect(mutations[1].state.error).toMatchObject({
        code: "E_HOST_UNSUPPORTED",
      });
      expect(
        controlNames(within(tileB).getByTestId("codex-goal-panel")),
      ).toEqual([]);
    } finally {
      toastError.mockRestore();
    }
  });

  it("holds the open task's draft guard only when an edited goal differs from its baseline, and releases on revert, cancel, or save", async () => {
    const handle = warmTask("epic-1", []);
    render(
      <EpicSessionContext.Provider value={handle}>
        {panelElement(codexGoal({ status: "active" }), true, false)}
      </EpicSessionContext.Provider>,
    );

    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const input = within(panel).getByRole("textbox", { name: "Goal" });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(false);

    fireEvent.change(input, { target: { value: "Updated notes" } });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(true);

    fireEvent.change(input, { target: { value: "Ship the release notes" } });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(false);

    fireEvent.change(input, { target: { value: "Updated notes" } });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(false);

    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Goal" }), {
      target: { value: "Saved notes" },
    });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(host.requests).toHaveLength(1));
    await act(async () => {
      host.requests[0].answer(APPLIED);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(within(panel).queryByRole("textbox")).toBeNull();
    });
    expect(epicHoldsUnsavedDraft("epic-1")).toBe(false);
  });
});
