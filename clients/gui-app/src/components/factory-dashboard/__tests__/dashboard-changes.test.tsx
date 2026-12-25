import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  continueInChat,
  openWork,
  resetWork,
  sentRequest,
} from "@/components/factory-dashboard/__tests__/dashboard-work-page";
import { contentWithRequests } from "@/lib/factory-dashboard/__tests__/dashboard-request-content";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import {
  REQUEST_ANSWER_GRACE_MS,
  REQUEST_UNKNOWN_RUN_MS,
} from "@/lib/factory-dashboard/dashboard-request-state";
import { queuedMessage } from "@/lib/factory-dashboard/__tests__/queued-message-fixture";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  __setHostAgentActivityHealthForTests,
  __setHostAgentActivityStateForTests,
  noteAgentActivityConnectionStatus,
} from "@/stores/agent-activity-store";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

afterEach(() => {
  resetWork();
  __resetEpicDraftGuardForTests();
});

it("a request in the queue of an agent that does nothing reads as waiting until its message leaves", async () => {
  const chat = holdChatSession({
    epicId: DASHBOARD_EPIC_ID,
    chatId: "agent-boot",
    connectionStatus: "open",
    pendingApprovals: [],
  });
  await openWork(DASHBOARD_METHODS, async (host) => {
    const requestId = await sentRequest(host, { kind: "tab", tabId: "work" });
    chat.store.setState((state) => ({
      queue: {
        ...state.queue,
        items: [queuedMessage(contentWithRequests([requestId]))],
      },
    }));
  });
  expect(
    await screen.findByText(/^Your request waits in the queue of/),
  ).toBeDefined();

  act(() =>
    chat.store.setState((state) => ({ queue: { ...state.queue, items: [] } })),
  );

  expect(screen.queryByText(/^Your request waits in the queue of/)).toBeNull();
  expect(screen.getByText(/is working on your change$/)).toBeDefined();
});

it("a request whose agent does nothing says there is no preview, not that it was answered", async () => {
  await openWork(DASHBOARD_METHODS, async (host) => {
    __setHostAgentActivityHealthForTests(DASHBOARD_HOST_ID, {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
    });
    vi.setSystemTime(DASHBOARD_NOW - REQUEST_ANSWER_GRACE_MS);
    await sentRequest(host, { kind: "tab", tabId: "work" });
    vi.setSystemTime(DASHBOARD_NOW);
  });

  const bar = await screen.findByTestId("dashboard-request-bar-noPreview");

  expect(bar.textContent).toContain("No preview from agent Boot time yet");
  expect(within(bar).getByRole("button", { name: "Dismiss" })).toBeDefined();
  expect(within(bar).getByRole("button", { name: "Open chat" })).toBeDefined();
});

it("a request whose agent is out of sight reads as working for two minutes, or while its open chat runs", async () => {
  const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
  // The bars' clock starts with them, on a first wait and then an interval.
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    now: DASHBOARD_NOW,
    shouldAdvanceTime: true,
  });
  await sentRequest(task, { kind: "tab", tabId: "work" });
  await task.handlers["host.factory.dashboard.request"]?.({
    action: "create",
    epicId: DASHBOARD_EPIC_ID,
    operationId: "to-a-new-bot",
    about: { kind: "tab", tabId: "work" },
    agentId: null,
    note: "Count defects",
  });
  task.send("request-2");
  await page.agentChanges((current) => current);
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const titles = () =>
    screen
      .getAllByText(/is working on your change$|^No preview from/)
      .map((title) => title.textContent);
  const working = "Agent Boot time is working on your change";
  const noPreview = "No preview from agent Boot time yet";
  const newBot = "An agent is working on your change";

  await pass(20_000);
  expect(titles()).toEqual([working, newBot]);
  act(() => {
    holdChatSession({
      epicId: DASHBOARD_EPIC_ID,
      chatId: "agent-boot",
      hostId: DASHBOARD_HOST_ID,
      connectionStatus: "open",
      pendingApprovals: [],
    });
  });
  expect(titles()).toEqual([noPreview, newBot]);
  act(() => disposeAllChatSessions());
  expect(titles()).toEqual([working, newBot]);
  await pass(100_000);
  expect(titles()).toEqual([noPreview, newBot]);

  const chat = holdChatSession({
    epicId: DASHBOARD_EPIC_ID,
    chatId: "agent-boot",
    hostId: DASHBOARD_HOST_ID,
    connectionStatus: "open",
    pendingApprovals: [],
  });
  act(() => chat.store.setState({ runStatus: "running" }));
  await pass(120_000);
  expect(titles()).toEqual([working, newBot]);

  act(() => chat.store.setState({ runStatus: "idle" }));
  await pass(REQUEST_ANSWER_GRACE_MS - 5_000);
  expect(titles()).toEqual([working, newBot]);
  await pass(5_000);
  expect(titles()).toEqual([noPreview, newBot]);
});

