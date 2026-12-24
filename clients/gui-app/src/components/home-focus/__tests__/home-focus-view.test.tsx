import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HomeFocusView } from "@/components/home-focus/home-focus-view";
import type {
  FocusAgentRow,
  FocusBackgroundRow,
  FocusBrowserRow,
  FocusModel,
  FocusPromptRow,
  FocusTaskRow,
} from "@/lib/home-focus/focus-model";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { buildFocusTasks, focusAgentKey } from "@/lib/home-focus/focus-tasks";
import {
  makeEpicAgentActivity,
  makeFocusAgentIdentity,
} from "@/lib/home-focus/__tests__/fixtures";
import { chatRecordsSlice } from "@/stores/epics/open-epic/projection-helpers";
import { THREAD_FAMILY_RECORDS } from "@/stores/epics/open-epic/test-support/thread-family-records";
import { ROW_CLASS } from "@/components/home-focus/home-focus-row-style";
import { DEFAULT_EPIC_NODE_ICON_COLORS } from "@/lib/artifacts/node-display";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  useAuthStore,
  type AuthStatus,
  type CloudVerdictLoss,
} from "@/stores/auth/auth-store";

const modelMock = vi.hoisted(() => ({ value: null as FocusModel | null }));
vi.mock("@/hooks/home-focus/use-focus-model", () => ({
  useFocusModel: () => modelMock.value,
}));

const actionsMock = vi.hoisted(() => ({
  openPrompt: vi.fn(),
  openAgent: vi.fn(),
  openTask: vi.fn(),
  openBackground: vi.fn(),
  openBrowser: vi.fn(),
  stopAgent: vi.fn(),
  stopManagedCommand: vi.fn(),
  stopping: new Set<string>(),
}));
vi.mock("@/hooks/home-focus/use-focus-actions", () => ({
  useFocusActions: () => actionsMock,
}));

vi.mock("@/components/home-focus/home-getting-started-section", () => ({
  HomeGettingStartedSection: () => null,
}));

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateMock,
}));

const tabNavigationMock = vi.hoisted(() => ({ navigateToTabIntent: vi.fn() }));
const newTaskMock = vi.hoisted(() => ({ startNewTask: vi.fn() }));
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: newTaskMock.startNewTask,
  }),
);
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: tabNavigationMock.navigateToTabIntent,
}));

const localHostMock = vi.hoisted(() => ({
  value: null as HostDirectoryEntry | null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => localHostMock.value,
}));

const hostDirectoryEntryMock = vi.hoisted(() => ({
  value: null as HostDirectoryEntry | null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => hostDirectoryEntryMock.value,
}));

/** The fleet this page sees, and which of it is active. A single unnamed host
 * is the default, which is the ungrouped page most cases here expect. */
const fleetMock = vi.hoisted(() => ({
  activeHostId: null as string | null,
  entries: [] as Array<{ hostId: string; label: string }>,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => fleetMock.activeHostId,
  useDerivedEffectiveHostId: () => fleetMock.activeHostId,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: fleetMock.entries }),
}));

/** The Getting started section reads the window's host through Query, so the
 * view renders under the app's query client and host runtime. */
function HostRuntime(props: { readonly children: ReactNode }): ReactNode {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeTestProvider>{props.children}</HostRuntimeTestProvider>
    </QueryClientProvider>
  );
}

let idSeq = 0;
function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

function activationRow(
  overrides: Partial<MergedNotificationRow>,
): MergedNotificationRow {
  const feedId = overrides.feedId ?? nextId("activation");
  return {
    feedId,
    source: "host",
    sourceId: feedId,
    createdAt: Date.now(),
    readAt: null,
    title: "Approve: run bun test",
    body: "The agent wants to run a command.",
    payload: null,
    hostKind: "approval.requested",
    appLocalKind: null,
    globalEntry: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: null,
    originHostId: null,
    category: "task",
    ...overrides,
  };
}

function promptRow(overrides: Partial<FocusPromptRow>): FocusPromptRow {
  const key = overrides.key ?? nextId("prompt");
  return {
    key,
    kind: "approval",
    epicId: "epic-1",
    chatId: "chat-1",
    taskTitle: "Task title",
    title: "Approve: run bun test",
    body: "The agent wants to run a command.",
    createdAt: Date.now(),
    originHostId: null,
    browserTabTitle: null,
    activation: activationRow({ feedId: key }),
    ...overrides,
  };
}

// `title` defaults to `null` on purpose: that is what a cold epic reports, and
// a fixture defaulting to the literal string "agent" would make the row's
// `?? "agent"` fallback untestable by accident.
function agentRow(overrides: Partial<FocusAgentRow>): FocusAgentRow {
  return {
    agentId: overrides.agentId ?? nextId("agent"),
    title: null,
    surface: "chat",
    tier: "turn",
    parentId: null,
    hostId: null,
    hostUnattributed: false,
    stoppable: true,
    ...overrides,
  };
}

function taskRow(overrides: Partial<FocusTaskRow>): FocusTaskRow {
  return {
    epicId: overrides.epicId ?? nextId("epic"),
    taskTitle: "Task title",
    mountedHere: true,
    agents: [agentRow({})],
    needsYou: false,
    stoppable: true,
    ...overrides,
  };
}

function backgroundRow(
  overrides: Partial<FocusBackgroundRow>,
): FocusBackgroundRow {
  const key = overrides.key ?? nextId("background");
  return {
    key,
    epicId: "epic-1",
    chatId: "chat-1",
    taskTitle: "Task title",
    chatTitle: "Chat title",
    hostId: "host-local",
    chatHostId: "host-local",
    label: "dev server",
    kind: "managed-command",
    itemKind: null,
    startedAtMs: Date.now(),
    stoppable: true,
    ...overrides,
  };
}

function browserRow(overrides: Partial<FocusBrowserRow>): FocusBrowserRow {
  const tabId = overrides.tabId ?? nextId("tab");
  return {
    key: overrides.key ?? `host-local\u001fsession-1\u001f${tabId}`,
    epicId: "epic-1",
    taskTitle: "Storefront",
    hostId: "host-local",
    sessionId: "session-1",
    tabId,
    title: "Checkout",
    urlHost: "shop.example.com",
    url: "https://shop.example.com/checkout",
    status: "live",
    drivenByChatId: null,
    drivenByAgentName: null,
    ...overrides,
  };
}

function model(overrides: Partial<FocusModel>): FocusModel {
  return {
    prompts: [],
    tasks: [],
    background: [],
    browsers: [],
    coverage: {
      activity: "live",
      degradedHosts: [],
      notifications: "cloud",
      backgroundIsMountedOnly: true,
      browsersAreMountedOnly: true,
    },
    ...overrides,
  };
}

function projectedThreadFamilyTask(
  activeIds: readonly string[],
  turnIds: readonly string[],
): FocusTaskRow {
  const chats = chatRecordsSlice(THREAD_FAMILY_RECORDS, null, null);
  const agentIdentities = new Map(
    activeIds.map((chatId) => {
      const chat = chats.byId[chatId];
      return [
        focusAgentKey("epic-thread-family", chatId),
        makeFocusAgentIdentity({
          title: chat.title,
          parentId: chat.parentId,
          hostId: chat.hostId,
        }),
      ] as const;
    }),
  );
  const [task] = buildFocusTasks(
    {
      byEpic: new Map([
        ["epic-thread-family", makeEpicAgentActivity(activeIds, turnIds)],
      ]),
      taskTitles: new Map<string, string>(),
      mountedEpicIds: new Set(["epic-thread-family"]),
      agentIdentities,
      activityHostIds: new Map<string, string>(),
      indicatorEpics: {},
      promptEpicIds: new Set<string>(),
      coldEpicHostIds: new Map<string, string>(),
      activeHostId: "test-host",
      reachableHostIds: new Set(["test-host"]),
    },
    [],
  );
  return task;
}

/** The element a row's tooltip is anchored to: `FocusStopButton` wraps its
 * button in a span, because a disabled button fires no pointer events of its
 * own. */
function tooltipTriggerOf(control: HTMLElement): HTMLElement {
  const trigger = control.parentElement;
  if (trigger === null) throw new Error("control has no tooltip trigger");
  return trigger;
}

function hostEntry(overrides: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: overrides.hostId ?? nextId("host"),
    label: "Host",
    kind: "local",
    websocketUrl: null,
    version: null,
    transportDialability: "dialable",
    ...overrides,
  };
}

/** Snapshot taken before any test mutates the store, so `beforeEach` can put it
 * back to its untouched default rather than guessing at one. */
const AUTH_INITIAL_STATE = useAuthStore.getState();

