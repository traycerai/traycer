import { useRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { historyTask } from "@/components/epics/__tests__/history-item-fixture";
import type { UseHistoryQueryParams } from "@/hooks/home/use-history-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostOwnerChanged, type PressedHost } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import { useNewBotWindow } from "../new-bot-context";
import { NewBotWindow, NewBotWindowHost } from "../new-bot-window";

const ENVIRONMENT_ID = "environment-1";
const USER_ID = "user-new-bot";

interface Hosts {
  readonly hostId: string;
  readonly reachable: boolean;
}

const fakes = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const tasks = {
    items: [] as HistoryItem[],
    hasNextPage: false,
    isFetchingNextPage: false,
    isPending: false,
    cloudPagePending: false,
    error: null as Error | null,
  };
  const world = {
    version: 0,
    tasks,
    status: "ready" as "pending" | "ready" | "failed",
    hosts: [] as Array<{ hostId: string; reachable: boolean }>,
    composerHostId: null as string | null,
    searches: [] as UseHistoryQueryParams[],
    heldTaskIds: [] as string[],
    fetchNextPage: vi.fn<() => void>(),
    refetch: vi.fn<() => Promise<unknown>>(),
    draftTaskBot:
      vi.fn<(taskId: string, message: unknown) => Promise<ChatDraftTileRef>>(),
    closeChatDraft: vi.fn<(userId: string, id: string) => Promise<undefined>>(),
    sendDraftOnceReady:
      vi.fn<(draftId: string, permission: string, host: PressedHost) => void>(),
    installHostLandingDraft: vi.fn<(input: unknown) => string | null>(),
    openHostLandingDraft: vi.fn<(navigate: unknown, id: string) => boolean>(),
    closeSystemOverlay: vi.fn<() => void>(),
    activateTabIntent: vi.fn<(...args: unknown[]) => boolean>(),
    openInBotsPane: vi.fn<(taskId: string, tab: unknown) => void>(),
    calls: [] as string[],
    directory: [] as string[],
  };
  function change(): void {
    world.version += 1;
    for (const listener of listeners) listener();
  }
  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  return { world, change, subscribe };
});

vi.mock("@/components/ui/agent-spinning-dots", () => ({
  MutedAgentSpinner: () => <span data-testid="spinner" />,
}));

vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

vi.mock("@/hooks/home/use-history-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHistoryQuery: (params: UseHistoryQueryParams) => {
      useSyncExternalStore(fakes.subscribe, () => fakes.world.version);
      fakes.world.searches.push(params);
      return {
        data: { items: fakes.world.tasks.items },
        hasNextPage: fakes.world.tasks.hasNextPage,
        isFetchingNextPage: fakes.world.tasks.isFetchingNextPage,
        isPending: fakes.world.tasks.isPending,
        cloudPagePending: fakes.world.tasks.cloudPagePending,
        error: fakes.world.tasks.error,
        fetchNextPage: fakes.world.fetchNextPage,
        refetch: fakes.world.refetch,
      };
    },
  };
});

vi.mock("@/hooks/environment/use-configuration-host-list-query", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useConfigurationHostListQuery: () => {
      useSyncExternalStore(fakes.subscribe, () => fakes.world.version);
      return { data: { hosts: fakes.world.hosts }, error: null };
    },
  };
});

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  // The picker's list, which can be behind the directory itself.
  useHostDirectoryList: () => ({ data: [] }),
}));

vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    directory: {
      snapshot: () => fakes.world.directory.map((hostId) => ({ hostId })),
    },
  }),
}));

vi.mock("@/hooks/host/use-composer-surface-host-pin", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useLandingDraftHostPin: () => ({
      resolvedHostId: useSyncExternalStore(
        fakes.subscribe,
        () => fakes.world.composerHostId,
      ),
    }),
  };
});

vi.mock("@/components/task-bots/use-usage-bot-status", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHeldTaskStatus: () => {
      useSyncExternalStore(fakes.subscribe, () => fakes.world.version);
      return fakes.world.status;
    },
  };
});