it("a running chat that loses its connection stops holding the bar on working after the grace and two minutes", async () => {
  const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    now: DASHBOARD_NOW,
    shouldAdvanceTime: true,
  });
  await sentRequest(task, { kind: "tab", tabId: "work" });
  await page.agentChanges((current) => current);
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  const chat = holdChatSession({
    epicId: DASHBOARD_EPIC_ID,
    chatId: "agent-boot",
    hostId: DASHBOARD_HOST_ID,
    connectionStatus: "open",
    pendingApprovals: [],
  });
  act(() => chat.store.setState({ runStatus: "running" }));
  await pass(5_000);
  act(() => chat.store.setState({ connectionStatus: "reconnecting" }));

  await pass(REQUEST_ANSWER_GRACE_MS + 5_000);
  expect(screen.getByTestId("dashboard-request-bar-working")).toBeDefined();
  await pass(REQUEST_UNKNOWN_RUN_MS);
  expect(
    screen.getByTestId("dashboard-request-bar-noPreview").textContent,
  ).toContain("No preview from agent Boot time yet");
});

it("a dropped activity stream stops holding the bar on working after the grace and two minutes, and an open chat answers first", async () => {
  const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
    now: DASHBOARD_NOW,
    shouldAdvanceTime: true,
  });
  const reportWorking = () => {
    noteAgentActivityConnectionStatus(DASHBOARD_HOST_ID, "open", null, null);
    __setHostAgentActivityStateForTests(
      DASHBOARD_HOST_ID,
      {
        [DASHBOARD_EPIC_ID]: {
          working: ["agent-boot"],
          turn: ["agent-boot"],
        },
      },
      "local",
      null,
    );
  };
  act(reportWorking);
  await sentRequest(task, { kind: "tab", tabId: "work" });
  await page.agentChanges((current) => current);
  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  await pass(REQUEST_UNKNOWN_RUN_MS + 5_000);
  expect(screen.getByTestId("dashboard-request-bar-working")).toBeDefined();

  act(() =>
    noteAgentActivityConnectionStatus(
      DASHBOARD_HOST_ID,
      "reconnecting",
      null,
      null,
    ),
  );
  await pass(REQUEST_ANSWER_GRACE_MS - 5_000);
  expect(screen.getByTestId("dashboard-request-bar-working")).toBeDefined();
  await pass(5_000);
  expect(
    screen.getByTestId("dashboard-request-bar-noPreview").textContent,
  ).toContain("No preview from agent Boot time yet");

  act(reportWorking);
  expect(screen.getByTestId("dashboard-request-bar-working")).toBeDefined();
  act(() => {
    holdChatSession({
      epicId: DASHBOARD_EPIC_ID,
      chatId: "agent-boot",
      hostId: DASHBOARD_HOST_ID,
      connectionStatus: "open",
      pendingApprovals: [],
    });
  });
  await pass(REQUEST_ANSWER_GRACE_MS);
  expect(
    screen.getByTestId("dashboard-request-bar-noPreview").textContent,
  ).toContain("No preview from agent Boot time yet");
});