beforeEach(() => {
  useAuthStore.setState(AUTH_INITIAL_STATE);
  actionsMock.openPrompt.mockReset();
  actionsMock.openAgent.mockReset();
  actionsMock.openTask.mockReset();
  actionsMock.openBrowser.mockReset();
  actionsMock.openBackground.mockReset();
  actionsMock.stopAgent.mockReset();
  actionsMock.stopManagedCommand.mockReset();
  actionsMock.stopping.clear();
  navigateMock.mockReset();
  tabNavigationMock.navigateToTabIntent.mockReset();
  newTaskMock.startNewTask.mockReset();
  localHostMock.value = null;
  hostDirectoryEntryMock.value = null;
  modelMock.value = null;
  fleetMock.activeHostId = null;
  fleetMock.entries = [];
  useSettingsStore.setState({
    artifactIconColorMode: "byType",
    artifactIconColors: DEFAULT_EPIC_NODE_ICON_COLORS,
  });
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

/** Every task group row on the page, in document order. */
function taskGroups(): HTMLElement[] {
  return screen.queryAllByTestId("home-focus-task-group");
}

/**
 * Opens every task row that has anything under it.
 *
 * The page starts fully COLLAPSED - there is no count-based expand-all any
 * more - so a test about what hangs under a task has to get there first. The
 * disclosure suites below deliberately do not call this: the closed state is
 * what they are asserting.
 */
function openEveryTask(): void {
  for (const twisty of screen.queryAllByTestId(
    "home-focus-task-group-disclosure",
  )) {
    if (twisty.hasAttribute("disabled")) continue;
    if (twisty.getAttribute("aria-expanded") === "true") continue;
    fireEvent.click(twisty);
  }
}

function taskGroup(epicId: string): HTMLElement {
  const found = taskGroups().find(
    (element) => element.getAttribute("data-epic-id") === epicId,
  );
  if (found === undefined) throw new Error(`no group for ${epicId}`);
  return found;
}

/** One chat row's `<li>`, which owns both the row itself and its level-2 list. */
function chatRow(group: HTMLElement, agentId: string): HTMLElement {
  const found = within(group)
    .queryAllByTestId("home-focus-task-group-chat")
    .find((element) => element.getAttribute("data-agent-id") === agentId);
  if (found === undefined) throw new Error(`no chat row for ${agentId}`);
  return found;
}

function sectionOf(name: "needs-you" | "running" | "waiting"): HTMLElement {
  return screen.getByTestId(`home-focus-section-${name}`);
}

function headingOf(name: "needs-you" | "running" | "waiting"): string {
  return screen.getByTestId(`home-focus-section-${name}-heading`).textContent;
}

describe("<HomeFocusView /> section presence", () => {
  it("splits the tasks into Needs you and Running", () => {
    modelMock.value = model({
      tasks: [
        taskRow({ epicId: "epic-waiting", needsYou: true }),
        taskRow({ epicId: "epic-busy" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      within(sectionOf("needs-you"))
        .getAllByTestId("home-focus-task-group")
        .map((element) => element.getAttribute("data-epic-id")),
    ).toEqual(["epic-waiting"]);
    expect(
      within(sectionOf("running"))
        .getAllByTestId("home-focus-task-group")
        .map((element) => element.getAttribute("data-epic-id")),
    ).toEqual(["epic-busy"]);
  });

  // The page used to carry a flat prompt list above a task list that named the
  // same task again, so a task waiting on an approval appeared twice.
  it("draws no flat prompt list, and puts the waiting task in Needs you once", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1" })],
      prompts: [promptRow({ epicId: "epic-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-section-prompts")).toBeNull();
    expect(taskGroups()).toHaveLength(1);
    expect(screen.queryByTestId("home-focus-section-running")).toBeNull();
    expect(headingOf("needs-you")).toBe("Needs you · 1");
  });

  it("omits a section with nothing in it", () => {
    modelMock.value = model({ tasks: [taskRow({})] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-section-needs-you")).toBeNull();
    expect(screen.getByTestId("home-focus-section-running")).toBeDefined();
  });

  it("renders only the empty state when there is nothing at all", () => {
    modelMock.value = model({});
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-empty")).toBeDefined();
    expect(taskGroups()).toHaveLength(0);
    expect(screen.queryByTestId("home-focus-summary")).toBeNull();
  });

  // The flat list is gone, so "the model has prompts" no longer implies "the
  // page has rows": a prompt reaches the page through the task it names.
  it("is not empty when a prompt names no task at all", () => {
    modelMock.value = model({
      prompts: [promptRow({ epicId: null, taskTitle: null })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-empty")).toBeNull();
    expect(screen.getAllByTestId("home-focus-prompt-row")).toHaveLength(1);
  });
});

describe("<HomeFocusView /> section headings", () => {
  it("names each heading by count alone", () => {
    modelMock.value = model({
      tasks: [
        taskRow({ epicId: "epic-a", needsYou: true }),
        taskRow({ epicId: "epic-b" }),
        taskRow({ epicId: "epic-c" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(headingOf("needs-you")).toBe("Needs you · 1");
    expect(headingOf("running")).toBe("Running tasks · 2");
  });

  it("keeps every caption out of the heading and on its own line", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-a" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(headingOf("running")).toBe("Running tasks · 1");
    expect(
      screen
        .getAllByTestId("home-focus-section-running-caption")
        .map((element) => element.textContent),
    ).toEqual(["Background shown for tasks open in this window"]);
  });

  // Two independent limits bind this section - how far the notification feed
  // reaches, and how far the window-local background plane does - so they get
  // a line each rather than being run together.
  it("states the feed's reach under Needs you when notifications are local", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-a", needsYou: true })],
      coverage: {
        activity: "live",
        degradedHosts: [],
        notifications: "local",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-section-needs-you-caption")
        .map((element) => element.textContent),
    ).toEqual([
      "this host only",
      "Background shown for tasks open in this window",
    ]);
  });

  it("omits the feed caption when the notifications are the cloud feed", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-a", needsYou: true })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-section-needs-you-caption")
        .map((element) => element.textContent),
    ).toEqual(["Background shown for tasks open in this window"]);
  });
});

describe("<HomeFocusView /> summary line", () => {
  it("reads the two sections it draws, counting their top-level rows", () => {
    modelMock.value = model({
      tasks: [
        taskRow({ epicId: "epic-a", needsYou: true }),
        taskRow({ epicId: "epic-b" }),
        taskRow({ epicId: "epic-c" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-summary-segment")
        .map((element) => element.textContent),
    ).toEqual(["1 need you", "2 running"]);
  });

  it("leaves one section's count to its heading", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-a" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(headingOf("running")).toBe("Running tasks · 1");
    expect(screen.queryByTestId("home-focus-summary")).toBeNull();
  });

  it("points each segment at a section that is actually mounted", () => {
    modelMock.value = model({
      tasks: [
        taskRow({ epicId: "epic-a", needsYou: true }),
        taskRow({ epicId: "epic-b" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    for (const segment of screen.getAllByTestId("home-focus-summary-segment")) {
      const target = segment.getAttribute("data-target");
      expect(target).not.toBeNull();
      expect(document.getElementById(target ?? "")).not.toBeNull();
    }
  });

  it("counts an unplaced prompt in the Needs you segment", () => {
    modelMock.value = model({
      tasks: [
        taskRow({ epicId: "epic-a", needsYou: true }),
        taskRow({ epicId: "epic-b" }),
      ],
      prompts: [promptRow({ epicId: null, taskTitle: null })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-summary-segment")
        .map((element) => element.textContent),
    ).toEqual(["2 need you", "1 running"]);
    expect(headingOf("needs-you")).toBe("Needs you · 2");
  });
});

describe("<HomeFocusView /> nesting inside a task", () => {
  it("puts a job under the chat running it, with no `in <chat>` context", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          taskTitle: "General Conversation History",
          agents: [
            agentRow({
              agentId: "chat-1",
              title: "Greeting and Introduction",
              tier: "background",
            }),
          ],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Greeting and Introduction",
          label: "10min heartbeat",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const chat = chatRow(taskGroup("epic-1"), "chat-1");
    const job = within(chat).getByTestId("home-focus-task-group-job");
    expect(within(job).getByTestId("home-focus-row-name").textContent).toBe(
      "10min heartbeat",
    );
    // The row above says the chat, so the row does not have to.
    expect(within(job).queryByTestId("home-focus-row-context")).toBeNull();
    expect(job.parentElement).toBe(
      within(chat).getByTestId("home-focus-task-group-chat-body"),
    );
  });

  // The chat is the parent row rather than hidden. The rule this replaced
  // dropped it, so the job row had to name it, and the page read as a monitor
  // name followed by the conversation it was in.
  it("lists an idle chat that only hosts a job as the parent row", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({
              agentId: "chat-1",
              title: "Greeting and Introduction",
              tier: "background",
            }),
          ],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const chat = chatRow(taskGroup("epic-1"), "chat-1");
    const row = within(chat).getByTestId("home-focus-task-group-agent");
    expect(within(row).getByTestId("home-focus-row-name").textContent).toBe(
      "Greeting and Introduction",
    );
    expect(
      within(row)
        .getByTestId("home-focus-row-status")
        .getAttribute("data-state"),
    ).toBe("background");
    expect(
      within(chat).getAllByTestId("home-focus-task-group-job"),
    ).toHaveLength(1);
    // There is no Background section for it to appear in a second time.
    expect(screen.queryByTestId("home-focus-section-background")).toBeNull();
  });

  it("keeps a job whose chat is not a row here at task level, naming its chat", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-gone",
          chatTitle: "Old chat",
          label: "dev server",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-1");
    const body = within(group).getByTestId("home-focus-task-group-body");
    const job = within(body).getByTestId("home-focus-task-group-job");
    expect(job.parentElement).toBe(body);
    expect(within(job).getByTestId("home-focus-row-context").textContent).toBe(
      "·in Old chat",
    );
  });

  it("puts a driven tab under its chat and an undriven one under the task", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "Reviewer" })],
        }),
      ],
      browsers: [
        browserRow({
          epicId: "epic-1",
          tabId: "driven",
          title: "Checkout",
          drivenByChatId: "chat-1",
          drivenByAgentName: "Reviewer",
        }),
        browserRow({ epicId: "epic-1", tabId: "loose", title: "Docs" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-1");
    const chat = chatRow(group, "chat-1");
    expect(
      within(chat)
        .getAllByTestId("home-focus-task-group-browser")
        .map(
          (element) =>
            within(element).getByTestId("home-focus-row-name").textContent,
        ),
    ).toEqual(["Checkout"]);

    const body = within(group).getByTestId("home-focus-task-group-body");
    const loose = within(body)
      .getAllByTestId("home-focus-task-group-browser")
      .filter((element) => element.parentElement === body);
    expect(
      within(loose[0]).getByTestId("home-focus-row-name").textContent,
    ).toBe("Docs");
  });

  it("puts a prompt under the chat it was raised in", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      prompts: [promptRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const chat = chatRow(taskGroup("epic-1"), "chat-1");
    const prompt = within(chat).getByTestId("home-focus-prompt-row");
    expect(within(prompt).getByTestId("home-focus-row-name").textContent).toBe(
      "Approve: run bun test — The agent wants to run a command.",
    );
    expect(
      within(prompt)
        .getByTestId("home-focus-row-status")
        .getAttribute("data-state"),
    ).toBe("needs-you");
    // The task is the row two levels up; repeating it is the concatenation
    // this design removes.
    expect(within(prompt).queryByTestId("home-focus-row-context")).toBeNull();
  });

  // A browser hand-off names a session and a tab and never a conversation.
  it("puts a browser prompt under the task, naming the tab it is about", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      prompts: [
        promptRow({
          epicId: "epic-1",
          chatId: null,
          kind: "browser",
          title: "Needs you in the browser",
          body: "",
          browserTabTitle: "Checkout",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-1");
    const body = within(group).getByTestId("home-focus-task-group-body");
    const prompt = within(body).getByTestId("home-focus-prompt-row");
    expect(prompt.parentElement).toBe(body);
    expect(
      within(prompt).getByTestId("home-focus-row-context").textContent,
    ).toBe("·Checkout");
    expect(
      within(chatRow(group, "chat-1")).queryByTestId("home-focus-prompt-row"),
    ).toBeNull();
  });

  it("opens the chat from a nested prompt's body", () => {
    const row = promptRow({ epicId: "epic-1", chatId: "chat-1" });
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      prompts: [row],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-prompt-open-body"));
    expect(actionsMock.openPrompt).toHaveBeenCalledWith(row);
  });

  it("opens the task, the chat and the job from their own rows", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-task-group-open-body"));
    expect(actionsMock.openTask).toHaveBeenCalledWith("epic-1");

    fireEvent.click(screen.getByTestId("home-focus-task-group-agent-body"));
    // `agentRow`'s default `hostId: null` - the row carries no host here.
    expect(actionsMock.openAgent).toHaveBeenCalledWith(
      "epic-1",
      "chat-1",
      null,
    );

    fireEvent.click(screen.getByTestId("home-focus-task-group-job-body"));
    expect(actionsMock.openBackground).toHaveBeenCalledTimes(1);
  });

  it("opens the agent's row with its OWN host when the row names one", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", hostId: "host-a" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-task-group-agent-body"));
    expect(actionsMock.openAgent).toHaveBeenCalledWith(
      "epic-1",
      "chat-1",
      "host-a",
    );
  });

  it("names the agent that started a chat instead of indenting it again", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "root", title: "impl" }),
            agentRow({ agentId: "child", title: "reviewer", parentId: "root" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-1");
    const child = chatRow(group, "child");
    expect(
      within(child).getByTestId("home-focus-task-group-agent-via").textContent,
    ).toBe("via impl");
    // Still a sibling of its parent: the indent under a chat is its own work's.
    expect(child.parentElement).toBe(
      within(group).getByTestId("home-focus-task-group-body"),
    );
  });
});

describe("<HomeFocusView /> stop controls", () => {
  it("stops one chat's agent from the chat row, cascading, on its own host", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", hostId: "host-a" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-agent-stop"));
    expect(actionsMock.stopAgent).toHaveBeenCalledWith({
      epicId: "epic-1",
      agentId: "chat-1",
      hostId: "host-a",
      cascade: true,
    });
  });

  // The conversation is not what is running - the monitor beneath
  // it is, and that row carries its own Stop.
  it("gives an idle chat that only hosts jobs no Stop of its own", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "Host", tier: "background" }),
          ],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const chat = chatRow(taskGroup("epic-1"), "chat-1");
    const row = within(chat).getByTestId("home-focus-task-group-agent");
    expect(within(row).queryByTestId("home-focus-agent-stop")).toBeNull();
    // The track is still reserved, or the status column above it moves.
    expect(within(row).getByTestId("home-focus-row-actions")).toBeDefined();
    expect(
      within(chat).getAllByTestId("home-focus-background-stop"),
    ).toHaveLength(1);
  });

  // A background-tier chat with NO job row here is a run this window has no
  // durable row for - hiding its stop would leave no way to end it.
  it("keeps the Stop on a background-tier chat with no job beneath it", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "Host", tier: "background" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(screen.getByTestId("home-focus-agent-stop")).toBeDefined();
  });

  it("disables a chat's Stop with a reason when it cannot be routed", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", stoppable: false }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const stop = screen.getByTestId("home-focus-agent-stop");
    expect(stop.hasAttribute("disabled")).toBe(true);
    expect(stop.getAttribute("aria-label")).toContain("Runs on another device");
    expect(tooltipTriggerOf(stop)).toBeDefined();
  });

  it("disables a chat's Stop while that stop is in flight", () => {
    actionsMock.stopping.add("chat-1");
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(
      screen.getByTestId("home-focus-agent-stop").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("stops a job from its own row", () => {
    const job = backgroundRow({ epicId: "epic-1", chatId: "chat-1" });
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [job],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-background-stop"));
    expect(actionsMock.stopManagedCommand).toHaveBeenCalledWith(job);
  });

  // A background item's stop is a warm-session action, so it exists in the
  // job's own chat and nowhere else - including here.
  it("sends a background item's disabled stop to the chat rather than another device", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-1",
          kind: "background-item",
          itemKind: "monitor",
          stoppable: false,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const stop = screen.getByTestId("home-focus-background-stop");
    expect(stop.hasAttribute("disabled")).toBe(true);
    expect(stop.getAttribute("aria-label")).toContain(
      "Open the conversation to stop this",
    );
  });

  it("stops a single-agent task directly from the task row", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "only", title: "impl", hostId: "host-a" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-task-stop"));
    expect(actionsMock.stopAgent).toHaveBeenCalledWith({
      epicId: "epic-1",
      agentId: "only",
      hostId: "host-a",
      cascade: true,
    });
  });

  it("stops only the roots once, behind a confirmation that lists every agent", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "root", title: "impl" }),
            agentRow({ agentId: "child", title: "reviewer", parentId: "root" }),
            agentRow({ agentId: "other", title: "docs" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-task-stop-all"));
    expect(
      within(screen.getByTestId("home-focus-stop-all-list")).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(3);

    fireEvent.click(screen.getByTestId("home-focus-stop-all-confirm"));
    expect(
      actionsMock.stopAgent.mock.calls.map(
        (call: ReadonlyArray<{ agentId: string }>) => call[0].agentId,
      ),
    ).toEqual(["root", "other"]);
  });

  it.each([
    { activeIds: ["X", "Y"], expectedStops: ["X", "Y"] },
    { activeIds: ["B", "Y"], expectedStops: ["B"] },
  ])(
    "stops the active roots for B → X → Y when active chats are $activeIds",
    ({ activeIds, expectedStops }) => {
      modelMock.value = model({
        tasks: [projectedThreadFamilyTask(activeIds, activeIds)],
      });
      render(<HomeFocusView />, { wrapper: HostRuntime });

      fireEvent.click(screen.getByTestId("home-focus-task-stop-all"));
      fireEvent.click(screen.getByTestId("home-focus-stop-all-confirm"));

      expect(
        actionsMock.stopAgent.mock.calls.map(
          (call: ReadonlyArray<{ agentId: string }>) => call[0].agentId,
        ),
      ).toEqual(expectedStops);
    },
  );

  it("cancels the stop-all dialog without calling anything", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "a", title: "impl" }),
            agentRow({ agentId: "b", title: "docs" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-task-stop-all"));
    fireEvent.click(screen.getByTestId("home-focus-stop-all-cancel"));
    expect(screen.queryByTestId("home-focus-stop-all-dialog")).toBeNull();
    expect(actionsMock.stopAgent).not.toHaveBeenCalled();
  });

  it("leaves no stop on a browser row, and still reserves the track", () => {
    modelMock.value = model({
      browsers: [browserRow({ epicId: "epic-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const browser = screen.getByTestId("home-focus-task-group-browser");
    expect(
      within(browser).getByTestId("home-focus-row-actions").textContent,
    ).toBe("");
  });
});

describe("<HomeFocusView /> task row badges", () => {
  it("counts prompts, mid-turn agents, jobs and pages over the whole subtree", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", tier: "turn" }),
            agentRow({ agentId: "chat-2", title: "host", tier: "background" }),
          ],
        }),
      ],
      prompts: [promptRow({ epicId: "epic-1", chatId: "chat-1" })],
      background: [
        backgroundRow({ key: "j1", epicId: "epic-1", chatId: "chat-2" }),
        backgroundRow({ key: "j2", epicId: "epic-1", chatId: "chat-unknown" }),
      ],
      browsers: [browserRow({ epicId: "epic-1", tabId: "t1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const group = taskGroup("epic-1");
    expect(
      within(group).getByTestId("home-focus-task-group-needs").textContent,
    ).toBe("1 need you");
    expect(
      within(group).getByTestId("home-focus-task-group-active").textContent,
    ).toBe("1 active");
    // One job under a chat and one at task level: the badge counts both.
    expect(
      within(group).getByTestId("home-focus-task-group-jobs").textContent,
    ).toBe("2 bg");
    expect(
      within(group).getByTestId("home-focus-task-group-browsers").textContent,
    ).toBe("1 browser");
  });

  it("omits the needs-you badge for a task whose indicator alone says so", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1", needsYou: true })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const group = taskGroup("epic-1");
    expect(
      within(group).queryByTestId("home-focus-task-group-needs"),
    ).toBeNull();
    expect(
      within(group).getByTestId("home-focus-task-attention"),
    ).toBeDefined();
  });

  it("omits the active badge for a task that is here on its jobs alone", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "host", tier: "background" }),
          ],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const group = taskGroup("epic-1");
    expect(
      within(group).queryByTestId("home-focus-task-group-active"),
    ).toBeNull();
    expect(
      within(group).getByTestId("home-focus-task-group-jobs").textContent,
    ).toBe("1 bg");
  });

  // `mountedHere` is the wider question, and a "0 bg" read off it would claim
  // a task has nothing running when the truth is this window cannot tell.
  it("omits the bg badge for a mounted task with no warm chat in this window", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1", mountedHere: true })],
      background: [backgroundRow({ epicId: "epic-other" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      within(taskGroup("epic-1")).queryByTestId("home-focus-task-group-jobs"),
    ).toBeNull();
  });

  it("omits the browsers badge at zero", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-1" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      within(taskGroup("epic-1")).queryByTestId(
        "home-focus-task-group-browsers",
      ),
    ).toBeNull();
  });
});