vi.mock("../held-task-session", async () => {
  const { useEffect } = await import("react");
  return {
    HeldTaskSession: (props: { taskId: string; children: React.ReactNode }) => {
      useEffect(() => {
        fakes.world.heldTaskIds.push(props.taskId);
        return () => {
          fakes.world.heldTaskIds.splice(
            fakes.world.heldTaskIds.indexOf(props.taskId),
            1,
          );
        };
      }, [props.taskId]);
      return props.children;
    },
  };
});

vi.mock("@/lib/bots-in-tasks/start-thread", () => ({
  draftTaskBot: fakes.world.draftTaskBot,
}));
vi.mock("@/stores/task-bots/chat-draft-store", () => ({
  closeChatDraft: fakes.world.closeChatDraft,
}));
vi.mock("@/hooks/composer/use-send-once-ready", () => ({
  sendDraftOnceReady: fakes.world.sendDraftOnceReady,
}));
vi.mock("@/hooks/host/use-start-host-landing-draft", async (load) => ({
  ...(await load<typeof import("@/hooks/host/use-start-host-landing-draft")>()),
  installHostLandingDraft: fakes.world.installHostLandingDraft,
  openHostLandingDraft: fakes.world.openHostLandingDraft,
}));
vi.mock("@/lib/settings-navigation", () => ({
  closeSystemOverlay: fakes.world.closeSystemOverlay,
}));
vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: fakes.world.activateTabIntent,
  openEpicTabIntent: (input: { epicId: string }) => input,
}));
vi.mock("@/lib/bots-in-tasks/open-task-pane", () => ({
  openInBotsPane: fakes.world.openInBotsPane,
}));

function task(
  epicId: string,
  title: string,
  overrides: Partial<HistoryItem>,
): HistoryItem {
  return historyTask(epicId, title, overrides);
}

const EDITABLE = [
  task("task-release", "Ship the release", { permissionRole: "owner" }),
  task("task-nightly", "Fix the nightly run", { permissionRole: "editor" }),
];

const TEAM = { id: "team-1", name: "Team" };

function botTab(id: string): ChatDraftTileRef {
  return {
    type: "chat-draft",
    id,
    instanceId: `instance-${id}`,
    hostId: "host-a",
    name: "bot",
  };
}

function givenTasks(items: readonly HistoryItem[]): void {
  fakes.world.tasks.items = [...items];
}

function givenComputers(
  hosts: readonly Hosts[],
  composerHostId: string | null,
  deadHostIds: readonly string[],
) {
  fakes.world.hosts = hosts.map((host) => ({ ...host }));
  fakes.world.composerHostId = composerHostId;
  const authority = mountTestSelectionAuthority({
    hosts: hosts.map(({ hostId }) => ({
      hostId,
      kind: "remote",
      teamOwned: false,
      route: "relay",
    })),
    readyComputers: hosts.map(({ hostId }) => hostId),
  });
  for (const hostId of deadHostIds) {
    authority.reportIncompatible(hostId, {
      code: "PROTOCOL_MAJOR_MISMATCH",
      hostVersion: "1.1.4",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    });
  }
}

function settle(change: () => void): void {
  act(() => {
    change();
    fakes.change();
  });
}

function mount(message: string) {
  const onClose = vi.fn<() => void>();
  render(
    <NewBotWindow
      environmentId={ENVIRONMENT_ID}
      message={message}
      opener={null}
      onClose={onClose}
    />,
  );
  return { onClose };
}

const lastSearch = (): UseHistoryQueryParams["search"] =>
  fakes.world.searches[fakes.world.searches.length - 1].search;

async function chooseTask(title: string): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: title }));
}

const sendButton = (): HTMLElement =>
  screen.getByRole("button", { name: "Send" });
const closeButton = () =>
  userEvent.click(screen.getByRole("button", { name: "Close" }));
const question = () =>
  screen.queryByRole("dialog", { name: "Discard unsaved changes?" });
const firstMessage = (): HTMLTextAreaElement =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "First message" });