describe("what the form sends", () => {
  it("starts from nothing, as it shows, once the tab to copy is removed", async () => {
    const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
    await page.user.click(screen.getByRole("button", { name: "New tab" }));
    await page.user.click(screen.getByTestId("dashboard-start-from"));
    await page.user.click(
      await screen.findByRole("menuitemradio", { name: "Copy of Usage" }),
    );
    task.personEdits([{ op: "removeTab", tabId: "usage" }]);
    await page.agentChanges((current) => current);
    await waitFor(() =>
      expect(screen.getByTestId("dashboard-start-from").textContent).toBe(
        "Start from: Empty",
      ),
    );

    await page.user.type(
      screen.getByRole("textbox", { name: "What the new tab should show" }),
      "Reviews",
    );
    await page.user.click(
      screen.getByRole("button", { name: "Continue in chat" }),
    );

    await waitFor(() =>
      expect(task.dashboard().requests.at(-1)?.about).toEqual({
        kind: "newTab",
        copyOf: null,
      }),
    );
  });

  it("takes no more words while the request is made, and keeps the focus", async () => {
    const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    const field = screen.getByRole("textbox", { name: "What should change" });
    await page.user.type(field, "Count reviews");
    const release = task.holdWrites();
    await page.user.keyboard("{Control>}{Enter}{/Control}");

    await page.user.keyboard(" apart");

    expect(field).toHaveProperty("value", "Count reviews");
    expect(document.activeElement).toBe(field);
    release();
    await waitFor(() =>
      expect(screen.queryByTestId("dashboard-change-form")).toBeNull(),
    );
  });

  it("stays about the same chart while the request is made", async () => {
    const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.click(
      screen.getByRole("button", { name: "Change Deliveries per day by kind" }),
    );
    await page.user.type(
      screen.getByRole("textbox", { name: "What should change" }),
      "Count reviews",
    );
    task.holdWrites();
    await page.user.keyboard("{Control>}{Enter}{/Control}");

    await page.user.click(
      screen.getByRole("button", { name: "Change the whole tab instead" }),
    );
    await page.user.click(
      screen.getByRole("button", { name: "Change Revised" }),
    );

    expect(
      within(screen.getByTestId("dashboard-change-form")).getByText(
        "Deliveries per day by kind",
      ),
    ).toBeDefined();
  });

  it("offers no other agent or start while the request is made, and can be cancelled", async () => {
    const { page, task } = await openWork(DASHBOARD_METHODS, () => undefined);
    await page.user.click(screen.getByRole("button", { name: "New tab" }));
    await page.user.type(
      screen.getByRole("textbox", { name: "What the new tab should show" }),
      "Reviews",
    );
    const release = task.holdWrites();
    await page.user.keyboard("{Control>}{Enter}{/Control}");

    for (const picker of ["dashboard-ask-agent", "dashboard-start-from"]) {
      await page.user.click(screen.getByTestId(picker));
      expect(screen.queryByRole("menu")).toBeNull();
    }

    await page.user.click(screen.getByRole("button", { name: "Cancel" }));
    release();
    await waitFor(() =>
      expect(task.request("request-1").state).toBe("cancelled"),
    );
  });
});