describe("<HomeFocusView /> a cold task", () => {
  function coldTask(overrides: Partial<FocusModel>): void {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-cold",
          taskTitle: "Docs sweep",
          mountedHere: false,
          agents: [
            agentRow({ agentId: "a", title: null, surface: null }),
            agentRow({ agentId: "b", title: null, surface: null }),
          ],
        }),
      ],
      ...overrides,
    });
  }

  // A cold task is ONE row. Its agents have ids and tiers but no names, and a
  // column of rows all called `Agent` said nothing the summary does not - so
  // there is nothing to disclose, the twisty takes the `invisible` branch, and
  // the summary plus `Stop all` are the row's whole account of the task.
  it("renders as one row: no twisty, no chat rows, a summary and Stop all", () => {
    coldTask({});
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-cold");
    const twisty = within(group).getByTestId(
      "home-focus-task-group-disclosure",
    );
    expect(twisty.className).toContain("invisible");
    expect(twisty.hasAttribute("disabled")).toBe(true);
    expect(twisty.getAttribute("aria-expanded")).toBe("false");
    expect(
      within(group).queryByTestId("home-focus-task-group-body"),
    ).toBeNull();
    expect(
      within(group).queryAllByTestId("home-focus-task-group-chat"),
    ).toHaveLength(0);
    expect(within(group).queryByText("Agent")).toBeNull();
    expect(
      within(group).getByTestId("home-focus-cold-agents").textContent,
    ).toBe("2 agentsrunning · not open in this window");
    expect(within(group).getByTestId("home-focus-task-stop-all")).toBeDefined();
  });

  it("says `background` on the summary when none of its agents is mid-turn", () => {
    coldTask({
      tasks: [
        taskRow({
          epicId: "epic-cold",
          mountedHere: false,
          agents: [
            agentRow({
              agentId: "a",
              title: null,
              surface: null,
              tier: "background",
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      within(taskGroup("epic-cold")).getByTestId("home-focus-cold-agents")
        .textContent,
    ).toBe("1 agentbackground · not open in this window");
  });

  // Said once, on the one row there is.
  it("says `not open in this window` exactly once", () => {
    coldTask({});
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(screen.getAllByText(/not open in this window/)).toHaveLength(1);
  });

  // The rule is about MOUNTING, not about names: the same nameless agents in a
  // mounted task still nest, under the `Agent` placeholder, and the row keeps
  // the dashed "surface unknown" glyph rather than a borrowed one.
  it("still nests a mounted task's agents, even nameless ones", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-warm",
          mountedHere: true,
          agents: [
            agentRow({ agentId: "a", title: null, surface: null }),
            agentRow({ agentId: "b", title: null, surface: null }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const group = taskGroup("epic-warm");
    const twisty = within(group).getByTestId(
      "home-focus-task-group-disclosure",
    );
    expect(twisty.className).not.toContain("invisible");
    expect(twisty.hasAttribute("disabled")).toBe(false);
    // Still collapsed until asked - no auto-expand.
    expect(twisty.getAttribute("aria-expanded")).toBe("false");
    openEveryTask();
    expect(
      within(group)
        .getAllByTestId("home-focus-task-group-chat")
        .map((element) => element.getAttribute("data-agent-id")),
    ).toEqual(["a", "b"]);
    const row = chatRow(group, "a");
    expect(within(row).getByTestId("home-focus-row-name").textContent).toBe(
      "Agent",
    );
    expect(
      within(row)
        .getByTestId("home-focus-agent-glyph")
        .getAttribute("data-surface"),
    ).toBe("unknown");
    expect(within(group).queryByTestId("home-focus-cold-agents")).toBeNull();
  });

  it("stops every cold root from the summary row, cascading, on its own host", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-cold",
          taskTitle: "Docs sweep",
          mountedHere: false,
          agents: [
            agentRow({ agentId: "a", title: null, surface: null }),
            agentRow({
              agentId: "b",
              title: null,
              surface: null,
              hostId: "host-remote",
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(
      within(taskGroup("epic-cold")).getByTestId("home-focus-task-stop-all"),
    );
    // The confirmation is where the agents ARE named, since the row does not.
    const listed = within(
      screen.getByTestId("home-focus-stop-all-list"),
    ).getAllByRole("listitem");
    expect(listed.map((item) => item.textContent)).toEqual([
      "Agentrunning",
      "Agentrunning",
    ]);
    fireEvent.click(screen.getByTestId("home-focus-stop-all-confirm"));
    expect(
      actionsMock.stopAgent.mock.calls.map(
        (call: ReadonlyArray<unknown>) => call[0],
      ),
    ).toEqual([
      { epicId: "epic-cold", agentId: "a", hostId: null, cascade: true },
      {
        epicId: "epic-cold",
        agentId: "b",
        hostId: "host-remote",
        cascade: true,
      },
    ]);
  });

  it("disables Stop all when the cold task cannot be routed", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-cold",
          mountedHere: false,
          stoppable: false,
          agents: [
            agentRow({ agentId: "a", title: null, surface: null }),
            agentRow({
              agentId: "b",
              title: null,
              surface: null,
              stoppable: false,
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const stop = within(taskGroup("epic-cold")).getByTestId(
      "home-focus-task-stop-all",
    );
    expect(stop.hasAttribute("disabled")).toBe(true);
    expect(stop.getAttribute("aria-label")).toContain("Runs on another device");
  });

  // The window-local planes can in principle still name a cold task, and with
  // no chat row to hang under, every such row sits at task level and keeps
  // its `· in <chat>` - even the one whose chat id the summary counts.
  it("hangs any job it can see off the task, chat named, and gets a twisty for it", () => {
    coldTask({
      background: [
        backgroundRow({
          epicId: "epic-cold",
          chatId: "a",
          chatTitle: "Warm chat",
          label: "watch tests",
        }),
        backgroundRow({
          epicId: "epic-cold",
          chatId: "chat-gone",
          chatTitle: "Another chat",
          label: "watch docs",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-cold");
    expect(
      within(group).queryAllByTestId("home-focus-task-group-chat"),
    ).toHaveLength(0);
    const jobs = within(group).getAllByTestId("home-focus-task-group-job");
    expect(
      jobs.map(
        (job) => within(job).getByTestId("home-focus-row-context").textContent,
      ),
    ).toEqual(["·in Warm chat", "·in Another chat"]);
  });

  it("shows the attention glyph and nests no prompt when only the indicator says so", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-cold",
          mountedHere: false,
          needsYou: true,
          agents: [agentRow({ title: null, surface: null })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const group = taskGroup("epic-cold");
    expect(
      within(group).getByTestId("home-focus-task-attention"),
    ).toBeDefined();
    expect(within(group).queryByTestId("home-focus-prompt-row")).toBeNull();
    expect(
      within(sectionOf("needs-you")).getAllByTestId("home-focus-task-group"),
    ).toHaveLength(1);
  });

  it("opens from its summary row", () => {
    coldTask({});
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-task-group-open-body"));
    expect(actionsMock.openTask).toHaveBeenCalledWith("epic-cold");
  });
});

describe("<HomeFocusView /> unplaced prompts", () => {
  // The header bell counts prompts, so a prompt no group can carry would leave
  // a bell reading `1` over a page showing nothing.
  it("lists a prompt that names no task under Needs you, after the tasks", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-a", needsYou: true })],
      prompts: [promptRow({ epicId: null, taskTitle: null })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const section = sectionOf("needs-you");
    expect(
      within(section).getAllByTestId("home-focus-task-group"),
    ).toHaveLength(1);
    expect(
      within(section).getAllByTestId("home-focus-prompt-row"),
    ).toHaveLength(1);
  });

  it("gives such a prompt its task name back when it has one", () => {
    // An epic with a pending prompt and no running agent, warm chat or page:
    // nothing mints a group for it, and the row still has to say where it is.
    modelMock.value = model({
      tasks: [],
      prompts: [promptRow({ epicId: "epic-gone", taskTitle: "Payments" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-row-context").textContent).toBe(
      "·in Payments",
    );
  });
});

describe("<HomeFocusView /> disclosure", () => {
  function tasks(count: number): ReadonlyArray<FocusTaskRow> {
    return Array.from({ length: count }, (_unused, index) =>
      taskRow({
        epicId: `epic-${String(index)}`,
        agents: [agentRow({ agentId: `chat-${String(index)}`, title: "impl" })],
      }),
    );
  }

  function expandedFlags(): ReadonlyArray<string | null> {
    return screen
      .getAllByTestId("home-focus-task-group-disclosure")
      .map((element) => element.getAttribute("aria-expanded"));
  }

  // Replaces the old count-based default outright. A page whose rows open
  // themselves below some threshold reads one way on a quiet morning and
  // another way beside four other tasks, and the user asked for neither.
  it("starts a lone task collapsed", () => {
    modelMock.value = model({ tasks: tasks(1) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(expandedFlags()).toEqual(["false"]);
  });

  it("starts two tasks collapsed", () => {
    modelMock.value = model({ tasks: tasks(2) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(expandedFlags()).toEqual(["false", "false"]);
  });

  it("starts five tasks collapsed too", () => {
    modelMock.value = model({ tasks: tasks(5) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(expandedFlags()).toEqual([
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
  });

  // Both sections, since the default is per row rather than per page and a
  // section split cannot change it.
  it("starts collapsed in Needs you as well as Running", () => {
    modelMock.value = model({
      tasks: [
        ...tasks(2).map((task) => ({ ...task, needsYou: true })),
        ...tasks(2).map((task) => ({
          ...task,
          epicId: `${task.epicId}-running`,
        })),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(expandedFlags()).toEqual(["false", "false", "false", "false"]);
  });

  it("toggles one row without touching its neighbours, and without opening the task", () => {
    modelMock.value = model({ tasks: tasks(2) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const twisties = screen.getAllByTestId("home-focus-task-group-disclosure");
    fireEvent.click(twisties[0]);
    expect(twisties[0].getAttribute("aria-expanded")).toBe("true");
    expect(twisties[1].getAttribute("aria-expanded")).toBe("false");
    expect(actionsMock.openTask).not.toHaveBeenCalled();
  });

  it("closes a row the user opened when they press it again", () => {
    modelMock.value = model({ tasks: tasks(1) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const twisty = screen.getByTestId("home-focus-task-group-disclosure");
    fireEvent.click(twisty);
    expect(screen.getByTestId("home-focus-task-group-body")).toBeDefined();
    fireEvent.click(twisty);
    expect(twisty.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("home-focus-task-group-body")).toBeNull();
  });

  it("points the disclosure at the body it controls", () => {
    modelMock.value = model({ tasks: tasks(1) });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const twisty = screen.getByTestId("home-focus-task-group-disclosure");
    const body = screen.getByTestId("home-focus-task-group-body");
    expect(twisty.getAttribute("aria-controls")).toBe(body.getAttribute("id"));
  });

  // The one row shape with nothing underneath: a task the indicator flags as
  // waiting, whose agents this window can neither name nor list.
  it("hides the twisty for a task with no child row at all", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-bare",
          needsYou: true,
          mountedHere: false,
          agents: [],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const twisty = screen.getByTestId("home-focus-task-group-disclosure");
    expect(twisty.className).toContain("invisible");
    expect(twisty.hasAttribute("disabled")).toBe(true);
  });

  // `ROW_BODY_CLASS` stretches an overlay across the whole row, and the twisty
  // comes BEFORE the body button in tree order - `relative` alone would tie on
  // paint order and lose every click.
  it("lifts the leading disclosure over the body's stretched overlay", () => {
    modelMock.value = model({ tasks: tasks(1) });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen.getByTestId("home-focus-task-group-disclosure").className,
    ).toContain("z-10");
  });
});

// Home renders ONE spacing - the comfortable one - and the `Home density`
// setting that bent it is gone (the two were barely distinguishable, user
// ruling 2026-09-12). So every row shape emits the same class string, and no
// row carries the `data-density` attribute the preference used to key.
describe("<HomeFocusView /> row spacing", () => {
  it("renders the comfortable row class on every row shape, with no density attribute", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    for (const testId of [
      "home-focus-task-group-row",
      "home-focus-task-group-agent",
      "home-focus-task-group-job",
    ]) {
      const row = screen.getByTestId(testId);
      expect(row.className).toBe(ROW_CLASS);
      expect(row.hasAttribute("data-density")).toBe(false);
    }
  });

  // The half `Compact` was never allowed to touch, and the reason the row
  // shrinking was a desktop-only question in the first place: Home is a phone
  // surface, so the row keeps the touch chrome a tap needs.
  it("keeps the coarse-pointer touch chrome on the row", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-1" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-task-group-row").className).toContain(
      "pointer-coarse:touch-chrome",
    );
  });
});

describe("<HomeFocusView /> row vocabulary", () => {
  it("gives a chat, a command and a background item their own glyphs", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "chat", surface: "chat" }),
          ],
        }),
      ],
      background: [
        backgroundRow({
          key: "cmd",
          epicId: "epic-1",
          chatId: "chat-1",
          kind: "managed-command",
          itemKind: null,
        }),
        backgroundRow({
          key: "item",
          epicId: "epic-1",
          chatId: "chat-2",
          kind: "background-item",
          itemKind: "monitor",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(
      screen
        .getAllByTestId("home-focus-agent-glyph")
        .map((element) => element.getAttribute("data-surface")),
    ).toEqual(["chat"]);
    expect(
      screen
        .getAllByTestId("home-focus-background-glyph")
        .map((element) => element.getAttribute("data-item-kind")),
    ).toEqual([null, "monitor"]);
  });

  // The dashed "surface unknown" ring, not an absent glyph and not a borrowed
  // one: a mounted agent whose projection has no surface yet still gets a row,
  // and a `MessageSquare` there would claim a kind nobody established.
  it("draws the dashed placeholder glyph when a mounted agent's surface is unknown", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", surface: null })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(
      screen.getByTestId("home-focus-agent-glyph").getAttribute("data-surface"),
    ).toBe("unknown");
  });

  // The regression: this row hardcoded `text-muted-foreground`, so with the
  // per-type colours on, the tab strip drew a blue chat glyph and Home drew a
  // grey one for the same conversation. The tint follows the one rule every
  // other surface reads; the placeholder for an unknown surface has no type to
  // take a colour from and stays muted in both modes.
  it("tints the agent glyphs by type under `byType`, as the tab strip does", () => {
    useSettingsStore.setState({
      artifactIconColorMode: "byType",
      artifactIconColors: {
        ...DEFAULT_EPIC_NODE_ICON_COLORS,
        chat: "#ff0000",
      },
    });
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "chat", surface: "chat" }),
            agentRow({ agentId: "chat-3", title: "new", surface: null }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const [chat, unknown] = screen.getAllByTestId("home-focus-agent-glyph");
    // `--swatch`, not `color`: the tint travels as a custom property that the
    // tint class reads, so an inline colour literal still
    // trips `no-inline-styles`.
    expect(chat.style.getPropertyValue("--swatch")).toBe("#ff0000");
    expect(chat.classList.contains("text-muted-foreground")).toBe(false);
    expect(unknown.style.getPropertyValue("--swatch")).toBe("");
    expect(unknown.classList.contains("text-muted-foreground")).toBe(true);
  });

  it("mutes the agent glyphs under `none`", () => {
    useSettingsStore.setState({ artifactIconColorMode: "none" });
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "chat", surface: "chat" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    for (const glyph of screen.getAllByTestId("home-focus-agent-glyph")) {
      expect(glyph.style.getPropertyValue("--swatch")).toBe("");
      expect(glyph.classList.contains("text-muted-foreground")).toBe(true);
    }
  });

  it("keeps the section headings text, with no glyph of their own", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-1" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getByTestId("home-focus-section-running-heading")
        .querySelector("svg"),
    ).toBeNull();
  });

  it("renders 'Untitled task' when the title is null", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1", taskTitle: null })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      within(taskGroup("epic-1")).getAllByTestId("home-focus-row-name")[0]
        .textContent,
    ).toBe("Untitled task");
  });
});

describe("<HomeFocusView /> status column", () => {
  it("answers every row shape in the same column", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", tier: "turn" }),
            agentRow({ agentId: "chat-2", title: "host", tier: "background" }),
          ],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-2",
          startedAtMs: Date.now() - 5 * 60 * 1000,
        }),
      ],
      browsers: [
        browserRow({
          epicId: "epic-1",
          drivenByChatId: "chat-1",
          drivenByAgentName: "impl",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const group = taskGroup("epic-1");
    expect(
      within(group)
        .getAllByTestId("home-focus-row-status")
        .map((element) => element.getAttribute("data-state")),
    ).toEqual(["turn", "turn", "live", "background", "running"]);
    expect(
      within(
        within(group).getAllByTestId("home-focus-task-group-job")[0],
      ).getByTestId("home-focus-row-status-elapsed").textContent,
    ).toBe("· 5m 0s");
  });

  // The `turn` STATE keeps its name - it is the wire tier, and the dot colour
  // and the `data-state` hook read it - but the word it prints is `running`:
  // `● turn` read as a noun with no verb. Everywhere Home spells a tier goes
  // through one helper, so the status cell, the cold summary and the Stop-all
  // list cannot drift apart, and nothing on the page says the bare word.
  it("prints the mid-turn tier as `running`, and the bare word `turn` nowhere", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", tier: "turn" }),
            agentRow({ agentId: "chat-2", title: "host", tier: "background" }),
          ],
        }),
        taskRow({
          epicId: "epic-cold",
          mountedHere: false,
          agents: [agentRow({ agentId: "cold-1", title: null, surface: null })],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-2" })],
      prompts: [promptRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const warm = taskGroup("epic-1");
    // The chat's own cell is the first; the prompt and job under it have theirs.
    const wordOf = (element: HTMLElement): string | null =>
      within(element).getAllByTestId("home-focus-row-status")[0].textContent;
    expect(wordOf(chatRow(warm, "chat-1"))).toBe("running");
    expect(wordOf(chatRow(warm, "chat-2"))).toBe("background");
    expect(
      within(taskGroup("epic-cold")).getByTestId("home-focus-cold-agents")
        .textContent,
    ).toContain("running · not open in this window");

    fireEvent.click(within(warm).getByTestId("home-focus-task-stop-all"));
    expect(
      within(screen.getByTestId("home-focus-stop-all-list"))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["implrunning", "hostbackground"]);

    expect(document.body.textContent).not.toMatch(/\bturn\b/);
  });

  it("keeps `driven by` in the status cell of a tab nested under its driver", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "Reviewer" })],
        }),
      ],
      browsers: [
        browserRow({
          epicId: "epic-1",
          drivenByChatId: "chat-1",
          drivenByAgentName: "Reviewer",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(screen.getByTestId("home-focus-row-status-note").textContent).toBe(
      "· driven by Reviewer",
    );
  });

  it("counts a task with only an open page as waiting, and one with a job as running", () => {
    modelMock.value = model({
      background: [backgroundRow({ epicId: "epic-job", chatId: "chat-1" })],
      browsers: [browserRow({ epicId: "epic-page" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const stateOf = (epicId: string): string | null =>
      within(taskGroup(epicId))
        .getAllByTestId("home-focus-row-status")[0]
        .getAttribute("data-state");
    expect(stateOf("epic-job")).toBe("background");
    expect(stateOf("epic-page")).toBe("waiting");
    expect(headingOf("running")).toBe("Running tasks · 1");
    expect(headingOf("waiting")).toBe("Waiting tasks · 1");
    expect(
      screen
        .getAllByTestId("home-focus-summary-segment")
        .map((segment) => segment.textContent),
    ).toEqual(["1 running", "1 waiting"]);
  });

  it("shows an agent's word with no duration, since the plane has no start time", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const chat = chatRow(taskGroup("epic-1"), "chat-1");
    expect(
      within(chat).queryByTestId("home-focus-row-status-duration"),
    ).toBeNull();
    expect(
      within(chat).queryByTestId("home-focus-row-status-elapsed"),
    ).toBeNull();
  });
});

describe("<HomeFocusView /> job row elapsed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The chat's Background panel prints the same shell as `42h 47m 13s`, so
  // Home's row prints that reading rather than the compact age's `1d`.
  it("prints a running shell's elapsed as the panel's clock and ticks it once a second in place", () => {
    vi.useFakeTimers();
    const base = Date.now();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "host", tier: "background" }),
          ],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-1",
          label: "PR gate watcher",
          startedAtMs: base - ((42 * 60 + 47) * 60 + 13) * 1000,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const job = within(taskGroup("epic-1")).getByTestId(
      "home-focus-task-group-job",
    );
    const clock = within(job).getByTestId("home-focus-row-status-elapsed");
    expect(clock.textContent).toBe("· 42h 47m 13s");
    expect(
      within(job).queryByTestId("home-focus-row-status-duration"),
    ).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    const clockAfter = within(job).getByTestId("home-focus-row-status-elapsed");
    expect(clockAfter).toBe(clock);
    expect(clockAfter.textContent).toBe("· 42h 47m 14s");

    // The rest of the row is what it was: the clock is the only thing ticking.
    expect(within(job).getByTestId("home-focus-row-name").textContent).toBe(
      "PR gate watcher",
    );
    expect(within(job).getByTestId("home-focus-background-glyph")).toBeTruthy();
    expect(
      within(job).getByRole("button", { name: "Stop PR gate watcher" }),
    ).toBeTruthy();
    expect(
      within(job)
        .getByTestId("home-focus-row-status")
        .getAttribute("data-state"),
    ).toBe("running");
  });

  it("prints no elapsed for a job with no start time", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", title: "host", tier: "background" }),
          ],
        }),
      ],
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-1",
          kind: "background-item",
          itemKind: "subagent",
          startedAtMs: null,
          stoppable: false,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const job = within(taskGroup("epic-1")).getByTestId(
      "home-focus-task-group-job",
    );
    expect(
      within(job).queryByTestId("home-focus-row-status-elapsed"),
    ).toBeNull();
    expect(
      within(job).queryByTestId("home-focus-row-status-duration"),
    ).toBeNull();
  });

  // A prompt's part is an age, not a running clock, and stays on the coarse
  // reading beside a job that ticks every second.
  it("keeps the prompt row on the compact age", () => {
    modelMock.value = model({
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          createdAt: Date.now() - 5 * 60 * 1000,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen.getByTestId("home-focus-row-status-duration").textContent,
    ).toBe("· 5m");
    expect(screen.queryByTestId("home-focus-row-status-elapsed")).toBeNull();
  });
});

describe("<HomeFocusView /> browsers", () => {
  it("opens the parked tile from a tab's row body", () => {
    const tab = browserRow({ epicId: "epic-1", tabId: "t1" });
    modelMock.value = model({ browsers: [tab] });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    fireEvent.click(screen.getByTestId("home-focus-task-group-browser-body"));
    expect(actionsMock.openBrowser).toHaveBeenCalledWith(tab);
  });

  it("gives an epic whose only activity is a page a group of its own", () => {
    modelMock.value = model({
      browsers: [browserRow({ epicId: "epic-page", taskTitle: "Storefront" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-empty")).toBeNull();
    expect(
      taskGroups().map((element) => element.getAttribute("data-epic-id")),
    ).toEqual(["epic-page"]);
  });

  it("reports the tab's own status word", () => {
    modelMock.value = model({
      browsers: [
        browserRow({ epicId: "epic-1", tabId: "a", status: "dormant" }),
        browserRow({ epicId: "epic-1", tabId: "b", status: "crashed" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(
      screen
        .getAllByTestId("home-focus-task-group-browser")
        .map((element) => element.getAttribute("data-status")),
    ).toEqual(["dormant", "crashed"]);
    expect(
      screen
        .getAllByTestId("home-focus-task-group-browser")
        .map(
          (element) =>
            within(element).getByTestId("home-focus-row-status").textContent,
        ),
    ).toEqual(["Browser asleep", "crashed"]);
  });

  it("names the page and its site, and never the task it is already under", () => {
    modelMock.value = model({
      browsers: [
        browserRow({ epicId: "epic-1", title: "Checkout", taskTitle: "Shop" }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const browser = screen.getByTestId("home-focus-task-group-browser");
    expect(within(browser).getByTestId("home-focus-row-name").textContent).toBe(
      "Checkout",
    );
    expect(
      within(browser).getByTestId("home-focus-browser-url-host").textContent,
    ).toBe("shop.example.com");
    expect(within(browser).queryByTestId("home-focus-row-context")).toBeNull();
  });
});

describe("<HomeFocusView /> host grouping", () => {
  function twoHosts(): void {
    fleetMock.activeHostId = "host-local";
    fleetMock.entries = [
      { hostId: "host-local", label: "Laptop" },
      { hostId: "host-remote", label: "Remote Box" },
    ];
  }

  it("draws a subheading per machine, active first, with an `active` pill", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-section-running-group-label")
        .map((element) => element.textContent),
    ).toEqual(["Laptop · 1", "Remote Box · 1"]);
    expect(
      screen.getAllByTestId("home-focus-section-running-group-active"),
    ).toHaveLength(1);
  });

  it("draws a task worked from two hosts once under each, with a scoped Stop all", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-shared",
          taskTitle: "Shared task",
          agents: [
            agentRow({ agentId: "a", title: "impl", hostId: "host-local" }),
            agentRow({
              agentId: "b",
              title: "reviewer",
              hostId: "host-remote",
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    expect(taskGroups()).toHaveLength(2);
    expect(
      screen
        .getAllByTestId("home-focus-task-stop")
        .map((element) => element.textContent),
    ).toEqual(["Stop", "Stop"]);
    // Each side holds one agent, so each row's stop is the single-agent form
    // and names only its own machine's work.
    expect(
      screen
        .getAllByTestId("home-focus-task-group-chat")
        .map((element) => element.getAttribute("data-agent-id")),
    ).toEqual(["a", "b"]);
  });

  it.each([
    {
      work: "an agent",
      tasks: [
        taskRow({
          epicId: "epic-shared",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
      ],
      background: [],
      states: ["turn", "elsewhere"],
    },
    {
      work: "a job",
      tasks: [],
      background: [
        backgroundRow({ epicId: "epic-shared", hostId: "host-local" }),
      ],
      states: ["background", "elsewhere"],
    },
  ])(
    "counts a task once that has $work on one host and only a page on another",
    ({ tasks, background, states }) => {
      twoHosts();
      modelMock.value = model({
        tasks,
        background,
        browsers: [
          browserRow({ epicId: "epic-shared", hostId: "host-remote" }),
          browserRow({
            epicId: "epic-page",
            tabId: "page",
            hostId: "host-remote",
          }),
        ],
      });
      render(<HomeFocusView />, { wrapper: HostRuntime });

      expect(headingOf("running")).toBe("Running tasks · 1");
      expect(headingOf("waiting")).toBe("Waiting tasks · 1");
      expect(
        screen
          .getAllByTestId("home-focus-summary-segment")
          .map((segment) => [segment.textContent, segment.dataset.hosts]),
      ).toEqual([
        ["1 running", "Laptop 1"],
        ["1 waiting", "Remote Box 1"],
      ]);
      expect(
        within(sectionOf("running"))
          .getAllByTestId("home-focus-task-group")
          .map((group) =>
            within(group)
              .getByTestId("home-focus-row-status")
              .getAttribute("data-state"),
          ),
      ).toEqual(states);
    },
  );

  it("gives each host's share of one task its own body id", () => {
    // The two slices carry the SAME `epicId`, so an id derived from it put two
    // elements in the document under one id and left both twisties'
    // `aria-controls` pointing at whichever the reader's AT resolved first.
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-shared",
          agents: [
            agentRow({ agentId: "a", hostId: "host-local" }),
            agentRow({ agentId: "b", hostId: "host-remote" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const bodyIds = screen
      .getAllByTestId("home-focus-task-group-body")
      .map((element) => element.getAttribute("id"));
    expect(bodyIds).toHaveLength(2);
    expect(new Set(bodyIds).size).toBe(2);
    expect(
      screen
        .getAllByTestId("home-focus-task-group-disclosure")
        .map((element) => element.getAttribute("aria-controls")),
    ).toEqual(bodyIds);
  });

  it("groups inside each section separately", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-waiting",
          needsYou: true,
          agents: [agentRow({ agentId: "a", hostId: "host-remote" })],
        }),
        taskRow({
          epicId: "epic-busy",
          agents: [agentRow({ agentId: "b", hostId: "host-local" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-section-needs-you-group-label")
        .map((element) => element.textContent),
    ).toEqual(["Remote Box · 1"]);
    expect(
      screen
        .getAllByTestId("home-focus-section-running-group-label")
        .map((element) => element.textContent),
    ).toEqual(["Laptop · 1"]);
  });

  it("puts the coverage notice under the host that earned it and stands the banner down", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
      ],
      coverage: {
        activity: "reconnecting",
        degradedHosts: [
          { hostId: "host-remote", reason: "cloud-disconnected" },
        ],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const notices = screen.getAllByTestId(
      "home-focus-section-running-group-notice",
    );
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toBe("Some activity may be missing");
    expect(screen.queryByTestId("home-focus-activity-notice")).toBeNull();
  });

  it("keeps the page-wide banner when nothing downstream can attribute the gap", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1" })],
      coverage: {
        activity: "disconnected",
        degradedHosts: [],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-activity-notice")).toBeDefined();
  });

  it("says nothing at all while the activity plane has never answered", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1" })],
      coverage: {
        activity: "unknown",
        degradedHosts: [],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-activity-notice")).toBeNull();
  });

  // The bucket is not a machine, so it never turns grouping on by itself - two
  // NAMED hosts do, and then the unattributed rows still get a group.
  it("files an agent nothing could attribute under Unknown host, last, unstoppable", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "c", hostId: "host-remote" })],
        }),
        taskRow({
          epicId: "epic-nowhere",
          stoppable: false,
          agents: [
            agentRow({
              agentId: "b",
              title: "impl",
              hostId: null,
              hostUnattributed: true,
              stoppable: false,
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const labels = screen
      .getAllByTestId("home-focus-section-running-group-label")
      .map((element) => element.textContent);
    expect(labels[labels.length - 1]).toBe("Unknown host · 1");
    expect(
      within(taskGroup("epic-nowhere"))
        .getByTestId("home-focus-agent-stop")
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps host names out of the visible summary and in its tooltip", () => {
    twoHosts();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
        taskRow({ epicId: "epic-asking", needsYou: true }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const segment = screen.getAllByTestId("home-focus-summary-segment")[1];
    expect(segment.textContent).toBe("2 running");
    expect(segment.getAttribute("data-hosts")).toBe("Laptop 1 · Remote Box 1");
  });
});

describe("<HomeFocusView /> degraded-host reason lines", () => {
  it("prints one reason line per degraded host, worst first, with the exact copy", () => {
    // Grouping stays OFF here (the model names no host of its own), so the
    // page-wide banner carries every line itself rather than a per-group
    // notice - matching how the existing banner tests are set up.
    fleetMock.entries = [
      { hostId: "host-a", label: "Alpha" },
      { hostId: "host-b", label: "Beta" },
      { hostId: "host-c", label: "Gamma" },
      { hostId: "host-d", label: "Delta" },
    ];
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1" })],
      coverage: {
        activity: "disconnected",
        degradedHosts: [
          { hostId: "host-c", reason: "host-reconnecting" },
          { hostId: "host-b", reason: "cloud-disconnected" },
          { hostId: "host-d", reason: "cloud-reconnecting" },
          { hostId: "host-a", reason: "host-lost" },
        ],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const notice = screen.getByTestId("home-focus-activity-notice");
    expect(
      within(notice).getByText("Some activity may be missing"),
    ).toBeDefined();
    const reasons = screen
      .getAllByTestId("home-focus-activity-reason")
      .map((element) => element.textContent);
    // Exactly one line per degraded host, and none of the auth-derived
    // unattributed line: that line is reserved for an EMPTY degradedHosts.
    expect(reasons).toEqual([
      "Lost connection to Alpha. Its tasks aren't shown.",
      "Beta isn't connected to Traycer, so tasks from your other computers may be missing.",
      "Reconnecting to Gamma…",
      "Delta is reconnecting to Traycer, so tasks from your other computers may be missing.",
    ]);
  });

  interface AuthReasonCase {
    readonly name: string;
    readonly status: AuthStatus;
    readonly cloudVerdictLoss: CloudVerdictLoss;
    readonly expected: string;
  }

  // What the banner says when NO host can be named for the gap at all - the
  // activity plane has not reported from anywhere yet, so the one thing this
  // session can explain is its own sign-in.
  const AUTH_REASON_CASES: ReadonlyArray<AuthReasonCase> = [
    {
      name: "signed-out",
      status: "signed-out",
      cloudVerdictLoss: "unreachable",
      expected: "You're signed out, so running tasks can't be loaded.",
    },
    {
      name: "signing-in",
      status: "signing-in",
      cloudVerdictLoss: "unreachable",
      expected: "Signing in…",
    },
    {
      name: "unverified + unreachable",
      status: "unverified",
      cloudVerdictLoss: "unreachable",
      expected:
        "Can't reach Traycer to confirm your sign-in, so running tasks may not load until it can.",
    },
    {
      name: "unverified + session-rejected",
      status: "unverified",
      cloudVerdictLoss: "session-rejected",
      expected: "Your session has expired. Sign in again to see running tasks.",
    },
    {
      name: "unverified + account-unavailable",
      status: "unverified",
      cloudVerdictLoss: "account-unavailable",
      expected:
        "This account is no longer available, so running tasks can't be loaded.",
    },
    {
      name: "unverified + ended-elsewhere",
      status: "unverified",
      cloudVerdictLoss: "ended-elsewhere",
      expected:
        "This window's session was ended from another window, so running tasks can't be loaded here.",
    },
    {
      name: "signed-in",
      status: "signed-in",
      cloudVerdictLoss: "unreachable",
      expected: "Connecting to your computers…",
    },
  ];

  it.each(AUTH_REASON_CASES)(
    "shows the $name line as the sole reason when degradedHosts is empty",
    (testCase) => {
      useAuthStore.setState({
        status: testCase.status,
        cloudVerdictLoss: testCase.cloudVerdictLoss,
      });
      modelMock.value = model({
        tasks: [taskRow({ epicId: "epic-1" })],
        coverage: {
          activity: "reconnecting",
          degradedHosts: [],
          notifications: "cloud",
          backgroundIsMountedOnly: true,
          browsersAreMountedOnly: true,
        },
      });
      render(<HomeFocusView />, { wrapper: HostRuntime });

      const notice = screen.getByTestId("home-focus-activity-notice");
      expect(
        within(notice).getByText("Some activity may be missing"),
      ).toBeDefined();
      const reasons = screen.getAllByTestId("home-focus-activity-reason");
      expect(reasons).toHaveLength(1);
      expect(reasons[0].textContent).toBe(testCase.expected);
    },
  );
});

describe("<HomeFocusView /> origin host chip", () => {
  it("names the machine an unplaced prompt came from when it is not this one", () => {
    localHostMock.value = hostEntry({ hostId: "host-local" });
    hostDirectoryEntryMock.value = hostEntry({
      hostId: "host-remote",
      label: "Remote Box",
    });
    modelMock.value = model({
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          originHostId: "host-remote",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-origin-host").textContent).toBe(
      "Remote Box",
    );
  });

  it("hides the chip when the prompt came from this machine", () => {
    localHostMock.value = hostEntry({ hostId: "host-local" });
    modelMock.value = model({
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          originHostId: "host-local",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-origin-host")).toBeNull();
  });
});

describe("<HomeFocusView /> empty state", () => {
  it("starts a new task from 'Start a new task'", () => {
    modelMock.value = model({});
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-empty-new-task"));
    expect(newTaskMock.startNewTask).toHaveBeenCalledWith({
      replace: false,
    });
    expect(tabNavigationMock.navigateToTabIntent).not.toHaveBeenCalled();
  });

  it("navigates to history from 'Open History'", () => {
    modelMock.value = model({});
    render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(screen.getByTestId("home-focus-empty-history"));
    expect(tabNavigationMock.navigateToTabIntent).toHaveBeenCalledTimes(1);
  });
});

describe("<HomeFocusView /> live model updates", () => {
  it("reuses the same task row DOM node when the model updates in place", () => {
    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1", taskTitle: "Before" })],
    });
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    const before = screen.getByTestId("home-focus-task-group");

    modelMock.value = model({
      tasks: [taskRow({ epicId: "epic-1", taskTitle: "After" })],
    });
    view.rerender(<HomeFocusView />);

    expect(screen.getByTestId("home-focus-task-group")).toBe(before);
    expect(
      within(before).getAllByTestId("home-focus-row-name")[0].textContent,
    ).toBe("After");
  });

  it("drops a task's disclosure state when the task leaves the model", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    fireEvent.click(screen.getByTestId("home-focus-task-group-disclosure"));
    expect(
      screen
        .getByTestId("home-focus-task-group-disclosure")
        .getAttribute("aria-expanded"),
    ).toBe("true");

    modelMock.value = model({ tasks: [] });
    view.rerender(<HomeFocusView />);
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    view.rerender(<HomeFocusView />);

    // Back at the page's default, which is closed.
    expect(
      screen
        .getByTestId("home-focus-task-group-disclosure")
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("<HomeFocusView /> relative time ticking", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("repaints the same DOM node from 'just now' to '1m' on the shared clock tick", () => {
    vi.useFakeTimers();
    const base = Date.now();
    modelMock.value = model({
      prompts: [
        promptRow({ epicId: null, taskTitle: null, createdAt: base - 30_000 }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const timeNode = screen.getByTestId("home-focus-row-status-duration");
    expect(timeNode.textContent).toBe("· just now");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    const timeNodeAfter = screen.getByTestId("home-focus-row-status-duration");
    expect(timeNodeAfter).toBe(timeNode);
    expect(timeNodeAfter.textContent).toBe("· 1m");
  });
});

describe("<HomeFocusView /> has no trailing Open button", () => {
  // The row body already spans the card and opens the same thing, so a second
  // control was one extra tab stop per row announcing a verb the row had
  // already offered. Stop and Stop all stay.
  it("renders no Open control on any row shape", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      prompts: [promptRow({ epicId: "epic-1", chatId: "chat-1" })],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
      browsers: [browserRow({ epicId: "epic-1", drivenByChatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
    expect(screen.queryByText("Open")).toBeNull();
  });

  // Three verbs on the task row, in the order a keyboard user meets them:
  // reveal, open, stop.
  it("orders the task row's focusable controls disclosure, body, then Stop", async () => {
    const user = userEvent.setup();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const row = screen.getByTestId("home-focus-task-group-row");
    within(row).getByTestId("home-focus-task-group-disclosure").focus();
    await user.tab();
    expect(within(row).getByTestId("home-focus-task-group-open-body")).toBe(
      document.activeElement,
    );
    await user.tab();
    expect(within(row).getByTestId("home-focus-task-stop")).toBe(
      document.activeElement,
    );
  });
});

describe("<HomeFocusView /> coverage attribution for unplaced prompts", () => {
  function degradedRemote(): void {
    fleetMock.activeHostId = "host-local";
    fleetMock.entries = [
      { hostId: "host-local", label: "Laptop" },
      { hostId: "host-remote", label: "Remote Box" },
    ];
  }

  // The orphan-prompt tail has no subheading, so it can carry no notice. A
  // degraded host present ONLY as an orphan prompt therefore has nothing
  // saying the sentence in a better place, and the page-wide banner has to
  // stay - suppressing it drops the warning entirely.
  it("keeps the banner when a degraded host has only an unplaced prompt", () => {
    degradedRemote();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
      ],
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          originHostId: "host-remote",
        }),
      ],
      coverage: {
        activity: "disconnected",
        degradedHosts: [
          { hostId: "host-remote", reason: "cloud-disconnected" },
        ],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.getByTestId("home-focus-activity-notice")).toBeDefined();
    expect(
      screen.queryAllByTestId("home-focus-section-needs-you-group-notice"),
    ).toHaveLength(0);
  });

  it("still stands the banner down once that host has a group of its own", () => {
    degradedRemote();
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
      ],
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          originHostId: "host-remote",
        }),
      ],
      coverage: {
        activity: "disconnected",
        degradedHosts: [
          { hostId: "host-remote", reason: "cloud-disconnected" },
        ],
        notifications: "cloud",
        backgroundIsMountedOnly: true,
        browsersAreMountedOnly: true,
      },
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(screen.queryByTestId("home-focus-activity-notice")).toBeNull();
    expect(
      screen.getAllByTestId("home-focus-section-running-group-notice"),
    ).toHaveLength(1);
  });

  // The chip is suppressed under a host heading because the heading already
  // says the machine. These rows deliberately have no heading.
  it("keeps the origin chip on an unplaced prompt while the page is grouped", () => {
    degradedRemote();
    localHostMock.value = hostEntry({ hostId: "host-local" });
    hostDirectoryEntryMock.value = hostEntry({
      hostId: "host-remote",
      label: "Remote Box",
    });
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          needsYou: true,
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
      ],
      prompts: [
        promptRow({
          epicId: null,
          taskTitle: null,
          originHostId: "host-remote",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    // Grouping is on - the headings are there - and the tail row still names
    // its machine, because no heading covers it.
    expect(
      screen.getAllByTestId("home-focus-section-needs-you-group-label").length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("home-focus-origin-host").textContent).toBe(
      "Remote Box",
    );
  });
});

/**
 * The suite that used to guard the expand-all latch, rewritten for the rule
 * that replaced it: nothing opens on its own, ever, and the only thing that
 * survives a model refresh is what the user opened by hand.
 *
 * The latch's own hazard is worth remembering even though the latch is gone.
 * This component renders from the app's first frame and the notification feed
 * can answer before the activity plane, so a page's first frame is routinely
 * task-less - a default read off the task COUNT had to wait for that frame and
 * then never re-decide. A default that is simply "closed" cannot be wrong on
 * any frame, which is the other half of why it replaced the latch.
 */
describe("<HomeFocusView /> no auto-expand", () => {
  function someTasks(count: number): ReadonlyArray<FocusTaskRow> {
    return Array.from({ length: count }, (_unused, index) =>
      taskRow({
        epicId: `epic-${String(index)}`,
        agents: [agentRow({ agentId: `chat-${String(index)}`, title: "impl" })],
      }),
    );
  }

  function expandedFlags(): ReadonlyArray<string | null> {
    return screen
      .getAllByTestId("home-focus-task-group-disclosure")
      .map((element) => element.getAttribute("aria-expanded"));
  }

  it("opens nothing when tasks arrive after an orphan-prompt-only first frame", () => {
    modelMock.value = model({
      prompts: [promptRow({ epicId: null, taskTitle: null })],
    });
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    expect(screen.queryAllByTestId("home-focus-task-group")).toHaveLength(0);

    modelMock.value = model({
      prompts: [promptRow({ epicId: null, taskTitle: null })],
      tasks: someTasks(2),
    });
    view.rerender(<HomeFocusView />);

    expect(expandedFlags()).toEqual(["false", "false"]);
  });

  it("opens nothing when tasks arrive after an empty first frame either", () => {
    modelMock.value = model({});
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    expect(screen.getByTestId("home-focus-empty")).toBeDefined();

    modelMock.value = model({ tasks: someTasks(2) });
    view.rerender(<HomeFocusView />);

    expect(expandedFlags()).toEqual(["false", "false"]);
  });

  // Two, then five: the count the old latch turned on, on both sides of it.
  it("leaves every task closed however few or many there are", () => {
    modelMock.value = model({ tasks: someTasks(2) });
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    expect(expandedFlags()).toEqual(["false", "false"]);

    modelMock.value = model({ tasks: someTasks(5) });
    view.rerender(<HomeFocusView />);
    expect(expandedFlags()).toEqual([
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
  });

  // The one thing a refresh must not undo: the live model repaints rows in
  // place, and a row the reader opened has to still be open afterwards.
  it("keeps a hand-opened row open across a model refresh that adds tasks", () => {
    modelMock.value = model({ tasks: someTasks(2) });
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    fireEvent.click(
      screen.getAllByTestId("home-focus-task-group-disclosure")[0],
    );
    expect(expandedFlags()).toEqual(["true", "false"]);

    modelMock.value = model({ tasks: someTasks(5) });
    view.rerender(<HomeFocusView />);

    expect(expandedFlags()).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
    ]);
    expect(
      within(taskGroup("epic-0")).getAllByTestId("home-focus-task-group-chat"),
    ).toHaveLength(1);
  });
});

describe("<HomeFocusView /> disclosure across a section move", () => {
  function waitingTask(withPrompt: boolean): FocusModel {
    const tasks = [
      taskRow({
        epicId: "epic-moving",
        agents: [agentRow({ agentId: "chat-1", title: "impl" })],
      }),
      taskRow({
        epicId: "epic-a",
        agents: [agentRow({ agentId: "chat-a", title: "impl" })],
      }),
      taskRow({
        epicId: "epic-b",
        agents: [agentRow({ agentId: "chat-b", title: "impl" })],
      }),
      taskRow({
        epicId: "epic-c",
        agents: [agentRow({ agentId: "chat-c", title: "impl" })],
      }),
    ];
    return model({
      tasks,
      prompts: withPrompt
        ? [promptRow({ epicId: "epic-moving", chatId: "chat-1" })]
        : [],
    });
  }

  function disclosureOf(epicId: string): HTMLElement {
    return within(taskGroup(epicId)).getByTestId(
      "home-focus-task-group-disclosure",
    );
  }

  // Four tasks, so everything starts collapsed. Open the waiting one, then
  // answer its prompt: it moves from Needs you to Running, which is a
  // different subtree, and the row the user just opened must not close.
  it("keeps a row open when answering its prompt moves it to Running", () => {
    modelMock.value = waitingTask(true);
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    expect(
      within(sectionOf("needs-you")).getAllByTestId("home-focus-task-group"),
    ).toHaveLength(1);

    fireEvent.click(disclosureOf("epic-moving"));
    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "true",
    );

    modelMock.value = waitingTask(false);
    view.rerender(<HomeFocusView />);

    expect(
      within(sectionOf("running"))
        .getAllByTestId("home-focus-task-group")
        .map((element) => element.getAttribute("data-epic-id")),
    ).toContain("epic-moving");
    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "true",
    );
    // Its neighbours are untouched.
    expect(disclosureOf("epic-a").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a row open when a first prompt moves it to Needs you", () => {
    modelMock.value = waitingTask(false);
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });

    fireEvent.click(disclosureOf("epic-moving"));
    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "true",
    );

    modelMock.value = waitingTask(true);
    view.rerender(<HomeFocusView />);

    expect(
      within(sectionOf("needs-you"))
        .getAllByTestId("home-focus-task-group")
        .map((element) => element.getAttribute("data-epic-id")),
    ).toEqual(["epic-moving"]);
    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("drops a task's choice once it leaves the model, and not before", () => {
    modelMock.value = waitingTask(false);
    const view = render(<HomeFocusView />, { wrapper: HostRuntime });
    fireEvent.click(disclosureOf("epic-moving"));
    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "true",
    );

    modelMock.value = model({
      tasks: waitingTask(false).tasks.filter(
        (task) => task.epicId !== "epic-moving",
      ),
    });
    view.rerender(<HomeFocusView />);
    modelMock.value = waitingTask(false);
    view.rerender(<HomeFocusView />);

    expect(disclosureOf("epic-moving").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  // Two machines' shares of one task are two rows the reader opens
  // independently, so they hold separate choices.
  it("opens each host's share of a split task on its own", () => {
    fleetMock.activeHostId = "host-local";
    fleetMock.entries = [
      { hostId: "host-local", label: "Laptop" },
      { hostId: "host-remote", label: "Remote Box" },
    ];
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-shared",
          agents: [
            agentRow({ agentId: "a", title: "impl", hostId: "host-local" }),
            agentRow({
              agentId: "b",
              title: "reviewer",
              hostId: "host-remote",
            }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const twisties = screen.getAllByTestId("home-focus-task-group-disclosure");
    expect(twisties).toHaveLength(2);
    fireEvent.click(twisties[0]);
    expect(
      twisties.map((element) => element.getAttribute("aria-expanded")),
    ).toEqual(["true", "false"]);
  });
});

describe("<HomeFocusView /> a split task with a prompt on one host", () => {
  // The section is decided on the WHOLE task before the split, so both slices
  // stay in Needs you - and the prompt still nests only under the machine that
  // raised it, because the split files it there.
  it("lands once in Needs you and nests the prompt on that host alone", () => {
    fleetMock.activeHostId = "host-a";
    fleetMock.entries = [
      { hostId: "host-a", label: "Box A" },
      { hostId: "host-b", label: "Box B" },
    ];
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-shared",
          taskTitle: "Shared task",
          agents: [
            agentRow({ agentId: "chat-a", title: "impl", hostId: "host-a" }),
            agentRow({
              agentId: "chat-b",
              title: "reviewer",
              hostId: "host-b",
            }),
          ],
        }),
      ],
      prompts: [
        promptRow({
          epicId: "epic-shared",
          chatId: "chat-b",
          originHostId: "host-b",
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    // Both slices under Needs you, none under Running, and nothing left over.
    expect(screen.queryByTestId("home-focus-section-running")).toBeNull();
    const section = sectionOf("needs-you");
    expect(
      within(section).getAllByTestId("home-focus-task-group"),
    ).toHaveLength(2);
    expect(
      within(section)
        .getAllByTestId("home-focus-section-needs-you-group-label")
        .map((element) => element.textContent),
    ).toEqual(["Box A · 1", "Box B · 1"]);
    expect(headingOf("needs-you")).toBe("Needs you · 1");

    // The prompt is under B's reviewer chat, and A's slice carries neither the
    // row nor the badge.
    const groups = within(section).getAllByTestId("home-focus-task-group");
    expect(within(groups[0]).queryByTestId("home-focus-prompt-row")).toBeNull();
    expect(
      within(groups[0]).queryByTestId("home-focus-task-group-needs"),
    ).toBeNull();
    expect(
      within(chatRow(groups[1], "chat-b")).getAllByTestId(
        "home-focus-prompt-row",
      ),
    ).toHaveLength(1);
    expect(
      within(groups[1]).getByTestId("home-focus-task-group-needs").textContent,
    ).toBe("1 need you");
  });
});

/** 64 characters, which is what a GCE internal DNS name actually looks like -
 * and the label that ran off the edge of the reported screenshot. */
const LONG_HOST_LABEL =
  "work-ui-test-v1.example-region1-a.c.example-project-123.internal";

/** 40 characters - long enough that the single-line row truncated it to four. */
const LONG_TASK_TITLE = "Configure the release status bar presets";

/** A name long enough to outgrow a phone row on its own, which is what a
 * `via <parent>` trail and a `driven by <agent>` status note are made of. */
const LONG_AGENT_NAME = "Status bar layout reviewer and final approver";

/**
 * The phone layout, asserted as STRUCTURE and CLASSES rather than as geometry.
 *
 * jsdom has no layout engine and no container queries, so nothing here can
 * measure an overlap - which is the failure this suite is about. What it can
 * pin down is the mechanism: the section is a container, every row carries the
 * fold, the two fixed tracks release inside it, the badge cluster dissolves
 * into the meta line instead of overflowing a collapsed box, and the name is
 * the item that grows. Those five together are what the overlap was the absence
 * of.
 */
describe("<HomeFocusView /> narrow rows", () => {
  /** One task with every row shape under it, so a class assertion covers the
   * whole family rather than the one shape that happened to be checked. */
  function everyRowShape(): void {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          taskTitle: LONG_TASK_TITLE,
          agents: [
            agentRow({ agentId: "chat-1", title: "impl", tier: "turn" }),
            agentRow({ agentId: "chat-2", title: "host", tier: "background" }),
          ],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-2" })],
      browsers: [browserRow({ epicId: "epic-1" })],
      prompts: [promptRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
  }

  it("makes each section the container the rows fold against", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-1" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(sectionOf("running").className).toContain("@container");
  });

  it("folds every row shape onto a second line, and only below the fold", () => {
    everyRowShape();
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    // The fold lives on the shared row class, so it reaches every shape at
    // once - including the ones this file's `row spacing` suite pins to the
    // constant byte for byte.
    expect(ROW_CLASS).toContain("@max-[30rem]:flex-wrap");
    for (const testId of [
      "home-focus-task-group-row",
      "home-focus-task-group-agent",
      "home-focus-task-group-job",
      "home-focus-task-group-browser",
      "home-focus-prompt-row",
    ]) {
      expect(screen.getAllByTestId(testId)[0].className).toContain(
        "@max-[30rem]:flex-wrap",
      );
    }
  });

  it("gives every row shape a meta line that is nothing at all when wide", () => {
    everyRowShape();
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const metas = screen.getAllByTestId("home-focus-row-meta");
    // Five shapes, one meta line each: task, two chats, the job, the browser
    // tab and the prompt.
    expect(metas).toHaveLength(6);
    for (const meta of metas) {
      // `contents` is what keeps the desktop row the row it already was: the
      // wrapper generates no box, so the status cell stays a direct flex item.
      expect(meta.className).toContain("contents");
      expect(meta.className).toContain("@max-[30rem]:flex");
      expect(meta.className).toContain("@max-[30rem]:w-full");
      expect(meta.className).toContain("@max-[30rem]:flex-wrap");
      // Declared before the Stop in the DOM, drawn after it - the Stop belongs
      // on line one beside the name.
      expect(meta.className).toContain("@max-[30rem]:order-last");
      expect(within(meta).getAllByTestId("home-focus-row-status")).toHaveLength(
        1,
      );
    }
  });

  it("puts the badges and the status in the same wrapping meta line", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [
            agentRow({ agentId: "chat-1", tier: "turn" }),
            agentRow({ agentId: "chat-2", tier: "turn" }),
          ],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
      browsers: [browserRow({ epicId: "epic-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const meta = screen.getAllByTestId("home-focus-row-meta")[0];
    for (const testId of [
      "home-focus-task-group-active",
      "home-focus-task-group-jobs",
      "home-focus-task-group-browsers",
      "home-focus-row-status",
    ]) {
      expect(within(meta).getAllByTestId(testId)).not.toHaveLength(0);
    }
    // The cluster dissolves rather than nesting: a wrap container inside a wrap
    // container can still be wider than its line, which is how the badges came
    // to overflow their own box and paint over the status cell.
    expect(
      within(meta).getByTestId("home-focus-task-group-active").parentElement
        ?.className,
    ).toContain("@max-[30rem]:contents");
  });

  it("releases both fixed tracks below the fold", () => {
    everyRowShape();
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    for (const cell of screen.getAllByTestId("home-focus-row-status")) {
      expect(cell.className).toContain("@max-[30rem]:w-auto");
      // Releasing a fixed track means releasing its `shrink-0` WITH it. Left
      // unshrinkable and unbounded, the cell sized itself to its own sentence
      // and a `driven by <agent>` note ran off the row - the badge overflow
      // again, one cell to the right.
      expect(cell.className).toContain("@max-[30rem]:shrink");
      expect(cell.className).toContain("@max-[30rem]:min-w-0");
      expect(cell.className).toContain("@max-[30rem]:max-w-full");
    }
    for (const cell of screen.getAllByTestId("home-focus-row-actions")) {
      expect(cell.className).toContain("@max-[30rem]:w-auto");
    }
  });

  it("bounds the folded status cell so a long driver name truncates in it", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: LONG_AGENT_NAME })],
        }),
      ],
      browsers: [
        browserRow({
          epicId: "epic-1",
          drivenByChatId: "chat-1",
          drivenByAgentName: LONG_AGENT_NAME,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const note = screen.getByTestId("home-focus-row-status-note");
    expect(note.textContent).toBe(`· driven by ${LONG_AGENT_NAME}`);
    // The note could always clip; what it lacked was a parent to clip inside.
    expect(note.className).toContain("truncate");
    expect(note.className).toContain("min-w-0");
    const cell = note.closest("[data-testid='home-focus-row-status']");
    expect(cell?.className).toContain("@max-[30rem]:max-w-full");
  });

  it("hands the folded row's width to the name", () => {
    everyRowShape();
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    const body = screen.getByTestId("home-focus-task-group-open-body");
    expect(body.className).toContain("@max-[30rem]:flex-1");
    for (const name of screen.getAllByTestId("home-focus-row-name")) {
      expect(name.className).toContain("min-w-0");
      expect(name.className).toContain("truncate");
      expect(name.className).toContain("@max-[30rem]:flex-1");
      // The floor, and it is not decoration: `flex-1` means basis ZERO, so
      // without it the name grows only out of leftover space and a context
      // longer than the line leaves none - rendering the name at 0px with its
      // `via …` fully visible beside it.
      expect(name.className).toContain("@max-[30rem]:min-w-3/5");
    }
    // The whole title is in the DOM - truncation is the browser's job, and a
    // test that asserted four characters would be asserting the bug.
    expect(
      within(taskGroup("epic-1")).getAllByTestId("home-focus-row-name")[0]
        .textContent,
    ).toBe(LONG_TASK_TITLE);
  });

  it("keeps a name beside a context trail longer than the row", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          taskTitle: LONG_TASK_TITLE,
          agents: [
            agentRow({ agentId: "parent", title: LONG_AGENT_NAME }),
            agentRow({
              agentId: "child",
              title: "worker",
              parentId: "parent",
            }),
          ],
        }),
      ],
      // A job row, so `RowContext` is on the page too - the other sibling that
      // can outgrow the line.
      background: [
        backgroundRow({
          epicId: "epic-1",
          chatId: "chat-elsewhere",
          chatTitle: LONG_AGENT_NAME,
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    // `via <long parent>` renders and keeps its own ability to give way.
    const via = screen.getByTestId("home-focus-task-group-agent-via");
    expect(via.textContent).toBe(`via ${LONG_AGENT_NAME}`);
    expect(via.className).toContain("shrink");
    expect(via.className).toContain("truncate");
    // Every name on the page holds its floor, whatever sits beside it.
    for (const name of screen.getAllByTestId("home-focus-row-name")) {
      expect(name.className).toContain("@max-[30rem]:min-w-3/5");
    }
    const context = screen.getByTestId("home-focus-row-context");
    expect(context.className).toContain("shrink");
  });

  it("shrinks the per-level indent so a level-two name keeps the row", () => {
    everyRowShape();
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();

    for (const list of screen.getAllByTestId("home-focus-task-group-body")) {
      expect(list.className).toContain("@max-[30rem]:ms-1.5");
      expect(list.className).toContain("@max-[30rem]:ps-1.5");
      // The vertical track survives the shrink - it is what says "this row
      // belongs to the one above it". Logical, so it stays on the same edge as
      // the `ms-*` that already flips under `dir="rtl"`.
      expect(list.className).toContain("border-s");
      expect(list.className).not.toContain("border-l");
    }
  });
});

describe("<HomeFocusView /> narrow stop controls", () => {
  it("drops the Stop's visible label below the fold, keeping its sentence", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          taskTitle: "Checkout",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const stop = screen.getByTestId("home-focus-task-stop");
    const label = within(stop).getByTestId("home-focus-stop-label");
    expect(label.textContent).toBe("Stop");
    expect(label.className).toContain("@max-[30rem]:hidden");
    // Square and padding-free when the word is gone, so it reads as an icon
    // button rather than a labelless one.
    expect(stop.className).toContain("@max-[30rem]:w-7");
    expect(stop.className).toContain("@max-[30rem]:px-0");
    // The naming a hidden label leaves behind, and it says more than the label
    // did.
    expect(stop.getAttribute("aria-label")).toBe("Stop impl in Checkout");
  });

  it("keeps the whole `Stop all on <host>` sentence out of the row's width", () => {
    fleetMock.activeHostId = "host-local";
    fleetMock.entries = [
      { hostId: "host-local", label: "Laptop" },
      { hostId: "host-remote", label: LONG_HOST_LABEL },
    ];
    // Split across both machines, so the remote slice's `Stop all` is the
    // SCOPED form - the only shape that names a host in its label at all.
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-shared",
          taskTitle: "Checkout",
          agents: [
            agentRow({ agentId: "a", title: "impl", hostId: "host-local" }),
            agentRow({ agentId: "b", title: "review", hostId: "host-remote" }),
            agentRow({ agentId: "c", title: "docs", hostId: "host-remote" }),
          ],
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const stop = screen.getByTestId("home-focus-task-stop-all");
    const label = within(stop).getByTestId("home-focus-stop-label");
    // Unchanged when wide - the scope is what tells two rows of one task apart
    // - but it truncates inside the actions track instead of spilling left
    // across the status cell and off the row.
    expect(label.textContent).toBe(`Stop 2 agents on ${LONG_HOST_LABEL}`);
    expect(label.className).toContain("truncate");
    expect(label.className).toContain("min-w-0");
    expect(stop.className).toContain("min-w-0");
    // The load-bearing one. `Button`'s own base is `shrink-0`, so bounding the
    // wrapper alone left the button at its full intrinsic sentence width and
    // merely turned a leftward spill into a rightward one - `min-w-0` is never
    // consulted on an item that may not shrink. `cn()` has to have DROPPED the
    // variant's class, not merely followed it, or the outcome would rest on
    // stylesheet order.
    expect(stop.classList.contains("shrink")).toBe(true);
    expect(stop.classList.contains("shrink-0")).toBe(false);
    expect(stop.getAttribute("aria-label")).toBe(
      `Stop 2 agents in Checkout on ${LONG_HOST_LABEL}`,
    );
  });

  it("gives the twisty and the Stop a thumb-sized hit area on touch", () => {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-1",
          agents: [agentRow({ agentId: "chat-1", title: "impl" })],
        }),
      ],
      background: [backgroundRow({ epicId: "epic-1", chatId: "chat-1" })],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen.getByTestId("home-focus-task-group-disclosure").className,
    ).toContain("pointer-coarse:p-1");
    const stop = screen.getByTestId("home-focus-task-stop");
    expect(stop.className).toContain("pointer-coarse:min-h-9");
    expect(stop.className).toContain("pointer-coarse:min-w-9");
  });
});

describe("<HomeFocusView /> narrow host heading", () => {
  function longHostFleet(): void {
    fleetMock.activeHostId = "host-local";
    fleetMock.entries = [
      { hostId: "host-local", label: "Laptop" },
      { hostId: "host-remote", label: LONG_HOST_LABEL },
    ];
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId: "epic-here",
          agents: [agentRow({ agentId: "a", hostId: "host-local" })],
        }),
        taskRow({
          epicId: "epic-there",
          agents: [agentRow({ agentId: "b", hostId: "host-remote" })],
        }),
      ],
    });
  }

  it("truncates the hostname alone, and never its count or its pill", () => {
    longHostFleet();
    render(<HomeFocusView />, { wrapper: HostRuntime });

    const hosts = screen.getAllByTestId(
      "home-focus-section-running-group-host",
    );
    expect(hosts.map((element) => element.textContent)).toEqual([
      "Laptop",
      LONG_HOST_LABEL,
    ]);
    for (const host of hosts) {
      expect(host.className).toContain("truncate");
      expect(host.className).toContain("min-w-0");
    }
    // The whole name stays reachable on a pointer, since the visible one is
    // cut - a real `TooltipWrapper` rather than a native `title`, which this
    // app bans outright. Radix marks its trigger, which is the only trace a
    // closed tooltip leaves in the DOM.
    expect(hosts[1].getAttribute("data-state")).toBe("closed");
    // The count is the part that must not give way.
    expect(hosts[1].nextElementSibling?.className).toContain("shrink-0");
    expect(
      screen.getByTestId("home-focus-section-running-group-active").className,
    ).toContain("shrink-0");
  });

  it("reads the same sentence it always did, separator and all", () => {
    longHostFleet();
    render(<HomeFocusView />, { wrapper: HostRuntime });

    expect(
      screen
        .getAllByTestId("home-focus-section-running-group-label")
        .map((element) => element.textContent),
    ).toEqual(["Laptop · 1", `${LONG_HOST_LABEL} · 1`]);
  });

  it("wraps the section captions rather than clipping them", () => {
    modelMock.value = model({ tasks: [taskRow({ epicId: "epic-1" })] });
    render(<HomeFocusView />, { wrapper: HostRuntime });

    for (const caption of screen.getAllByTestId(
      "home-focus-section-running-caption",
    )) {
      expect(caption.className).toContain("break-words");
    }
  });
});

describe("<HomeFocusView /> a task's chat marks", () => {
  const MARK_CHATS = [
    chatProjection("bot-1", { chatKind: "bot" }),
    chatProjection("thread-1", { chatKind: "thread", threadOf: "bot-1" }),
    chatProjection("worker-1", { chatKind: "agent", parentId: "bot-1" }),
  ];

  function renderTask(
    epicId: string,
    surface: FocusAgentRow["surface"],
  ): HTMLElement {
    modelMock.value = model({
      tasks: [
        taskRow({
          epicId,
          agents: MARK_CHATS.map((chat) =>
            agentRow({ agentId: chat.id, title: chat.id, surface }),
          ),
        }),
      ],
    });
    render(<HomeFocusView />, { wrapper: HostRuntime });
    openEveryTask();
    return taskGroup(epicId);
  }

  it.each([
    ["bot-1", 'svg[data-slot="bot-mascot"]'],
    ["thread-1", '[data-testid="thread-mark"]'],
    ["worker-1", '[data-testid="worker-mark"]'],
  ])(
    "draws %s's mark in place of the agent glyph for an open task",
    (agentId, selector) => {
      warmEpic("epic-open", MARK_CHATS);
      const row = chatRow(renderTask("epic-open", "chat"), agentId);
      expect(row.querySelector(selector)).not.toBeNull();
      expect(within(row).queryByTestId("home-focus-agent-glyph")).toBeNull();
    },
  );

  it.each(["bot-1", "thread-1", "worker-1"])(
    "keeps the agent glyph for %s when the task is not open here",
    (agentId) => {
      const row = chatRow(renderTask("epic-closed", "chat"), agentId);
      expect(within(row).getByTestId("home-focus-agent-glyph")).not.toBeNull();
      expect(row.querySelector('svg[data-slot="bot-mascot"]')).toBeNull();
      expect(row.querySelector('[data-testid="thread-mark"]')).toBeNull();
      expect(row.querySelector('[data-testid="worker-mark"]')).toBeNull();
    },
  );

  it.each(["bot-1", "thread-1", "worker-1"])(
    "keeps the unknown-surface glyph for %s of an open task with no stated surface",
    (agentId) => {
      warmEpic("epic-open", MARK_CHATS);
      const row = chatRow(renderTask("epic-open", null), agentId);
      const glyph = within(row).getByTestId("home-focus-agent-glyph");
      expect(glyph.getAttribute("data-surface")).toBe("unknown");
      expect(row.querySelector('svg[data-slot="bot-mascot"]')).toBeNull();
      expect(row.querySelector('[data-testid="thread-mark"]')).toBeNull();
      expect(row.querySelector('[data-testid="worker-mark"]')).toBeNull();
    },
  );
});