/** A promise the test settles when it decides the draft is saved. */
function held<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  const { world } = fakes;
  world.version = 0;
  world.directory = ["host-a"];
  world.tasks.items = [];
  world.tasks.hasNextPage = false;
  world.tasks.isFetchingNextPage = false;
  world.tasks.isPending = false;
  world.tasks.cloudPagePending = false;
  world.tasks.error = null;
  world.status = "ready";
  world.hosts = [];
  world.composerHostId = null;
  world.searches.length = 0;
  world.heldTaskIds.length = 0;
  for (const spy of [
    world.fetchNextPage,
    world.refetch,
    world.draftTaskBot,
    world.closeChatDraft,
    world.sendDraftOnceReady,
    world.installHostLandingDraft,
    world.openHostLandingDraft,
    world.closeSystemOverlay,
    world.activateTabIntent,
    world.openInBotsPane,
  ])
    spy.mockReset();
  world.refetch.mockResolvedValue(undefined);
  world.closeChatDraft.mockResolvedValue(undefined);
  world.installHostLandingDraft.mockReturnValue("landing-draft");
  world.activateTabIntent.mockReturnValue(true);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Owner", email: "owner@example.com" },
  });
  useSettingsStore.setState({ defaultPermission: "auto" });
});

afterEach(() => {
  cleanup();
});

describe("NewBotWindow: choosing a task", () => {
  it("shows compact activity for duplicate titles without changing their names or choice", async () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    givenComputers([{ hostId: "host-a", reachable: true }], "host-a", []);
    givenTasks([
      task("task-newer", "Repeated task", {
        updatedAtMs: now - 4 * day,
        recentAtMs: now - 2 * 60 * 60 * 1000,
        permissionRole: "owner",
      }),
      task("task-older", "Repeated task", {
        updatedAtMs: now - 3 * day,
        recentAtMs: undefined,
        permissionRole: "owner",
      }),
    ]);
    mount("Look into it");

    const duplicateButtons = screen.getAllByRole("button", {
      name: "Repeated task",
    });
    expect(duplicateButtons).toHaveLength(2);
    within(duplicateButtons[0]).getByText("2h");
    within(duplicateButtons[1]).getByText("3d");
    screen.getByRole("button", { name: "New task" });

    await userEvent.click(duplicateButtons[1]);

    expect(fakes.world.heldTaskIds).toEqual(["task-older"]);
  });

  it("lists only the editable tasks, and asks for this environment's", () => {
    givenTasks([
      ...EDITABLE,
      task("task-none", "No role", { permissionRole: null }),
      {
        ...task("phase-1", "A phase", { permissionRole: "owner" }),
        taskType: "phase",
      },
    ]);
    mount("Look into it");

    expect(screen.getByRole("dialog", { name: "New bot: choose a task" }));
    screen.getByRole("button", { name: "Ship the release" });
    screen.getByRole("button", { name: "Fix the nightly run" });
    for (const hidden of ["No role", "A phase"])
      expect(screen.queryByRole("button", { name: hidden })).toBeNull();
    expect(lastSearch().environmentIds).toEqual([ENVIRONMENT_ID]);
  });

  it("puts what is typed in the search into the request", async () => {
    givenTasks(EDITABLE);
    mount("Look into it");

    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search tasks" }),
      "nightly",
    );

    expect(lastSearch().query).toBe("nightly");
    expect(lastSearch().environmentIds).toEqual([ENVIRONMENT_ID]);
  });
});

describe("NewBotWindow: a page with few editable tasks", () => {
  it("loads the next page without a scroll", () => {
    givenTasks([task("task-none", "No role", { permissionRole: null })]);
    fakes.world.tasks.hasNextPage = true;
    mount("Look into it");

    expect(fakes.world.fetchNextPage).toHaveBeenCalledOnce();

    settle(() => {
      fakes.world.tasks.isFetchingNextPage = true;
    });
    settle(() => {
      fakes.world.tasks.isFetchingNextPage = false;
      fakes.world.tasks.hasNextPage = true;
      fakes.world.tasks.items = [...EDITABLE];
    });
    expect(fakes.world.fetchNextPage).toHaveBeenCalledTimes(2);
  });

  it("stops asking once the page holds enough tasks to scroll", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      task(`task-${index}`, `Task ${index}`, { permissionRole: "owner" }),
    );
    givenTasks(many);
    fakes.world.tasks.hasNextPage = true;
    mount("Look into it");

    expect(fakes.world.fetchNextPage).not.toHaveBeenCalled();
  });

  it("does not ask again after a page fails", () => {
    givenTasks([task("task-none", "No role", { permissionRole: null })]);
    fakes.world.tasks.hasNextPage = true;
    mount("Look into it");
    expect(fakes.world.fetchNextPage).toHaveBeenCalledOnce();

    settle(() => {
      fakes.world.tasks.isFetchingNextPage = true;
    });
    settle(() => {
      fakes.world.tasks.isFetchingNextPage = false;
      fakes.world.tasks.error = new Error("the page failed");
    });

    expect(fakes.world.fetchNextPage).toHaveBeenCalledOnce();
    screen.getByText("Couldn't load tasks.");
  });
});