describe("a computer from before requests", () => {
  it("puts what should change about Work into the agent's chat as words", async () => {
    const { page, task } = await openWork("released", () => undefined);
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.click(
      screen.getByRole("button", { name: "Change Deliveries per day by kind" }),
    );

    await continueInChat(page, "Count reviews apart");

    const drafts = Object.values(useComposerDraftStore.getState().drafts);
    expect(drafts.map((draft) => draft?.content.content)).toEqual([
      [
        {
          type: "blockquote",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Task dashboard · Deliveries per day by kind (widget ID: firstDeliveries) · 7 days",
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Count reviews apart" }],
        },
      ],
    ]);
    expect(task.writes()).toEqual([]);
  });

  it("asks for no change to another tab, and keeps the words for Work", async () => {
    const { page } = await openWork("released", () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.type(
      screen.getByRole("textbox", { name: "What should change" }),
      "Count reviews apart",
    );

    await page.user.click(screen.getByRole("tab", { name: "Overview" }));

    expect(
      screen.queryByRole("button", { name: "Change dashboard" }),
    ).toBeNull();
    expect(screen.queryByTestId("dashboard-change-form")).toBeNull();
    await page.user.click(screen.getByRole("tab", { name: "Work" }));
    expect(
      screen.getByRole("textbox", { name: "What should change" }),
    ).toHaveProperty("value", "Count reviews apart");
  });

  it("closes on the first Escape while another tab hides the form", async () => {
    const { page } = await openWork("released", () => undefined);
    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    await page.user.click(screen.getByRole("tab", { name: "Overview" }));

    await page.user.keyboard("{Escape}");

    expect(page.onOpenChange.mock.calls).toEqual([[false]]);
  });
});

it("a chart's menu saves nothing while another change is saved", async () => {
  const { page, task } = await openWork(DASHBOARD_METHODS, (host) =>
    host.agentEdits(
      "agent-boot",
      [{ op: "renameTab", tabId: "work", title: "Results" }],
      [
        {
          action: "renamed",
          tabId: "work",
          tabTitle: "Results",
          widgetId: null,
          widgetTitle: null,
        },
      ],
    ),
  );
  const release = task.holdWrites();
  await page.user.click(await screen.findByRole("button", { name: "Undo" }));
  await page.user.click(
    screen.getByRole("button", { name: "Menu of Revised" }),
  );
  await page.user.click(
    screen.getByRole("menuitem", { name: "Move or resize" }),
  );
  await screen.findByRole("menuitem", { name: "Move earlier" });
  const off = () =>
    [
      ...screen.getAllByRole("menuitem"),
      ...screen.getAllByRole("menuitemradio"),
    ]
      .filter((entry) => entry.getAttribute("aria-disabled") === "true")
      .map((entry) => entry.textContent);

  expect(off()).toEqual([
    "Pin to Overview",
    "Hide",
    "Move earlier",
    "Move later",
    "Quarter width",
    "Half width",
    "Full width",
  ]);

  release();
  await waitFor(() => expect(off()).toEqual([]));
});

describe("a layout copied here from another task", () => {
  it("is announced as that, with one Undo, and never as an agent's work", async () => {
    const revised = BUILT_IN_TABS.flatMap((tab) => tab.effective).find(
      (widget) => widget.widgetId === "revised",
    );
    if (revised === undefined) throw new Error("Work has no such chart");
    const { page, task } = await openWork(DASHBOARD_METHODS, (host) =>
      host.layoutCopied(
        [
          {
            op: "putWidget",
            tabId: "work",
            widget: { ...revised, title: "Sent back" },
          },
          { op: "removeTab", tabId: "usage" },
        ],
        [
          {
            action: "changed",
            tabId: "work",
            tabTitle: "Work",
            widgetId: "revised",
            widgetTitle: "Sent back",
          },
          {
            action: "removed",
            tabId: "usage",
            tabTitle: "Usage",
            widgetId: null,
            widgetTitle: null,
          },
        ],
      ),
    );
    const notice = await screen.findByTestId("dashboard-change-notice");
    expect(within(notice).getByRole("paragraph").textContent).toBe(
      "A layout was copied here from another task.",
    );
    await page.user.click(
      screen.getByRole("button", { name: "Menu of Sent back" }),
    );
    expect(
      screen.getByText("Changed with a copied layout, Dec 21"),
    ).toBeDefined();
    await page.user.keyboard("{Escape}");

    await page.user.click(within(notice).getByRole("button", { name: "Undo" }));

    expect(await screen.findByRole("tab", { name: "Usage" })).toBeDefined();
    expect(task.writes()).toEqual(["undo"]);
  });

  it("holds the open task's draft guard while typing a dashboard note and releases on clear, cancel, or submit", async () => {
    const { page } = await openWork(DASHBOARD_METHODS, () => undefined);
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);

    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);

    const field = screen.getByRole("textbox", { name: "What should change" });
    await page.user.type(field, "Count reviews");
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(true);

    await page.user.clear(field);
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);

    await page.user.type(field, "Count reviews");
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(true);
    await page.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);

    await page.user.click(
      screen.getByRole("button", { name: "Change dashboard" }),
    );
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(true);
    await page.user.click(
      screen.getByRole("button", { name: "Continue in chat" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("dashboard-change-form")).toBeNull(),
    );
    expect(epicHoldsUnsavedDraft(DASHBOARD_EPIC_ID)).toBe(false);
  });
});