describe("NewBotWindow: what the list says", () => {
  const COMPUTER: Hosts = { hostId: "host-a", reachable: true };

  interface Case {
    readonly name: string;
    readonly given: () => void;
    readonly says: () => void;
  }

  const CASES: readonly Case[] = [
    {
      name: "while the tasks are being read",
      given: () => {
        fakes.world.tasks.isPending = true;
      },
      says: () => expect(screen.getByTestId("spinner")).toBeTruthy(),
    },
    {
      name: "when reading the tasks failed",
      given: () => {
        fakes.world.tasks.error = new Error("read failed");
      },
      says: () => expect(screen.getByText("Couldn't load tasks.")).toBeTruthy(),
    },
    {
      name: "when the search matches nothing",
      given: () => undefined,
      says: () => expect(screen.getByText("No matching tasks")).toBeTruthy(),
    },
  ];

  it.each(CASES)("keeps New task available $name", async (state) => {
    givenComputers([COMPUTER], "host-a", []);
    state.given();
    mount("Look into it");
    if (state.name === "when the search matches nothing")
      await userEvent.type(
        screen.getByRole("searchbox", { name: "Search tasks" }),
        "zzz",
      );

    state.says();
    expect(screen.getByRole("button", { name: "New task" })).toBeTruthy();
  });

  it("retries the read from Retry", async () => {
    fakes.world.tasks.error = new Error("read failed");
    mount("Look into it");

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(fakes.world.refetch).toHaveBeenCalledOnce();
  });

  it("offers no New task without a reachable computer, and says no task matches", () => {
    givenComputers([{ hostId: "host-a", reachable: false }], null, []);
    mount("Look into it");

    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
    screen.getByText("No matching tasks");
  });

  it("lists New task as the last row", () => {
    givenComputers([COMPUTER], "host-a", []);
    givenTasks(EDITABLE);
    mount("Look into it");

    const rows = screen
      .getAllByRole("button")
      .map((row) => row.getAttribute("aria-label") ?? row.textContent)
      .filter((name) => name !== "Close");
    expect(rows).toEqual([
      "Ship the release",
      "Fix the nightly run",
      "New task",
    ]);
  });
});

describe("NewBotWindow: the computer New task uses", () => {
  const CASES: ReadonlyArray<{
    readonly name: string;
    readonly hosts: readonly Hosts[];
    readonly composerHostId: string | null;
    /** Reachable or not, the computers whose lease is dead. */
    readonly dead: readonly string[];
    readonly uses: string;
  }> = [
    {
      name: "the composer's own, when it is reachable and in the environment",
      hosts: [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: true },
      ],
      composerHostId: "host-b",
      dead: [],
      uses: "host-b",
    },
    {
      name: "the first reachable one when the composer's is not in the environment",
      hosts: [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: true },
      ],
      composerHostId: "host-elsewhere",
      dead: [],
      uses: "host-a",
    },
    {
      name: "the first reachable one when the composer's is unreachable",
      hosts: [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: false },
      ],
      composerHostId: "host-b",
      dead: [],
      uses: "host-a",
    },
    {
      name: "the first reachable one, skipping one that is not, with no composer",
      hosts: [
        { hostId: "host-a", reachable: false },
        { hostId: "host-b", reachable: true },
      ],
      composerHostId: null,
      dead: [],
      uses: "host-b",
    },
    {
      name: "the second, when the first one's lease is dead",
      hosts: [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: true },
      ],
      composerHostId: null,
      dead: ["host-a"],
      uses: "host-b",
    },
    {
      name: "another, when the composer's own has a dead lease",
      hosts: [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: true },
      ],
      composerHostId: "host-b",
      dead: ["host-b"],
      uses: "host-a",
    },
  ];

  it("starts a new task on the computer picked while the task list was open", async () => {
    givenComputers(
      [
        { hostId: "host-a", reachable: true },
        { hostId: "host-b", reachable: true },
      ],
      "host-a",
      [],
    );
    mount("Look into it");
    settle(() => {
      fakes.world.composerHostId = "host-b";
    });
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await userEvent.click(sendButton());
    expect(fakes.world.installHostLandingDraft.mock.calls[0][0]).toMatchObject({
      hostId: "host-b",
    });
  });

  it.each(CASES)("uses $name", async (given) => {
    givenComputers(given.hosts, given.composerHostId, given.dead);
    mount("Look into it");

    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    await userEvent.click(sendButton());

    expect(fakes.world.installHostLandingDraft).toHaveBeenCalledOnce();
    expect(fakes.world.installHostLandingDraft.mock.calls[0][0]).toMatchObject({
      hostId: given.uses,
    });
  });

  it("offers no New task when every reachable computer's lease is dead", () => {
    const hosts = [
      { hostId: "host-a", reachable: true },
      { hostId: "host-b", reachable: true },
    ];
    givenComputers(hosts, "host-a", ["host-a", "host-b"]);
    mount("Look into it");

    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });
});

describe("NewBotWindow: the message step", () => {
  it("opens with the message it was given, on the chosen task", async () => {
    givenTasks(EDITABLE);
    mount("Look into it");

    await chooseTask("Ship the release");

    expect(
      screen.getByRole("dialog", { name: /New bot/u }).textContent,
    ).toContain("Ship the release");
    expect(firstMessage().value).toBe("Look into it");
    expect(fakes.world.heldTaskIds).toEqual(["task-release"]);
  });

  it("keeps the search, the text and the permission through Back", async () => {
    givenTasks(EDITABLE);
    mount("Look into it");
    await userEvent.type(
      screen.getByRole("searchbox", { name: "Search tasks" }),
      "ship",
    );
    await chooseTask("Ship the release");
    await userEvent.type(firstMessage(), " today");
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Auto/u }), {
      button: 0,
    });
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: /Full access/u }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(fakes.world.heldTaskIds).toEqual([]);
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", { name: "Search tasks" })
        .value,
    ).toBe("ship");
    await chooseTask("Ship the release");
    expect(firstMessage().value).toBe("Look into it today");
    screen.getByRole("button", { name: /^Full access/u });
  });

  it("starts from the person's default permission", async () => {
    useSettingsStore.setState({ defaultPermission: "full_access" });
    givenTasks(EDITABLE);
    mount("Look into it");

    await chooseTask("Ship the release");

    expect(screen.getByRole("button", { name: /^Full access/u })).toBeTruthy();
  });

  it("turns Send off for an empty message", async () => {
    givenTasks(EDITABLE);
    mount("");
    await chooseTask("Ship the release");
    expect(sendButton().hasAttribute("disabled")).toBe(true);

    await userEvent.type(firstMessage(), "   ");
    expect(sendButton().hasAttribute("disabled")).toBe(true);

    await userEvent.type(firstMessage(), "go");
    expect(sendButton().hasAttribute("disabled")).toBe(false);
  });
});

describe("NewBotWindow: sending into a task", () => {
  async function openTask(message: string) {
    givenTasks(EDITABLE);
    const window = mount(message);
    await chooseTask("Ship the release");
    return window;
  }

  it("saves the written message as one draft for two quick presses", async () => {
    const saving = held<ChatDraftTileRef>();
    fakes.world.draftTaskBot.mockReturnValue(saving.promise);
    await openTask("Look into it");

    const button = sendButton();
    act(() => {
      button.click();
      button.click();
    });

    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
    const [taskId, message] = fakes.world.draftTaskBot.mock.calls[0];
    expect(taskId).toBe("task-release");
    expect(message).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Look into it" }],
        },
      ],
    });
    await act(() => {
      saving.resolve(botTab("bot-draft"));
      return Promise.resolve();
    });
    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
  });

  it("asks for the send with the chosen permission, then leaves Settings for the bot", async () => {
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    fakes.world.sendDraftOnceReady.mockImplementation(() => {
      fakes.world.calls.push("ask");
    });
    fakes.world.closeSystemOverlay.mockImplementation(() => {
      fakes.world.calls.push("close");
    });
    fakes.world.activateTabIntent.mockImplementation(() => {
      fakes.world.calls.push("task");
      return true;
    });
    fakes.world.openInBotsPane.mockImplementation(() => {
      fakes.world.calls.push("bot");
    });
    fakes.world.calls.length = 0;
    const { onClose } = await openTask("Look into it");
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Auto/u }), {
      button: 0,
    });
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: /Full access/u }),
    );

    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledWith(
      "bot-draft",
      "full_access",
      { hostId: "host-a", owner: null },
    );
    expect(fakes.world.calls).toEqual(["ask", "close", "task", "bot"]);
    expect(fakes.world.activateTabIntent.mock.calls[0][1]).toEqual({
      epicId: "task-release",
      focus: undefined,
    });
    expect(fakes.world.openInBotsPane).toHaveBeenCalledWith(
      "task-release",
      botTab("bot-draft"),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    { title: "has another owner by then", team: TEAM, changed: true },
    { title: "has the same owner", team: null, changed: false },
  ])(
    "sends for the computer's owner at the press when it $title",
    async ({ team, changed }) => {
      installHostDirectoryRows([sandboxHostEntry("host-a", null)]);
      const saving = held<ChatDraftTileRef>();
      fakes.world.draftTaskBot.mockReturnValue(saving.promise);
      await openTask("Look into it");
      await userEvent.click(sendButton());

      installHostDirectoryRows([sandboxHostEntry("host-a", team)]);
      await act(() => {
        saving.resolve(botTab("bot-draft"));
        return Promise.resolve();
      });

      expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
      const [, , host] = fakes.world.sendDraftOnceReady.mock.calls[0];
      expect(hostOwnerChanged(host.owner, "host-a")).toBe(changed);
      resetHostDirectoryRows();
    },
  );

  it("has no owner to compare when its computer was not known at the press", async () => {
    fakes.world.directory = [];
    resetHostDirectoryRows();
    onTestFinished(resetHostDirectoryRows);
    const saving = held<ChatDraftTileRef>();
    fakes.world.draftTaskBot.mockReturnValue(saving.promise);
    await openTask("Look into it");
    await userEvent.click(sendButton());

    installHostDirectoryRows([sandboxHostEntry("host-a", TEAM)]);
    await act(() => {
      saving.resolve(botTab("bot-draft"));
      return Promise.resolve();
    });

    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledExactlyOnceWith(
      "bot-draft",
      "auto",
      { hostId: "host-a", owner: null },
    );
  });

  it("waits for the task to be read when Send is pressed early, then sends once", async () => {
    fakes.world.status = "pending";
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await openTask("Look into it");

    await userEvent.click(sendButton());
    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(sendButton().hasAttribute("disabled")).toBe(true);
    expect(firstMessage().readOnly).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    settle(() => {
      fakes.world.status = "ready";
    });
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says it could not start when the task cannot be read, keeps the text, and sends on a second Send", async () => {
    fakes.world.status = "pending";
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await openTask("Look into it");
    await userEvent.type(firstMessage(), " now");
    await userEvent.click(sendButton());

    settle(() => {
      fakes.world.status = "failed";
    });

    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't start this bot. Try again.",
    );
    expect(firstMessage().value).toBe("Look into it now");
    expect(firstMessage().readOnly).toBe(false);
    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    settle(() => {
      fakes.world.status = "ready";
    });
    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(screen.queryByRole("alert")).toBeNull();
    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says it could not start when the draft cannot be saved, keeps the text, and sends on a second Send", async () => {
    fakes.world.draftTaskBot.mockRejectedValueOnce(new Error("not saved"));
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await openTask("Look into it");

    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't start this bot. Try again.",
    );
    expect(firstMessage().value).toBe("Look into it");
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(fakes.world.closeSystemOverlay).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).toHaveBeenCalledTimes(2);
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    {
      way: "the window closes",
      leave: () => {
        cleanup();
        return Promise.resolve();
      },
    },
    {
      way: "Back is pressed",
      leave: () =>
        userEvent.click(screen.getByRole("button", { name: "Back" })),
    },
  ])(
    "leaves no draft and opens nothing when $way while the draft is saved",
    async ({ leave }) => {
      const saving = held<ChatDraftTileRef>();
      fakes.world.draftTaskBot.mockReturnValue(saving.promise);
      const { onClose } = await openTask("Look into it");
      await userEvent.click(sendButton());
      expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();

      await leave();
      await act(() => {
        saving.resolve(botTab("bot-draft"));
        return Promise.resolve();
      });

      expect(fakes.world.closeChatDraft).toHaveBeenCalledExactlyOnceWith(
        USER_ID,
        "bot-draft",
      );
      expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
      expect(fakes.world.closeSystemOverlay).not.toHaveBeenCalled();
      expect(fakes.world.activateTabIntent).not.toHaveBeenCalled();
      expect(fakes.world.openInBotsPane).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("leaves no draft and keeps the discard question open when Close is pressed while the draft is saved", async () => {
    const saving = held<ChatDraftTileRef>();
    fakes.world.draftTaskBot.mockReturnValue(saving.promise);
    const { onClose } = await openTask("Look into it");
    await userEvent.type(firstMessage(), " today");
    await userEvent.click(sendButton());
    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();

    await closeButton();
    expect(question()).toBeTruthy();
    await act(() => {
      saving.resolve(botTab("bot-draft"));
      return Promise.resolve();
    });

    expect(fakes.world.closeChatDraft).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      "bot-draft",
    );
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(fakes.world.closeSystemOverlay).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("goes back while Send waits for the task, sends nothing when it is read later, and keeps the text and permission", async () => {
    fakes.world.status = "pending";
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await openTask("Look into it");
    await userEvent.type(firstMessage(), " today");
    fireEvent.pointerDown(screen.getByRole("button", { name: /^Auto/u }), {
      button: 0,
    });
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: /Full access/u }),
    );
    await userEvent.click(sendButton());
    expect(sendButton().hasAttribute("disabled")).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    screen.getByRole("searchbox", { name: "Search tasks" });
    settle(() => {
      fakes.world.status = "ready";
    });
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(fakes.world.activateTabIntent).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await chooseTask("Ship the release");
    expect(firstMessage().value).toBe("Look into it today");
    expect(firstMessage().readOnly).toBe(false);
    screen.getByRole("button", { name: /^Full access/u });
    expect(sendButton().hasAttribute("disabled")).toBe(false);

    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("NewBotWindow: sending into a new task", () => {
  it("writes a landing draft on the computer, asks for its send and opens it", async () => {
    givenComputers([{ hostId: "host-a", reachable: true }], "host-a", []);
    const { onClose } = mount("Look into it");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    within(screen.getByRole("dialog")).getByText("New task");

    await userEvent.click(sendButton());

    expect(fakes.world.installHostLandingDraft).toHaveBeenCalledWith({
      hostId: "host-a",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Look into it" }],
          },
        ],
      },
      requirePublishedLease: true,
      restoreWorkspace: true,
    });
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledWith(
      "landing-draft",
      "auto",
      { hostId: "host-a", owner: null },
    );
    expect(fakes.world.closeSystemOverlay).toHaveBeenCalledOnce();
    expect(fakes.world.openHostLandingDraft.mock.calls[0][1]).toBe(
      "landing-draft",
    );
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("says it could not start, keeps the text and opens nothing when the computer takes no draft", async () => {
    fakes.world.installHostLandingDraft.mockReturnValueOnce(null);
    givenComputers([{ hostId: "host-a", reachable: true }], "host-a", []);
    const { onClose } = mount("Look into it");
    await userEvent.click(screen.getByRole("button", { name: "New task" }));

    await userEvent.click(sendButton());

    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't start this bot. Try again.",
    );
    expect(firstMessage().value).toBe("Look into it");
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(fakes.world.closeSystemOverlay).not.toHaveBeenCalled();
    expect(fakes.world.openHostLandingDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(sendButton());

    expect(fakes.world.openHostLandingDraft).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("NewBotWindow: closing", () => {
  it("closes from Escape", async () => {
    givenTasks(EDITABLE);
    const { onClose } = mount("Look into it");

    await userEvent.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledOnce();
  });

  async function changeMessage() {
    givenTasks(EDITABLE);
    const window = mount("Look into it");
    await chooseTask("Ship the release");
    await userEvent.type(firstMessage(), " today");
    return window;
  }

  it.each([
    { way: "the close button", close: closeButton },
    { way: "Escape", close: () => userEvent.keyboard("{Escape}") },
  ])(
    "asks before $way discards a changed message, keeping it on Cancel",
    async ({ close }) => {
      const { onClose } = await changeMessage();

      await close();
      expect(question()).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(question()).toBeNull();
      expect(firstMessage().value).toBe("Look into it today");
      expect(onClose).not.toHaveBeenCalled();

      await close();
      await userEvent.click(
        screen.getByRole("button", { name: "Discard changes" }),
      );
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it("asks after Back to the list of tasks too", async () => {
    const { onClose } = await changeMessage();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    await closeButton();

    expect(question()).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    {
      message: "an unchanged",
      edit: () => Promise.resolve(),
    },
    {
      message: "an emptied",
      edit: () => userEvent.clear(firstMessage()),
    },
  ])("closes without a question on $message message", async ({ edit }) => {
    givenTasks(EDITABLE);
    const { onClose } = mount("Look into it");
    await chooseTask("Ship the release");
    await edit();

    await closeButton();

    expect(question()).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("stops waiting on a slow task when Close asks to discard, stays editable on Cancel, and sends on Send", async () => {
    fakes.world.status = "pending";
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await changeMessage();

    await userEvent.click(sendButton());
    expect(sendButton().hasAttribute("disabled")).toBe(true);

    await closeButton();
    expect(question()).toBeTruthy();

    settle(() => {
      fakes.world.status = "ready";
    });
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(question()).toBeNull();
    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(firstMessage().value).toBe("Look into it today");
    expect(firstMessage().readOnly).toBe(false);

    await userEvent.click(sendButton());
    await act(() => Promise.resolve());

    expect(fakes.world.draftTaskBot).toHaveBeenCalledOnce();
    expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("discards without sending when Escape asks to discard while waiting on a slow task", async () => {
    fakes.world.status = "pending";
    fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
    const { onClose } = await changeMessage();
    await userEvent.click(sendButton());

    await userEvent.keyboard("{Escape}");
    expect(question()).toBeTruthy();

    settle(() => {
      fakes.world.status = "ready";
    });
    await act(() => Promise.resolve());
    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" }),
    );

    expect(fakes.world.draftTaskBot).not.toHaveBeenCalled();
    expect(fakes.world.sendDraftOnceReady).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  function HostOpener() {
    const newBot = useNewBotWindow();
    const openerRef = useRef<HTMLButtonElement | null>(null);
    return (
      <button
        ref={openerRef}
        type="button"
        onClick={() =>
          newBot?.open({
            environmentId: ENVIRONMENT_ID,
            message: "Look into it",
            opener: openerRef.current,
          })
        }
      >
        Open new bot
      </button>
    );
  }

  it.each([
    { place: "an existing task", row: "Ship the release" },
    { place: "a new task", row: "New task" },
  ])(
    "closes NewBotWindowHost cleanly on Send into $place after editing without asking to discard",
    async ({ row }) => {
      fakes.world.draftTaskBot.mockResolvedValue(botTab("bot-draft"));
      givenTasks(EDITABLE);
      givenComputers([{ hostId: "host-a", reachable: true }], "host-a", []);
      render(
        <NewBotWindowHost>
          <HostOpener />
        </NewBotWindowHost>,
      );

      const opener = screen.getByRole("button", { name: "Open new bot" });
      await userEvent.click(opener);
      await chooseTask(row);
      await userEvent.type(firstMessage(), " today");
      await userEvent.click(sendButton());
      await act(() => Promise.resolve());

      expect(fakes.world.sendDraftOnceReady).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).toBeNull();
      // Settings may be a tab that stays: the new bot's chat has the focus.
      expect(document.activeElement).not.toBe(opener);
    },
  );
});
