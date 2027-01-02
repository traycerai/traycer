import { TASK_MOVE_TIMEOUT_MS } from "@traycer-clients/shared/host-client/task-move";
import { toast as notification } from "sonner";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import { foldUnicodeCi } from "@traycer/protocol/common/mysql-unicode-ci";
import type {
  TaskMove,
  TaskMovePlan,
  TaskMovePreviewResponse,
} from "@traycer/protocol/host/epic/task-move-cloud";
import type { TaskMovePreviewRead } from "@/hooks/task-move/use-task-move-calls";
import type { MoveChat } from "@/lib/task-move/task-move-facts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import type { MovePlaceLabel } from "@/lib/task-move/task-move-overview";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  moveDraftKey,
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import {
  buildMoveOverview,
  INITIAL_MOVE_CHOICES,
  type MoveChoices,
  type MoveInputs,
} from "@/lib/task-move/task-move-facts";
import {
  INPUTS,
  LARGE_MOVE,
  surroundingsOf,
  baseMove,
  MINI,
  LAPTOP,
} from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  source: { kind: "personal", name: "Personal" } as MovePlaceLabel | null,
  refreshDestinationSetup: vi.fn(),
  sourceAdminNames: [] as string[],
  targetAdminNames: [] as string[],
  targetAdmin: false,
  targetEditor: false,
  sourceCanEdit: false,
  removedHostIds: new Set<string>(),
  localNotInPersonal: false,
  sharingReachable: true,
  recheckingSources: false,
  readsLoading: false,
  pathname: "/",
  search: "",
  navigate: vi.fn(),
  activate: vi.fn(),
}));
const auth = {
  ...signalSource("user-me").auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: "user-me",
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => harness.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string; readonly search: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: harness.pathname, search: harness.search },
    }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth }),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: harness.activate,
}));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: (section: string) => {
    harness.navigate(section);
    return true;
  },
  navigateToSettingsAnchor: (section: string, anchor: string) => {
    harness.navigate(section, anchor);
    return true;
  },
  closeSystemOverlay: vi.fn(),
}));
vi.mock("@/hooks/task-move/use-task-move-navigation", () => ({
  useTaskMoveNavigation: () => vi.fn(),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    useTaskPanelViewReachable: (view: string) =>
      view === "sharing" ? harness.sharingReachable : true,
  }),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    source: harness.source,
    loading: harness.readsLoading,
    recheckingSources: harness.recheckingSources,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
    sourceAdminNames: harness.sourceAdminNames,
    targetAdminNames: harness.targetAdminNames,
    targetAdmin: harness.targetAdmin,
    targetEditor: harness.targetEditor,
    sourceCanEdit: harness.sourceCanEdit,
    removedHostIds: harness.removedHostIds,
    localNotInPersonal: harness.localNotInPersonal,
  }),
}));

vi.mock("../task-move-setup-strip", async (original) => {
  const module = await original<typeof import("../task-move-setup-strip")>();
  return {
    ...module,
    TaskMoveSetup: ({ render }: Parameters<typeof module.TaskMoveSetup>[0]) =>
      render(
        { items: [], unavailableNote: null, summaryText: "" },
        {
          onOpenSecrets: vi.fn(),
          onOpenConnectors: vi.fn(),
          onOpenBot: vi.fn(),
          onOpenBotSettings: vi.fn(),
          onDismiss: vi.fn(),
        },
        INPUTS.teamName,
      ),
  };
});
const { TaskMoveEnd } = await import("../task-move-end");
const { TaskMoveSurfaceLayer } = await import("../task-move-moving");
const { TaskMoveDialogHost } = await import("../task-move-dialog");
let queryClient: QueryClient;

function reviewDialog() {
  return (
    <QueryClientProvider client={queryClient}>
      <TaskMoveDialogHost />
    </QueryClientProvider>
  );
}
function openReview() {
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
}

function mount() {
  const view = render(reviewDialog());
  openReview();
  return view;
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  useAuthStore.setState({ status: "signed-in" });
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
  harness.inputs = {
    ...INPUTS,
    sources: INPUTS.sources.filter((source) => source.state === "ok"),
  };
  harness.source = { kind: "personal", name: "Personal" };
  harness.refreshDestinationSetup.mockReset();
  harness.refreshDestinationSetup.mockResolvedValue(true);
  harness.sourceAdminNames = [];
  harness.targetAdminNames = [];
  harness.targetAdmin = false;
  harness.targetEditor = false;
  harness.sourceCanEdit = false;
  harness.removedHostIds.clear();
  harness.localNotInPersonal = false;
  harness.sharingReachable = true;
  harness.recheckingSources = false;
  harness.readsLoading = false;
  harness.pathname = "/";
  harness.search = "";
  useSettingsEnvironmentPickStore.getState().setPick(null);
  harness.navigate.mockReset();
  harness.activate.mockReset();
  useTaskMoveSetupStore.setState((state) => ({
    ...state,
    records: new Map(),
    dismissedKeys: new Set(),
  }));
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  harness.taskMove.mockReset();
  harness.taskMove.mockImplementation((call) =>
    Promise.resolve(
      call.op === "preview"
        ? { kind: "preview", preview: harness.inputs?.preview ?? null }
        : { kind: "move", move: null, startsAllowed: true },
    ),
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTaskMoveDialogStore.getState().reset();
  const setup = useTaskMoveSetupStore.getState();
  useTaskMoveSetupStore.setState({
    ...setup,
    records: new Map(),
    dismissedKeys: new Set(),
  });
});

async function continueMove(user: UserEvent) {
  const button = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  await user.click(button);
}

// These inventories have at most one worker level. Match options before
// checking visibility, then check identities of the chats that would move.
function clashPreview(
  chats: readonly MoveChat[],
  plan: TaskMovePlan,
  held: ReadonlySet<string>,
): TaskMovePreviewResponse {
  const base = INPUTS.preview;
  if (!base) throw new Error("expected preview");
  const key = (id: string) => foldUnicodeCi(id, "collapse");
  const rows = chats.filter(
    (chat) => chat.ownerUserId !== INPUTS.environmentId,
  );
  const options = [
    ...plan.privateChatIds,
    ...plan.leaveChatIds,
    ...plan.cloudCopyChatIds,
  ];
  const clash = (chatId: string) => ({
    chatId,
    reason: "owner-clash" as const,
  });
  const ambiguous = options.filter(
    (id) => rows.filter((row) => key(row.chatId) === key(id)).length > 1,
  );
  if (ambiguous.length) return { ...base, blockingChats: ambiguous.map(clash) };
  const destinationIds = chats
    .filter((row) => row.ownerUserId === INPUTS.environmentId)
    .map((row) => row.chatId);
  const taken = new Set([...held, ...destinationIds].map(key));
  const ticked = new Set(plan.privateChatIds.map(key));
  const left = new Set(plan.leaveChatIds.map(key));
  const moving = new Set<string>();
  const byId = new Map(
    rows.map((row) => [row.ownerUserId + "\n" + key(row.chatId), row]),
  );
  const blockingChats = [];
  for (const chat of rows) {
    const root =
      chat.parentChatId === null
        ? chat
        : (byId.get(chat.ownerUserId + "\n" + key(chat.parentChatId)) ?? chat);
    const tickable = root.isPrivate && root.ownerUserId === INPUTS.viewerUserId;
    const moves =
      !left.has(key(root.chatId)) &&
      (!root.isPrivate || (tickable && ticked.has(key(root.chatId))));
    const id = key(chat.chatId);
    if (((moves || tickable) && taken.has(id)) || (moves && moving.has(id)))
      blockingChats.push(clash(chat.chatId));
    if (moves) moving.add(id);
  }
  return { ...base, blockingChats };
}

describe("task move review", () => {
  it("places the route above the review and permanent losses above the buttons", async () => {
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const dialog = screen.getByRole("dialog");
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const body = screen.getByTestId("task-move-overview");
    const strip = screen.getByTestId("task-move-choices-left");
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    if (!header || !footer) throw new Error("Missing move dialog bands");
    expect(header.tagName).toBe("DIV");
    expect(footer.tagName).toBe("DIV");
    expect(screen.getByRole("heading").textContent).toBe(
      "Move “Checkout latency”",
    );
    expect(header.textContent).toContain("Personal");
    expect(header.textContent).toContain("Acme Platform");
    expect(
      header.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      body.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      strip.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(strip.getAttribute("aria-live")).toBe("polite");
    expect(strip.textContent).toContain(
      "Earlier bot changes can’t be undone after the move.",
    );
    expect(
      Array.from(
        footer.querySelectorAll("button"),
        (button) => button.textContent,
      ),
    ).toEqual(["Cancel", "Move to Acme Platform"]);
  });

  it("renders mapped person, missing-owner, and loading route labels", async () => {
    harness.source = { kind: "person", name: "Alex Rivera" };
    const view = mount();
    await screen.findByRole("combobox", { name: "Computer" });
    const header = screen
      .getByRole("dialog")
      .querySelector('[data-slot="dialog-header"]');
    expect(header?.textContent).toContain("Alex Rivera");
    expect(header?.textContent).toContain("Acme Platform");
    expect(
      Array.from(
        header?.querySelectorAll("[aria-hidden=true]") ?? [],
        (el) => el.textContent,
      ),
    ).toContain("A");

    harness.source = null;
    view.rerender(reviewDialog());
    expect(header?.textContent).not.toContain("Personal");

    harness.source = { kind: "loading" };
    view.rerender(reviewDialog());
    expect(header?.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  });

  it("focuses the title on opening and keeps focus on the setup disclosure", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    const choice = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    await user.click(choice);
    expect(document.activeElement).toBe(choice);
    await continueMove(user);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
    const setup = screen.getByRole("button", { name: /To set up/ });
    await user.click(setup);
    expect(document.activeElement).toBe(setup);
    expect(setup.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps a suspended sandbox selectable and says moving will not wake it", async () => {
    const currentInputs = harness.inputs;
    if (currentInputs === null) throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...currentInputs,
      targets: [
        {
          hostId: "sandbox-1",
          label: "Build sandbox",
          sandbox: true,
          providerIds: null,
          off: false,
          sandboxState: "suspended",
        },
      ],
    };
    mount();
    expect(
      await screen.findByText(
        /Moving won’t wake it\. The first message to a bot does\./,
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("keeps Move guarded while the Computer changes and if the next refresh fails", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    const pendingPreview = Promise.withResolvers<unknown>();
    let previewCalls = 0;
    harness.inputs = {
      ...inputs,
      sources: INPUTS.sources,
      targets: [
        ...inputs.targets,
        {
          hostId: "host-secondary",
          label: "Review computer",
          sandbox: false,
          off: false,
          sandboxState: null,
          providerIds: null,
        },
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview") {
        previewCalls += 1;
        return previewCalls === 1
          ? Promise.resolve({ kind: "preview", preview: inputs.preview })
          : pendingPreview.promise;
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("radio", {
        name: /Move the saved copies/,
      }),
    );
    await continueMove(user);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByRole("combobox", { name: "Computer" }));
    await user.click(
      screen.getByRole("option", { name: /Review computerOnline/ }),
    );
    await waitFor(() => expect(previewCalls).toBeGreaterThan(1));
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    pendingPreview.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );

    const move = screen.getByTestId("task-move-start");
    move.focus();
    harness.taskMove.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: taskMoveQueryKeys.previews(),
      });
    });
    await screen.findByText("We couldn’t check this move");
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2 }),
    );
  });

  it("offers Check again in Stays when a source computer is unchecked", async () => {
    harness.inputs = INPUTS;
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: /Stays/ }));
    const computer = await screen.findByRole("group", { name: "Mac mini" });
    const refresh = Promise.withResolvers<boolean>();
    harness.refreshDestinationSetup.mockReturnValueOnce(refresh.promise);
    expect(computer.textContent).toContain("Off, not checked");
    const checkAgain = within(computer).getByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(
      await within(checkAgain).findByTestId("move-rechecking"),
    ).toBeTruthy();
    refresh.resolve(true);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-busy")).toBe("false"),
    );
  });

  function outdatedTeamInputs(): MoveInputs {
    const current = harness.inputs;
    if (current === null) throw new Error("expected loaded move inputs");
    return {
      ...current,
      direction: "team-to-team",
      sourceEnvironmentId: "env-source",
      targetTeamId: "team-target",
      teamName: "Target Team",
      environmentId: "env-target",
      chats: current.chats.map((chat) =>
        chat.chatId === "c-pool"
          ? {
              ...chat,
              ownerUserId: "env-source",
              publishedAt: 1_735_516_800_000,
            }
          : chat,
      ),
      sources: INPUTS.sources.map((source) =>
        source.hostId === MINI ? { ...source, state: "outdated" } : source,
      ),
    };
  }

  it("counts the destination team without an existing grant and keeps names out of computer labels", async () => {
    const inputs = outdatedTeamInputs();
    const name = "Dana Whitfield";
    harness.inputs = {
      ...inputs,
      targetMemberCount: 12,
      names: new Map([["user-me", name]]),
      targets: inputs.targets.map((target) => ({ ...target, label: name })),
      sources: inputs.sources.map((source) =>
        source.hostId === MINI
          ? { ...source, label: " " + name + " ", state: "off" }
          : source,
      ),
    };
    mount();
    const table = await screen.findByRole("table");
    expect(
      within(table).getByRole("row", { name: /Can open it/ }).textContent,
    ).toContain("Everyone in Target Team (12)");
    expect(
      within(table).getByRole("row", { name: /Bots run on/ }).textContent,
    ).not.toContain(name);
    expect(await screen.findByText("The computer is off.")).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /Stays/ }));
    const source = screen.getByRole("group", { name: "Another computer" });
    expect(source.textContent).toContain("Off, not checked");
  });

  it("distinguishes older saved copies from this year's copies", async () => {
    const year = new Date().getFullYear();
    harness.inputs = {
      ...INPUTS,
      chats: [year - 1, year].map((savedYear) => ({
        ...INPUTS.chats[2],
        title: "Copy " + String(year - savedYear),
        chatId: "copy-" + String(savedYear),
        publishedAt: new Date(savedYear, 4, 5, 11, 30).getTime(),
      })),
    };
    mount();
    await screen.findByText(new RegExp(`Saved 5 May ${year - 1}`));
    expect(screen.getByText(/Saved 5 May, 11:30/)).toBeTruthy();
  });

  it("requires consent before moving a private source team bot from an offline computer", async () => {
    const inputs = outdatedTeamInputs();
    harness.inputs = {
      ...inputs,
      chats: inputs.chats.map((chat) =>
        chat.chatId === "c-pool" ? { ...chat, isPrivate: true } : chat,
      ),
      sources: INPUTS.sources,
    };
    mount();
    const user = userEvent.setup();
    const tick = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved/,
    });
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(tick);
    const plan = await startMove(user);
    expect(plan.cloudCopyChatIds).toEqual(["c-pool"]);
    expect(plan.privateChatIds).toEqual([]);
  });

  it("does not call an unlisted team computer off or use the member's name", async () => {
    const inputs = outdatedTeamInputs();
    harness.inputs = {
      ...inputs,
      sources: inputs.sources.map((source) =>
        source.hostId === MINI
          ? { ...source, label: "", state: "unlisted" }
          : source,
      ),
    };
    mount();
    await screen.findByText("We couldn’t check this computer.");
    expect(screen.queryByText(/is off\./)).toBeNull();
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Check again" }));
    expect(harness.refreshDestinationSetup).toHaveBeenCalled();
  });

  it("requires fresh confirmation after a saved date changes and after closing", async () => {
    const teamInputs = outdatedTeamInputs();
    harness.inputs = teamInputs;
    const view = mount();
    const user = userEvent.setup();
    const savedCopy = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved/,
    });
    await user.click(savedCopy);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );

    harness.inputs = {
      ...teamInputs,
      chats: teamInputs.chats.map((chat) =>
        chat.chatId === "c-pool"
          ? { ...chat, publishedAt: 1_735_689_600_000 }
          : chat,
      ),
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const updatedCopy = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved on/,
    });
    await waitFor(() =>
      expect(updatedCopy.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(updatedCopy);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-target",
      teamName: "Target Team",
    });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const afterClose = await screen.findByRole("checkbox", {
      name: /Move Compare pool sizes as saved on/,
    });
    expect(afterClose.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it.each([
    "date",
    "unavailable",
    "repair-open",
    "quarantined",
    "transfer-open",
  ] as const)(
    "keeps an offline sync answer cleared after a copy change (%s)",
    async (change) => {
      const preview = INPUTS.preview;
      if (!preview) throw new Error("expected preview");
      const original = {
        ...INPUTS,
        chats: INPUTS.chats.map((chat) => ({
          ...chat,
          publishedAt: 1_735_689_600_000,
        })),
      };
      harness.inputs = original;
      const view = mount();
      const user = userEvent.setup();
      const radio = { name: /Move the saved copies/ };
      await user.click(await screen.findByRole("radio", radio));
      await continueMove(user);
      const move = screen.getByTestId("task-move-start");
      await waitFor(() => expect(move).toHaveProperty("disabled", false));
      if (change === "date") {
        harness.inputs = {
          ...original,
          chats: original.chats.map((chat) =>
            chat.chatId === "c-pool"
              ? { ...chat, publishedAt: 1_733_011_200_000 }
              : chat,
          ),
        };
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <TaskMoveDialogHost />
          </QueryClientProvider>,
        );
      } else {
        const reason = change === "unavailable" ? "no-synced-copy" : change;
        const refresh = async () => {
          await act(async () => {
            await queryClient.invalidateQueries({
              queryKey: taskMoveQueryKeys.previews(),
            });
          });
        };
        harness.inputs = {
          ...original,
          preview: {
            ...preview,
            blockingChats: [{ chatId: "c-pool", reason }],
          },
        };
        await refresh();
        await screen.findByText(/Stays with you, private/);
        expect(screen.queryByRole("radio", radio)).toBeNull();
        harness.inputs = original;
        await refresh();
      }
      expect(
        (await screen.findByRole("radio", radio)).getAttribute("aria-checked"),
      ).toBe("false");
      expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
    },
  );

  it.each(["radio", "checkbox"] as const)(
    "locks every review choice during start and keeps rows readable (%s)",
    async (kind) => {
      const user = userEvent.setup();
      const inputs = kind === "radio" ? INPUTS : outdatedTeamInputs();
      if (!inputs.preview) throw new Error("expected preview");
      harness.inputs = {
        ...inputs,
        preview: {
          ...inputs.preview,
          bindingImpacts: [
            {
              chatId: "c-api",
              provider: "slack",
              scopeLabel: "#eng",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      };
      const pending = Promise.withResolvers<unknown>();
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "start") return pending.promise;
        if (call.op === "preview")
          return Promise.resolve({
            kind: "preview",
            preview: harness.inputs?.preview,
          });
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      });
      mount();
      const answer = await screen.findByRole(kind, {
        name:
          kind === "radio"
            ? /Move the saved copies/
            : /Move Compare pool sizes as saved/,
      });
      await user.click(answer);
      if (kind === "radio") await continueMove(user);
      await user.click(
        screen.getByRole("button", { name: /Add private bots/ }),
      );
      const bot = screen.getByRole("checkbox", { name: /Flame graph scratch/ });
      await user.click(bot);
      const move = screen.getByTestId("task-move-start");
      await waitFor(() => expect(move).toHaveProperty("disabled", false));
      await user.click(move);
      await waitFor(() => expect(move).toHaveProperty("disabled", true));
      await user.click(screen.getByRole("button", { name: /To set up/ }));
      await user.click(screen.getByRole("button", { name: /Stays/ }));
      for (const control of [
        screen.getByRole("combobox", { name: "Computer" }),
        kind === "radio"
          ? screen.getByRole("button", { name: "Back" })
          : answer,
        bot,
        screen.getByRole("button", { name: "Connect now" }),
        ...screen.getAllByRole("button", { name: "Check again" }),
      ]) {
        expect(control).toHaveProperty("disabled", true);
      }
      await user.click(bot);
      expect(bot.getAttribute("aria-checked")).toBe("true");
      await act(async () => {
        pending.resolve({ kind: "refused", code: "UNKNOWN" });
        await pending.promise;
      });
    },
  );

  it("never shares a kept private bot after Same for all and a reconnect", async () => {
    const user = userEvent.setup();
    const shared = INPUTS.chats[2];
    const chats = [shared, { ...INPUTS.chats[3], hostId: shared.hostId }];
    harness.inputs = { ...INPUTS, chats };
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    await user.click(await screen.findByRole("radio", { name: /Keep Flame/ }));
    await user.click(screen.getByRole("button", { name: "Same for all" }));
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    harness.inputs = { ...INPUTS, chats, sources: [] };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: { plan: { privateChatIds: [], leaveChatIds: [] } },
      }),
    );
  });

  it("checks for a newly available copy even after previewing a plan without it", async () => {
    const user = userEvent.setup();
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    const shared = INPUTS.chats[2];
    const chats = [shared, { ...INPUTS.chats[3], hostId: shared.hostId }];
    harness.inputs = { ...INPUTS, chats };
    let available = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      if (available || call.body.plan.leaveChatIds.includes(shared.chatId))
        return Promise.resolve({ kind: "preview", preview });
      return Promise.resolve({
        kind: "preview",
        preview: {
          ...preview,
          blockingChats: [{ chatId: shared.chatId, reason: "no-synced-copy" }],
        },
      });
    });
    mount();
    await screen.findByText(/No saved copy/);
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    available = true;
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    const sync = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await user.click(sync);
    await continueMove(user);
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: {
            privateChatIds: ["c-scratch"],
            leaveChatIds: [],
            cloudCopyChatIds: ["c-pool", "c-scratch"],
          },
        },
      }),
    );
  });

  it("limits the loss warning to computers with a movable tree", async () => {
    if (!INPUTS.preview) throw new Error("Expected preview");
    const [bot, worker, pool] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        pool,
        { ...bot, hostId: MINI },
        { ...worker, parentChatId: bot.chatId },
      ],
      preview: {
        ...INPUTS.preview,
        blockingChats: [{ chatId: worker.chatId, reason: "no-synced-copy" }],
      },
    };
    mount();
    await screen.findByText(/No saved copy/);
    const move = screen.getByRole("radio", { name: /Move the saved copies/ });
    expect(move.closest("label")?.textContent).not.toContain("MacBook Pro");
    expect(screen.getByText("Files stay on Mac mini")).toBeTruthy();
  });

  it("keeps a fresh answer while rechecking a cached no-copy preview", async () => {
    const user = userEvent.setup();
    const preview = INPUTS.preview;
    if (!preview) throw new Error("Expected preview");
    harness.inputs = INPUTS;
    const facts = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);
    const pool = facts.trees.find((tree) => tree.root.chatId === "c-pool");
    if (!pool || !facts.draftPlan) throw new Error("Expected draft");
    const { plans, hold } = controlPreviews();
    const fresh = hold();
    queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
      kind: "move",
      move: null,
      startsAllowed: true,
    });
    queryClient.setQueryData(
      taskMoveQueryKeys.preview("user-me", "task-1", facts.draftPlan),
      {
        kind: "preview",
        preview: {
          ...preview,
          blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
        },
      },
    );
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
        ...INITIAL_MOVE_CHOICES,
        answers: { "c-pool": { copyKey: pool.copyKey } },
      });
    mount();
    await waitFor(() => expect(plans).toEqual([facts.draftPlan]));
    expect(screen.queryByText(/No saved copy/)).toBeNull();
    await act(async () => {
      fresh.resolve({ kind: "preview", preview });
      await fresh.promise;
    });
    expect(await startMove(user)).toMatchObject({
      cloudCopyChatIds: ["c-pool"],
      leaveChatIds: [],
    });
  });

  it("only asks to turn on the worker computer but describes both locations", async () => {
    harness.inputs = {
      ...INPUTS,
      chats: [INPUTS.chats[0], { ...INPUTS.chats[2], parentChatId: "c-api" }],
    };
    mount();
    expect(
      await screen.findByText(
        "Turn on Mac mini to move everything as it is now",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Files stay on MacBook Pro and Mac mini"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Newer messages on MacBook Pro and Mac mini are lost for good",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("They stay on MacBook Pro and Mac mini with everything"),
    ).toBeTruthy();
  });

  it("names the worker's source when a different computer holds the missing copy", async () => {
    if (!INPUTS.preview) throw new Error("expected preview");
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
      chats: INPUTS.chats.map((chat) =>
        chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
      ),
      preview: {
        ...INPUTS.preview,
        blockingChats: [{ chatId: "c-pool", reason: "no-synced-copy" }],
      },
    };
    mount();
    const heading = await screen.findByRole("heading", {
      name: /MacBook Pro and Mac mini are off/,
    });
    expect(heading.parentElement?.textContent).toContain(
      "No saved copy. Stays with you, private.",
    );
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: /Move to Acme/ }),
    );
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: { leaveChatIds: ["c-api"], cloudCopyChatIds: ["c-notes"] },
        },
      }),
    );
  });

  it("requires every computer and retains Keep when a source reconnects", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
    };
    mount();
    const next = await screen.findByRole("button", { name: "Continue" });
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Choose for each" }));
    await user.click(screen.getByRole("radio", { name: /Move copy of Find/ }));
    await user.click(screen.getByRole("radio", { name: /Keep Write/ }));
    expect(next).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("radio", { name: /Keep them with me/ }));
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(3);
    harness.inputs = INPUTS;
    await user.click(screen.getAllByRole("button", { name: "Check again" })[0]);
    await waitFor(() =>
      expect(screen.queryByText(/MacBook Pro is off/)).toBeNull(),
    );
    expect(
      screen.getByRole("radio", { checked: true, name: /Keep them with me/ }),
    ).toBeTruthy();
    await continueMove(user);
    const start = await screen.findByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: { leaveChatIds: ["c-notes", "c-pool"], cloudCopyChatIds: [] },
        },
      }),
    );
  });

  it("offers one choice for a bot with a worker on a second offline computer", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.map(({ hostId, label }) => ({
        hostId,
        label,
        state: "off",
      })),
      chats: INPUTS.chats
        .slice(0, 3)
        .map((chat) =>
          chat.chatId === "c-pool" ? { ...chat, parentChatId: "c-api" } : chat,
        ),
    };
    mount();
    const keep = await screen.findByRole("radio", {
      name: /Keep them with me/,
    });
    expect(
      screen.getByText(
        "Newer messages on MacBook Pro and Mac mini are lost for good",
      ),
    ).toBeTruthy();
    await user.click(keep);
    await continueMove(user);
    expect(
      await screen.findByText(
        /Find the p99 regression and Write the summary, now private/,
      ),
    ).toBeTruthy();
  });

  it("names each owner on a shared computer and warns about access without promising it", async () => {
    const [first, second] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        { ...first, hostId: MINI },
        { ...second, hostId: MINI, ownerUserId: "user-priya" },
      ],
    };
    mount();
    await screen.findByText(/Owned by Priya Shah/);
    expect(screen.getByText(/Priya won’t be able to open it/)).toBeTruthy();
    expect(screen.queryByText(/only Priya can see/)).toBeNull();
    expect(
      screen.getByRole("radio", {
        name: /Keep Write the summary.*private to Priya/,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /Keep Find the p99.*private to you/ }),
    ).toBeTruthy();
  });

  it.each(["missing", "worker", "private twin"])(
    "protects both shared unticks when a refresh brings a %s row",
    async (change) => {
      const user = userEvent.setup();
      const a = INPUTS.chats[1];
      const b = { ...INPUTS.chats[2], ownerUserId: "user-second" };
      const server = [...LARGE_MOVE.chats.slice(0, 999), a, b];
      const inputs = {
        ...INPUTS,
        chats: server,
        sources: INPUTS.sources.slice(0, 1),
      };
      harness.inputs = inputs;
      const respond = harness.taskMove.getMockImplementation();
      if (!respond) throw new Error("missing move handler");
      harness.taskMove.mockImplementation((call) =>
        call.op === "preview"
          ? Promise.resolve({
              kind: "preview",
              preview: clashPreview(server, call.body.plan, new Set()),
            })
          : respond(call),
      );
      const view = mount();
      for (const bot of [a, b]) {
        await user.click(
          await screen.findByRole("checkbox", { name: new RegExp(bot.title) }),
        );
      }
      await continueMove(user);
      await screen.findByTestId("task-move-start");
      if (change === "missing") {
        harness.inputs = {
          ...inputs,
          chats: server.filter((row) => row !== b),
        };
      } else {
        server.push(
          change === "worker"
            ? {
                ...b,
                chatId: a.chatId,
                parentChatId: b.chatId,
                chatKind: "agent",
              }
            : { ...a, chatId: b.chatId, isPrivate: true },
        );
        harness.inputs = { ...inputs, chats: [...server] };
      }
      view.rerender(reviewDialog());
      if (change !== "missing") {
        await screen.findByRole("button", { name: "Take it back" });
        expect(screen.queryByTestId("task-move-start")).toBeNull();
        server.pop();
        harness.inputs = { ...inputs, chats: [...server] };
        const check = screen.getByRole("button", { name: "Check again" });
        await user.click(check);
        view.rerender(reviewDialog());
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: [a.chatId, b.chatId],
        privateChatIds: [],
      });
    },
  );

  it("remembers the private untick while the bot is absent from another size edit", async () => {
    const user = userEvent.setup();
    const shared = [...LARGE_MOVE.chats.slice(0, 999), INPUTS.chats[2]];
    const inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: [...shared, INPUTS.chats[3]],
    };
    harness.inputs = inputs;
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const scratch = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(scratch());
    await screen.findByText(/Only 1,000 chats/);
    await user.click(scratch());
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: "Back" }));
    harness.inputs = { ...inputs, chats: shared };
    view.rerender(reviewDialog());
    await user.click(
      screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
    );
    await continueMove(user);
    harness.inputs = inputs;
    view.rerender(reviewDialog());
    expect(await startMove(user)).toMatchObject({
      leaveChatIds: ["c-pool"],
      privateChatIds: [],
    });
  });

  it("does not assign other people's private bots to the viewer", async () => {
    const user = userEvent.setup();
    if (!INPUTS.preview) throw new Error("Missing preview");
    harness.inputs = {
      ...LARGE_MOVE,
      sources: INPUTS.sources.slice(0, 1),
      preview: { ...INPUTS.preview, stayingChats: 1002 },
    };
    mount();
    await user.click(
      await screen.findByRole("checkbox", { name: /Find the p99/ }),
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Compare pool sizes/ }),
    );
    await continueMove(user);
    await screen.findByText(/1 private chat stays with its owner/);
    expect(screen.queryByText(/Every bot stays with you/)).toBeNull();
  });

  it("counts saved copies, keeps size picks on Back and starts an artifacts-only move on the default computer", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...LARGE_MOVE,
      targets: [
        ...INPUTS.targets,
        { ...INPUTS.targets[0], hostId: "alternate", label: "Alternate" },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("radio", { name: /Move the saved copies/ }),
    );
    await continueMove(user);
    expect(screen.getByText("Step 2")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain(
      "1,001 chats: 1 too many",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    const pool = { name: /Compare pool sizes/ };
    await user.click(screen.getByRole("checkbox", pool));
    expect(screen.getByRole("status").textContent).toContain("1,000 of 1,000");
    await continueMove(user);
    await user.click(await screen.findByRole("combobox", { name: "Computer" }));
    await user.click(screen.getByRole("option", { name: /Alternate/ }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("checkbox", pool).getAttribute("aria-checked"),
    ).toBe("false");
    await user.click(screen.getByRole("checkbox", { name: /Find the p99/ }));
    expect(screen.getByRole("status").textContent).toContain("No bots go");
    await continueMove(user);
    await screen.findByText("No bots move");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /To set up/ })).toBeNull();
    const start = screen.getByRole("button", { name: /Move to Acme/ });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.find(([call]) => call.op === "start")?.[0],
      ).toMatchObject({
        body: {
          plan: {
            targetHostId: "host-box",
            cloudCopyChatIds: [],
            leaveChatIds: ["c-api", "c-pool"],
            privateChatIds: [],
          },
        },
      }),
    );
  });

  it.each(["done", "cancelled"] as const)(
    "carries the selected trees through Start to %s",
    async (state) => {
      const user = userEvent.setup();
      harness.inputs = LARGE_MOVE;
      const respond = harness.taskMove.getMockImplementation();
      if (!respond) throw new Error("Expected move reads");
      let started: TaskMove | null = null;
      harness.taskMove.mockImplementation((call) => {
        if (call.op === "start")
          started = baseMove({ moveId: call.body.moveId });
        if (!started || call.op === "preview") return respond(call);
        return Promise.resolve({
          kind: "move",
          move: started,
          startsAllowed: started.state === "cancelled",
        });
      });
      mount();
      await user.click(
        await screen.findByRole("radio", { name: /Move the saved copies/ }),
      );
      await continueMove(user);
      await user.click(screen.getByRole("checkbox", { name: /Find the p99/ }));
      await continueMove(user);
      const plan = await startMove(user);
      expect(plan).toMatchObject({
        cloudCopyChatIds: ["c-pool"],
        leaveChatIds: ["c-api"],
        privateChatIds: [],
      });
      await waitFor(() =>
        expect(useTaskMoveDialogStore.getState().target).toBeNull(),
      );
      const review = useTaskMoveDialogStore.getState().reviews.get("task-1");
      if (!review) throw new Error("Expected the review captured at Start");
      expect(review.facts.ready.plan).toEqual(plan);
      const move = baseMove({
        moveId: review.moveId,
        state,
        endReason: state === "done" ? "moved" : "auto-cancelled",
        chats: [
          {
            chatId: "c-pool",
            sourceHostId: null,
            state: state === "done" ? "rekeyed" : "pending",
          },
        ],
      });
      started = move;
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
        type: "all",
      });
      const result = {
        viewerId: review.viewerId,
        review,
        move,
        moveId: move.moveId,
        waiting: false,
        offlineSource: null,
        line: "",
      };
      act(() =>
        useTaskMoveDialogStore.getState().finishMove(review.taskId, result),
      );
      function Ending() {
        const end = useTaskMoveDialogStore((s) => s.results.get("task-1"));
        if (!end) return null;
        return (
          <TaskMoveEnd
            Surface={TaskMoveSurfaceLayer}
            result={end}
            move={end.move}
            route={{
              from: { kind: "personal", name: "Personal" },
              to: { kind: "team", name: INPUTS.teamName },
            }}
            surroundings={{
              ...surroundingsOf({}),
              onlineHostIds: new Set(),
              localSources: [],
              recordTurns: vi.fn(),
              canStopNow: () => false,
              loadingTeams: false,
              loadingPeople: false,
            }}
          />
        );
      }
      render(
        <QueryClientProvider client={queryClient}>
          <Ending />
        </QueryClientProvider>,
      );
      if (state === "done") {
        expect(
          screen.getByText("Saved copies").nextElementSibling?.textContent,
        ).toContain("Compare pool sizes");
        expect(
          screen.getByText("Stayed with you").nextElementSibling?.textContent,
        ).toContain("Find the p99 regression, now private");
        return;
      }
      await user.click(screen.getByRole("button", { name: "Try again" }));
      const saved = await screen.findByRole("radio", {
        name: /Move the saved copies/,
      });
      expect(saved.getAttribute("aria-checked")).toBe("false");
      expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
      await user.click(saved);
      await continueMove(user);
      expect(
        screen
          .getByRole("checkbox", { name: /Find the p99/ })
          .getAttribute("aria-checked"),
      ).toBe("true");
    },
  );

  it("describes an anonymous loss without assuming an invitation", async () => {
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      names: new Map([["user-priya", "hidden@example.test"]]),
    };
    mount();
    const table = await screen.findByRole("table");
    expect(table.textContent).toContain("One person loses access");
    expect(table.textContent).not.toContain("@");
  });

  it("keeps two reader names beside you and counts longer lists", async () => {
    const readers = ["user-me", "member-1", "member-2", "member-3"].map(
      (userId) => ({
        userId,
        key: userId,
        displayName: userId,
        email: "",
        handle: userId,
        avatarUrl: null,
        teamName: null,
        teamId: null,
        accessSource: "direct-user" as const,
        role: userId === "user-me" ? ("owner" as const) : ("editor" as const),
      }),
    );
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      names: new Map([
        ["member-1", "Ava"],
        ["member-2", "Blair"],
        ["member-3", "Jules"],
      ]),
      collaborators: {
        directUsers: readers.slice(0, 3),
        ownerTeam: null,
        teams: [],
        flatRows: [],
      },
    };
    const view = mount();
    const table = await screen.findByRole("table");
    const access = within(table).getByRole("row", { name: /Can open it/ });
    expect(access.textContent).toContain("You, Ava and Blair");
    expect(within(access).queryByText("3 people")).toBeNull();
    harness.inputs = {
      ...harness.inputs,
      collaborators: {
        directUsers: readers,
        ownerTeam: null,
        teams: [],
        flatRows: [],
      },
    };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(within(access).getByText("4 people")).toBeTruthy();
  });

  it.each([false, true])(
    "keeps Leave with me after a failed check unless explicitly changed (change %s)",
    async (change) => {
      const user = userEvent.setup();
      harness.inputs = {
        ...INPUTS,
        chats: [
          ...INPUTS.chats.slice(0, 3),
          {
            ...INPUTS.chats[2],
            isPrivate: true,
            chatId: "child",
            parentChatId: "c-pool",
            chatKind: "agent",
          },
        ],
      };
      const view = mount();
      const warning = /will see 1 private chat of Compare pool sizes/;
      await user.click(
        await screen.findByRole("radio", { name: /Move the saved copies/ }),
      );
      await continueMove(user);
      await screen.findByText(warning);
      await user.click(screen.getByRole("button", { name: "Back" }));
      await user.click(
        screen.getByRole("radio", { name: /Keep them with me/ }),
      );
      await continueMove(user);
      expect(screen.queryByText(warning)).toBeNull();
      harness.inputs = {
        ...harness.inputs,
        sources: INPUTS.sources.map((source) =>
          source.hostId === MINI ? { ...source, state: "error" } : source,
        ),
      };
      view.rerender(reviewDialog());
      await screen.findByText(/Compare pool sizes, now private/);
      expect(screen.queryByText(warning)).toBeNull();
      expect(screen.getByRole("dialog").textContent).not.toMatch(
        /is off|as saved|lost for good/,
      );
      if (change) {
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        act(openReview);
        await screen.findByText(warning);
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: change ? [] : ["c-pool"],
        cloudCopyChatIds: [],
      });
    },
  );

  it("reports worker counts beside private bot choices", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      chats: [
        ...INPUTS.chats,
        {
          ...INPUTS.chats[3],
          chatId: "child",
          parentChatId: "c-scratch",
          chatKind: "agent",
        },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    expect(
      screen.getByRole("checkbox", {
        name: /Flame graph scratch.*1 worker chat/,
      }),
    ).toBeTruthy();
  });

  it("refreshes destination setup and keeps private choices through the disclosure", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      sources: INPUTS.sources.slice(0, 1),
      destinationSecrets: {
        ...INPUTS.destinationSecrets,
        status: "unavailable",
      },
      targets: INPUTS.targets.map((target) => ({ ...target, sandbox: true })),
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    await user.click(await screen.findByText("Flame graph scratch"));
    await user.click(screen.getByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Check again" }),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(1);
    const setupTrigger = screen.getByRole("button", { name: /To set up/ });
    await user.click(setupTrigger);
    expect(document.activeElement).toBe(setupTrigger);
    expect(
      useTaskMoveDialogStore
        .getState()
        .draftsByKey.get(moveDraftKey("task-1", "env-acme"))
        ?.privateTicked.has("c-scratch"),
    ).toBe(true);
  });

  it("uses the resolved team name in the review and the saved setup record", async () => {
    const user = userEvent.setup();
    if (!harness.inputs) throw new Error("expected loaded inputs");
    harness.inputs = { ...harness.inputs, teamName: "the team" };
    render(reviewDialog());
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: INPUTS.environmentId,
      teamName: "org-id-raw",
    });
    await screen.findByRole("button", { name: "Move to the team" });
    expect(screen.getByRole("dialog").textContent).not.toContain("org-id-raw");
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await user.click(start);
    const [record] = useTaskMoveSetupStore.getState().records.values();
    expect(record.destinationLabel).toBe("the team");
  });

  it("lowercases a missing reader name inside the access list", async () => {
    harness.inputs = {
      ...INPUTS,
      targets: [],
      collaborators: {
        ownerTeam: null,
        teams: [],
        flatRows: [],
        directUsers: [INPUTS.viewerUserId, "unknown"].map((userId) => ({
          key: userId,
          userId,
          displayName: userId,
          email: "",
          handle: "",
          avatarUrl: null,
          role: "owner" as const,
          accessSource: "direct-user" as const,
          teamId: null,
          teamName: null,
        })),
      },
    };
    mount();
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("You and a member");
  });

  const clashCases = [
    // Kind, inventory order, initial answer
    ["root", "mine-first", null],
    ["root", "other-first", null],
    ["root", "other-first", "sync"],
    ["root", "mine-first", "leave"],
    ["worker", "mine-first", null],
    ["worker", "other-first", "sync"],
    ["hidden", "mine-first", null],
    ["held private", "mine-first", null],
    ["at target", "mine-first", null],
    ["at target leftover tick", "mine-first", null],
    ["private worker", "other-first", null],
  ] as const;

  function clashAnswer(
    inputs: MoveInputs,
    mine: MoveChat,
    answer: "sync" | "leave" | null,
  ): MoveChoices["answers"] {
    if (!answer) return {};
    if (answer === "leave") return { [mine.chatId]: answer };
    const original = buildMoveOverview(inputs, INITIAL_MOVE_CHOICES).trees.find(
      (t) =>
        t.root.chatId === mine.chatId &&
        t.root.ownerUserId === mine.ownerUserId,
    );
    if (!original) throw new Error("Missing root");
    return { [mine.chatId]: { copyKey: original.copyKey } };
  }

  function mountClash(
    kind: (typeof clashCases)[number][0] | "late twin",
    order: string,
    answer: "leave" | "sync" | null,
  ) {
    const workers = kind === "worker" || kind === "private worker";
    const mine = {
      ...INPUTS.chats[0],
      chatId: "CHAT-TWIN",
      title: "My bot",
      hostId: MINI,
      isPrivate: kind === "held private" || kind === "private worker",
    };
    const other = {
      ...INPUTS.chats[1],
      title: "Other bot",
      hostId: LAPTOP,
      ownerUserId: kind.startsWith("at target")
        ? INPUTS.environmentId
        : "user-priya",
      chatId: workers || kind === "held private" ? "other-root" : "chat-twin",
      isPrivate: kind === "hidden" || kind === "late twin",
    };
    const roots = order === "mine-first" ? [mine, other] : [other, mine];
    const chats = workers
      ? roots.flatMap((root) => [
          root,
          {
            ...root,
            chatId: root === mine ? "WORKER" : "worker",
            title: root.title + " helper",
            parentChatId: root.chatId,
            chatKind: "agent" as const,
          },
        ])
      : roots;
    const hidden: MoveChat[] = kind === "hidden" ? [other] : [];
    const extra = other.isPrivate ? [INPUTS.chats[3]] : [];
    harness.inputs = {
      ...INPUTS,
      chats: [
        ...chats.filter((chat) => chat !== other || !other.isPrivate),
        ...extra,
      ],
    };
    const held = new Set(kind === "held private" ? ["chat-twin"] : []);
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview" && harness.inputs) {
        const preview = clashPreview(
          [...harness.inputs.chats, ...hidden],
          call.body.plan,
          held,
        );
        return Promise.resolve({ kind: "preview", preview });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const privateTicked = new Set<string>();
    if (mine.isPrivate || kind === "at target leftover tick")
      privateTicked.add(mine.chatId);
    if (kind === "hidden") privateTicked.add(INPUTS.chats[3].chatId);
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
        ...INITIAL_MOVE_CHOICES,
        privateTicked,
        answers: clashAnswer(harness.inputs, mine, answer),
      });
    mount();
    return { mine, other, hidden, held };
  }

  function reopenAfterMakingPrivate(mine: MoveChat) {
    if (!harness.inputs) throw new Error("missing inputs");
    harness.inputs = {
      ...harness.inputs,
      chats: harness.inputs.chats.map((chat) =>
        chat === mine ? { ...chat, isPrivate: true } : chat,
      ),
    };
    openReview();
  }

  async function startMove(user: UserEvent): Promise<TaskMovePlan> {
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const [call] =
      harness.taskMove.mock.calls.find(([request]) => request.op === "start") ??
      [];
    if (call?.op !== "start") throw new Error("move did not start");
    return call.body.plan;
  }

  it.each([
    "clean preview",
    "failed check",
    "different task",
    "different team",
  ])("offers Leave for a new destination clash after a %s", async (step) => {
    const user = userEvent.setup();
    const { mine, hidden, held } = mountClash("hidden", "mine-first", null);
    const check = async () => {
      await user.click(screen.getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    };
    await screen.findByText(/Another bot has the same ID/);
    await continueMove(user);
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await screen.findByText("Make yours private");
    const twins = hidden.splice(0);
    if (step === "failed check") {
      harness.refreshDestinationSetup.mockResolvedValueOnce(false);
      await check();
      await screen.findByText("We couldn’t check this move");
      hidden.push(...twins);
      await check();
      await screen.findByText("Make yours private");
      hidden.length = 0;
    }
    if (step === "different task" || step === "different team") {
      act(() =>
        useTaskMoveDialogStore.getState().openOverview({
          taskId: step === "different task" ? "task-2" : "task-1",
          taskTitle: "Another move",
          environmentId:
            step === "different team" ? "env-other" : INPUTS.environmentId,
          teamName: "Test team",
        }),
      );
      held.add(mine.chatId);
      act(openReview);
    } else {
      await check();
      await screen.findByRole("radio", { name: /Keep them with me/ });
      held.add(mine.chatId);
      await check();
    }
    await screen.findByText(/Another bot has the same ID/);
    await continueMove(user);
    expect(await startMove(user)).toMatchObject({
      leaveChatIds: [mine.chatId],
      privateChatIds: ["c-scratch"],
      cloudCopyChatIds: [],
    });
  });

  it.each(clashCases)(
    "%s clash, %s, answer %s has a way out",
    async (kind, order, answer) => {
      const user = userEvent.setup();
      const { mine } = mountClash(kind, order, answer);
      if ((kind === "root" && answer) || kind === "hidden") {
        if (kind === "hidden") {
          await screen.findByText(/Another bot has the same ID/);
          await continueMove(user);
        }
        const takeBack = await screen.findByRole("button", {
          name: "Take it back",
        });
        if (kind === "hidden")
          expect
            .soft(screen.getByRole("dialog").textContent)
            .not.toMatch(/Other bot|two bots/);
        await user.click(takeBack);
      }
      if (kind === "root" || kind === "hidden") {
        await screen.findByText("Make yours private");
        expect(screen.queryByRole("radio")).toBeNull();
        if (kind === "hidden")
          expect(screen.getByRole("dialog").textContent).not.toMatch(
            /Other bot|two bots/,
          );
        await user.click(screen.getByRole("button", { name: "Open bot" }));
        reopenAfterMakingPrivate(mine);
      } else {
        await screen.findByText(/Another bot has the same ID/);
        expect(screen.queryByRole("radio")).toBeNull();
        await continueMove(user);
      }
      if (kind === "at target leftover tick") {
        const draft = useTaskMoveDialogStore
          .getState()
          .draftsByKey.get(moveDraftKey("task-1", INPUTS.environmentId));
        expect(draft?.privateTicked.has(mine.chatId)).toBe(false);
      }
      expect(await startMove(user)).toMatchObject({
        leaveChatIds: [
          "worker",
          "at target",
          "at target leftover tick",
        ].includes(kind)
          ? [mine.chatId]
          : [],
        privateChatIds: [],
        cloudCopyChatIds: [],
      });
    },
  );

  function controlPreviews() {
    const respond = harness.taskMove.getMockImplementation();
    if (!respond) throw new Error("missing move handler");
    const plans: TaskMovePlan[] = [];
    const queue: Promise<TaskMovePreviewRead>[] = [];
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview") return respond(call);
      plans.push(call.body.plan);
      return queue.shift() ?? respond(call);
    });
    const hold = () => {
      const reply = Promise.withResolvers<TaskMovePreviewRead>();
      queue.push(reply.promise);
      return reply;
    };
    return { plans, hold };
  }

  it("checks the plan again after Take it back even with an earlier clean preview pending", async () => {
    const user = userEvent.setup();
    const { hidden, other, mine } = mountClash(
      "late twin",
      "mine-first",
      "sync",
    );
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const { plans, hold } = controlPreviews();
    const clean = hold();
    if (!INPUTS.preview) throw new Error("expected a clean preview");
    const preview = INPUTS.preview;
    await user.click(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    );
    await waitFor(() =>
      expect(plans[0]?.privateChatIds).toEqual(["c-scratch"]),
    );
    hidden.push(other);
    // Restore a different draft while the older preview is still outstanding.
    act(() =>
      useTaskMoveDialogStore
        .getState()
        .setDraftChoices(moveDraftKey("task-1", INPUTS.environmentId), {
          ...INITIAL_MOVE_CHOICES,
          privateTicked: new Set(["c-scratch"]),
          answers: { [mine.chatId]: "leave" },
        }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Take it back" }),
    );
    await waitFor(() => expect(plans.slice(1)).toContainEqual(plans[0]), {
      timeout: 2000,
    });
    await screen.findByText("Make yours private");
    await act(async () => {
      clean.resolve({ kind: "preview", preview });
      await clean.promise;
    });
    expect(screen.getByText("Make yours private")).toBeTruthy();
    expect(screen.getByRole("dialog").textContent).not.toContain("Other bot");
  });

  it("keeps the review visible across rapid choices and rechecks a completed plan", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected loaded move inputs");
    const scratch = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        scratch,
        { ...scratch, chatId: "draft", title: "Draft notes" },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const start = () => screen.getByTestId("task-move-start");
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    const toggle = async (name: RegExp) => {
      await user.click(screen.getByRole("checkbox", { name }));
      expect(screen.getByRole("combobox", { name: "Computer" })).toBeTruthy();
      expect(screen.queryByTestId("task-move-blocker")).toBeNull();
      expect(start()).toHaveProperty("disabled", true);
    };
    const { plans, hold } = controlPreviews();
    const first = hold();
    await toggle(/Flame graph scratch/);
    const second = hold();
    await toggle(/Draft notes/);
    const last = hold();
    await toggle(/Draft notes/);
    expect(plans.map((plan) => plan.privateChatIds)).toEqual([
      ["c-scratch"],
      ["c-scratch", "draft"],
      ["c-scratch"],
    ]);
    last.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      first.resolve({ kind: "refused", code: "FEATURE_OFF" });
      second.resolve({ kind: "refused", code: "NOT_OWNER" });
      await Promise.all([first.promise, second.promise]);
    });
    expect(start()).toHaveProperty("disabled", false);
    const back = hold();
    await toggle(/Flame graph scratch/);
    expect(plans.at(-1)?.privateChatIds).toEqual([]);
    back.resolve({ kind: "preview", preview: inputs.preview });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  });

  it("lets a selected private bot be unticked after the preview blocks it and its worker", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    const root = inputs.chats[3];
    harness.inputs = {
      ...inputs,
      chats: [
        inputs.chats[0],
        root,
        {
          ...root,
          chatId: "c-worker",
          parentChatId: root.chatId,
          title: "Private worker",
          chatKind: "agent",
        },
      ],
    };
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const start = () => screen.getByTestId("task-move-start");
    const checkbox = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));

    // The next preview reports a conflict on the root and a size limit on its worker.
    harness.inputs = {
      ...harness.inputs,
      preview: {
        ...inputs.preview,
        blockingChats: [
          { chatId: root.chatId, reason: "owner-clash" },
          {
            chatId: "c-worker",
            reason: "too-large",
            historyBytes: 214_000_000,
          },
        ],
      },
    };
    await user.click(checkbox());
    expect(
      await screen.findByRole("checkbox", {
        name: /Flame graph scratch.*Another bot has the same ID/,
      }),
    ).toBeTruthy();

    expect(start()).toHaveProperty("disabled", true);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(checkbox()).toHaveProperty("disabled", false);
    const previewsBeforeRepair = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(checkbox());
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBeforeRepair),
    );
  });

  it("explains an ineligible private bot in Stays and offers only the eligible one", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded inputs");
    harness.inputs = {
      ...inputs,
      chats: [
        ...inputs.chats,
        { ...inputs.chats[3], chatId: "other", title: "Other private bot" },
      ],
      preview: {
        ...inputs.preview,
        blockingChats: [{ chatId: "c-scratch", reason: "owner-clash" }],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    expect(
      screen.queryByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: /Other private bot/ }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Stays/ }));
    expect(screen.getByText("Another bot has the same ID.")).toBeTruthy();
  });

  it("keeps the newer failed setup check after an older focus refresh succeeds", async () => {
    const finishes: Array<(result: boolean) => void> = [];
    harness.refreshDestinationSetup.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finishes.push(resolve);
        }),
    );
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));

    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(1));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(finishes).toHaveLength(2));

    finishes[1](false);
    await screen.findByText("We couldn’t check this move");
    await act(async () => {
      finishes[0](true);
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    });
    expect(screen.getByText("We couldn’t check this move")).toBeTruthy();
  });

  it.each([
    ["editable destination", true, false, true],
    ["viewer destination", false, false, false],
    ["transport read-only destination", true, true, false],
  ] as const)(
    "shows Connect now only for an editable destination: %s",
    async (_name, canEdit, transportReadOnly, visible) => {
      const currentInputs = harness.inputs;
      if (currentInputs === null || currentInputs.preview === null)
        throw new Error("expected loaded preview");
      harness.inputs = {
        ...currentInputs,
        destinationAccess: { canEdit, transportReadOnly },
        preview: {
          ...currentInputs.preview,
          bindingImpacts: [
            {
              chatId: "c-api",
              provider: "slack",
              scopeLabel: "#eng",
              outcome: "may_pause",
              canConnectToPrevent: true,
            },
          ],
        },
      };
      const user = userEvent.setup();
      mount();
      await user.click(
        await screen.findByRole("button", { name: /To set up/ }),
      );
      const connectorButton = screen.queryByRole("button", {
        name: "Connect now",
      });
      expect(connectorButton !== null).toBe(visible);
    },
  );

  it("identifies missing setup and approvals without inline secret or OAuth controls", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(await screen.findByText("Bot folders")).toBeTruthy();
    expect(screen.queryByLabelText(/Add secret/i)).toBeNull();
    expect(screen.queryByLabelText(/OAuth/i)).toBeNull();
    expect(screen.getByText("STRIPE_KEY")).toBeTruthy();
    expect(screen.getByText(/Bots ask for approval again/)).toBeTruthy();
  });

  it("shows a connected link separately from one that will pause", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "OPS Operations",
            outcome: "may_pause",
            keepsRunning: true,
            canConnectToPrevent: false,
          },
          {
            chatId: "c-api",
            provider: "linear",
            scopeLabel: "ENG Engineering",
            outcome: "will_pause",
            canConnectToPrevent: false,
          },
        ],
      },
    };
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(
      screen.getByText("Will pause. Set up again in Bot Settings."),
    ).toBeTruthy();
  });

  it("offers Slack setup from the open row while source checks run", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move preview");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
          {
            chatId: "c-api",
            provider: "discord",
            scopeLabel: "#ops",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    harness.recheckingSources = true;
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    expect(screen.getByRole("button", { name: "Connect now" })).toBeTruthy();
  });

  it("opens team members from the CO_OWNER_OUTSIDE_TEAM remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetAdmin = true;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "Open team members" }),
    );
    expect(useTaskMoveDialogStore.getState().reviews.has("task-1")).toBe(false);
    expect(harness.navigate).toHaveBeenCalledWith("members");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("opens team computer settings for the destination team", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.inputs = {
      ...inputs,
      targets: [],
      preview: null,
    };
    mount();
    await userEvent.setup().click(
      await screen.findByRole("button", {
        name: "Connect a computer",
      }),
    );
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-acme",
    });
  });

  it("takes a removed computer back to the owning team", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const root = { ...INPUTS.chats[0], ownerUserId: "env-previous" };
    harness.inputs = {
      ...INPUTS,
      sourceEnvironmentId: "env-previous",
      direction: "team-to-team",
      chats: [root],
      preview: {
        ...preview,
        blockingChats: [{ reason: "no-synced-copy", chatId: root.chatId }],
      },
    };
    harness.sourceCanEdit = true;
    harness.removedHostIds.add(root.hostId);
    mount();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Connect a computer" }));
    expect(harness.navigate).toHaveBeenCalledWith("members", "team-computers");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-previous",
    });
  });

  it("does not offer team members to an Editor or Sharing when that view is unreachable", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.targetEditor = true;
    harness.sharingReachable = false;
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "FEATURE_OFF"],
      },
    };
    mount();
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Open Sharing" })).toBeNull();
  });

  it("shows a definite start refusal as a blocked screen with only Close", async () => {
    const user = userEvent.setup();
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start")
        return Promise.resolve({ kind: "refused", code: "NOT_OWNER" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const blocker = await screen.findByTestId("task-move-blocker");
    expect(blocker.textContent).toContain("Only the owner can move it");
    expect(screen.queryByTestId("task-move-overview")).toBeNull();
    expect(screen.queryByTestId("task-move-choices-left")).toBeNull();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      Array.from(
        screen
          .getByRole("dialog")
          .querySelectorAll('[data-slot="dialog-footer"] button'),
        (button) => button.textContent.trim(),
      ),
    ).toEqual(["Close"]);
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(useTaskMoveSetupStore.getState().records.size).toBe(0);
  });

  it("replaces a stale TASK_MOVING start refusal with a fresh move read", async () => {
    const user = userEvent.setup();
    let starts = 0;
    let reads = 0;
    const laterRead = Promise.withResolvers<unknown>();
    let deferRead = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get") {
        reads += 1;
        if (deferRead) return laterRead.promise;
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      }
      if (call.op === "start" && starts++ === 0)
        return Promise.resolve({ kind: "refused", code: "TASK_MOVING" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    const beforeReads = reads;
    const beforePreviews = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads));
    await waitFor(() =>
      expect(screen.queryByTestId("task-move-blocker")).toBeNull(),
    );
    expect(screen.getByTestId("task-move-overview")).toBeTruthy();
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "preview"),
    ).toHaveLength(beforePreviews);
    deferRead = true;
    const start = screen.getByTestId("task-move-start");
    start.focus();
    const poll = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.moves(),
      type: "active",
    });
    await waitFor(() => expect(reads).toBeGreaterThan(beforeReads + 1));
    view.rerender(reviewDialog());
    expect(start.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(start);
    await user.keyboard("{Enter} ");
    await user.click(start);
    expect(document.activeElement).toBe(start);
    expect(starts).toBe(1);
    laterRead.resolve({ kind: "move", move: null, startsAllowed: false });
    await poll;
    expect(await screen.findByTestId("task-move-blocker")).toBeTruthy();
    expect(screen.queryByTestId("task-move-start")).toBeNull();
  });

  it("replaces a stale CHAT_NOT_MOVABLE refusal with the private bot found in a fresh preview", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    const preview = inputs.preview;
    let starts = 0;
    const laterPreview = Promise.withResolvers<unknown>();
    let deferPreview = false;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview") {
        if (deferPreview) return laterPreview.promise;
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      }
      if (call.op === "start" && starts++ === 0) {
        harness.inputs = {
          ...inputs,
          preview: {
            ...preview,
            blockingChats: [
              {
                chatId: "c-scratch",
                reason: "too-large",
                historyBytes: 214_000_000,
              },
            ],
          },
        };
        return Promise.resolve({ kind: "refused", code: "CHAT_NOT_MOVABLE" });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    const view = mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const privateChoice = screen.getByRole("checkbox", {
      name: /Flame graph scratch/,
    });
    await user.click(privateChoice);
    const start = screen.getByTestId("task-move-start");
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    const previewsBefore = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(start);
    expect(await screen.findByText(/has too much history/)).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toHaveProperty("disabled", false);
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore),
    );
    deferPreview = true;
    const retry = queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.previews(),
      type: "active",
    });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore + 1),
    );
    view.rerender(reviewDialog());
    expect(screen.queryByTestId("task-move-blocker")).toBeNull();
    laterPreview.resolve({ kind: "preview", preview: harness.inputs?.preview });
    await retry;
    expect(
      screen.getByRole("checkbox", { name: /Flame graph scratch/ }),
    ).toBeTruthy();
  });

  it("rechecks a blocked reason and keeps the review answers", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        refusals: ["CO_OWNER_OUTSIDE_TEAM", "UNKNOWN"],
      },
    };
    const preservedChoices = {
      ...INITIAL_MOVE_CHOICES,
      privateTicked: new Set(["c-scratch"]),
    };
    useTaskMoveDialogStore
      .getState()
      .setDraftChoices(moveDraftKey("task-1", "env-acme"), preservedChoices);
    mount();
    expect(await screen.findByTestId("task-move-blocker")).toBeTruthy();
    expect(screen.getByTestId("task-move-blocker").textContent).toContain(
      "isn’t in Acme Platform",
    );
    expect(screen.queryByText("The task can’t move right now")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Computer" })).toBeNull();
    const before = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["UNKNOWN"] },
    };
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("The task can’t move right now");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Check again" }),
      ).toHaveProperty("disabled", false),
    );
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByRole("combobox", { name: "Computer" });
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(before),
    );
    expect(harness.refreshDestinationSetup).toHaveBeenCalledTimes(2);
    const preview = harness.taskMove.mock.calls
      .filter(([call]) => call.op === "preview")
      .at(-1)?.[0];
    expect(
      preview?.op === "preview" ? preview.body.plan.privateChatIds : [],
    ).toContain("c-scratch");
  });

  it("reopens the size question after adding a private bot and rechecks the plan", async () => {
    const preview = INPUTS.preview;
    if (!preview) throw new Error("expected preview");
    const [bot, , , privateBot] = INPUTS.chats;
    harness.inputs = {
      ...INPUTS,
      chats: [
        bot,
        ...Array.from({ length: 999 }, (_, i) => ({
          ...bot,
          chatId: `child-${String(i)}`,
          parentChatId: bot.chatId,
        })),
        privateBot,
      ],
    };
    harness.taskMove.mockImplementation((call) => {
      if (call.op !== "preview")
        return Promise.resolve({
          kind: "move",
          move: null,
          startsAllowed: true,
        });
      const full = call.body.plan.privateChatIds.includes(privateBot.chatId);
      return Promise.resolve({
        kind: "preview",
        preview: { ...preview, refusals: full ? ["TOO_MANY_CHATS"] : [] },
      });
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Add private bots/ }),
    );
    const toggle = () =>
      screen.getByRole("checkbox", { name: /Flame graph scratch/ });
    await user.click(toggle());
    await screen.findByText(/1,001 chats: 1 too many/);
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(toggle());
    await continueMove(user);
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });

  it.each(["too-large", "TOO_MANY_CHATS"] as const)(
    "keeps a blocked tree by root ID after %s",
    async (code) => {
      const user = userEvent.setup();
      const preview = INPUTS.preview;
      if (!preview) throw new Error("expected preview");
      const [bot, other] = INPUTS.chats;
      harness.inputs = {
        ...INPUTS,
        chats: [
          bot,
          { ...bot, chatId: "child", parentChatId: bot.chatId },
          other,
        ],
      };
      harness.taskMove.mockImplementation((call) => {
        if (call.op !== "preview")
          return Promise.resolve({
            kind: "move",
            move: null,
            startsAllowed: true,
          });
        if (call.body.plan.leaveChatIds.includes(bot.chatId))
          return Promise.resolve({ kind: "preview", preview });
        return Promise.resolve({
          kind: "preview",
          preview:
            code === "too-large"
              ? {
                  ...preview,
                  blockingChats: [
                    { chatId: "child", reason: code, historyBytes: 4000000 },
                  ],
                }
              : { ...preview, refusals: [code] },
        });
      });
      mount();
      await user.click(
        await screen.findByRole("button", {
          name: code === "too-large" ? "Keep with me" : "Which bots go",
        }),
      );
      if (code === "TOO_MANY_CHATS") {
        await user.click(
          screen.getByRole("checkbox", { name: /Find the p99/ }),
        );
        await continueMove(user);
      }
      const start = await screen.findByRole("button", { name: /Move to Acme/ });
      await waitFor(() => expect(start).toHaveProperty("disabled", false));
      expect(
        screen.getByText(/Find the p99 regression, now private/),
      ).toBeTruthy();
      await user.click(start);
      await waitFor(() =>
        expect(
          harness.taskMove.mock.calls.find(
            ([call]) => call.op === "start",
          )?.[0],
        ).toMatchObject({
          body: { plan: { leaveChatIds: ["c-api"], cloudCopyChatIds: [] } },
        }),
      );
    },
  );
  it("waits for critical reads before showing any blocked remedy", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.targetAdmin = true;
    harness.readsLoading = true;
    const view = mount();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
    harness.readsLoading = false;
    view.rerender(reviewDialog());
    await screen.findByTestId("task-move-blocker");
    expect(
      screen.getByRole("button", { name: "Open team members" }),
    ).toBeTruthy();
    harness.refreshDestinationSetup.mockResolvedValue(false);
    harness.inputs = inputs;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("We couldn’t check this move");
    expect(screen.queryByTestId("task-move-start")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open team members" }),
    ).toBeNull();
  });

  it("coalesces overlapping Check again presses while critical reads refresh", async () => {
    let finish: (result: boolean) => void = () => undefined;
    const gate = {
      promise: new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    };
    harness.refreshDestinationSetup.mockReturnValue(gate.promise);
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected loaded move inputs");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    const user = userEvent.setup();
    mount();
    const checkAgain = await screen.findByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(document.activeElement).toBe(checkAgain);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(checkAgain);
    expect(harness.refreshDestinationSetup).toHaveBeenCalledOnce();
    finish(true);
    await waitFor(() =>
      expect(checkAgain.getAttribute("aria-disabled")).toBe("false"),
    );
  });

  it.each([
    ["TARGET_HOST_INVALID", /can’t be used/, "TARGET_HOST_INVALID"],
    ["on-target-computer", /already runs on/, "CHAT_NOT_MOVABLE"],
    ["on-target-computer alone", /already runs on/, null],
  ] as const)(
    "keeps %s fixable at Computer with a disabled Move",
    async (code, expected, refusal) => {
      const inputs = harness.inputs;
      if (inputs === null || inputs.preview === null)
        throw new Error("expected loaded move inputs");
      harness.inputs = {
        ...inputs,
        preview: {
          ...inputs.preview,
          refusals: refusal === null ? [] : [refusal],
          blockingChats:
            code !== "TARGET_HOST_INVALID"
              ? [{ chatId: "c-api", reason: "on-target-computer" }]
              : [],
        },
      };
      mount();
      const computer = await screen.findByRole("combobox", {
        name: "Computer",
      });
      const describedBy = computer.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      const error = document.getElementById(describedBy ?? "");
      expect(error?.textContent).toMatch(expected);
      expect(screen.queryByTestId("task-move-blocker")).toBeNull();
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        true,
      );
    },
  );

  it("locks Close while starting and keeps setup pending after a transport failure", async () => {
    const user = userEvent.setup();
    let failStart: (error: Error) => void = () => undefined;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start") {
        return new Promise((_resolve, reject) => {
          failStart = reject;
        });
      }
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    expect(
      useTaskMoveDialogStore.getState().reviews.get("task-1"),
    ).toMatchObject({
      viewerId: "user-me",
      taskId: "task-1",
      taskTitle: "Checkout latency",
      facts: { direction: "personal-to-team" },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        true,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
    failStart(new Error("network down"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Close" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveSetupStore.getState().records.size).toBe(1);
  });

  it("shows another active move and opens it without claiming it as this start", async () => {
    const user = userEvent.setup();
    const otherMoveId = "move-from-another-viewer";
    mount();
    await screen.findByRole("combobox", { name: "Computer" });
    act(() => {
      useTaskMoveDialogStore
        .getState()
        .setMoveHidden("task-1", otherMoveId, true);
      queryClient.setQueryData(taskMoveQueryKeys.move("user-me", "task-1"), {
        kind: "move",
        move: baseMove({ moveId: otherMoveId }),
        startsAllowed: false,
      });
    });
    await screen.findByText("It’s already moving");
    await user.click(screen.getByRole("button", { name: "Show the move" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", otherMoveId)),
    ).toBe(false);
  });

  it("rechecks a blocker before a successful start hands off to progress once", async () => {
    const user = userEvent.setup();
    const inputs = harness.inputs;
    if (!inputs?.preview) throw new Error("expected a preview");
    harness.inputs = {
      ...inputs,
      preview: { ...inputs.preview, refusals: ["CO_OWNER_OUTSIDE_TEAM"] },
    };
    harness.pathname = "/settings";
    let started: TaskMove | null = null;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview,
        });
      if (call.op === "start") started = baseMove({ moveId: call.body.moveId });
      return Promise.resolve({
        kind: "move",
        move: started,
        startsAllowed: !started,
      });
    });
    mount();
    await screen.findByTestId("task-move-blocker");
    harness.inputs = inputs;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(useTaskMoveDialogStore.getState().started).toBeNull();
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      harness.taskMove.mock.calls.filter(([call]) => call.op === "start"),
    ).toHaveLength(1);
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      viewerId: "user-me",
      teamName: "Acme Platform",
    });
  });

  it("hands off a polled start once from outside the task and keeps it hidden", async () => {
    const user = userEvent.setup();
    const startAnswer = Promise.withResolvers<unknown>();
    let observedMove: TaskMove | null = null;
    harness.pathname = "/settings";
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "get")
        return Promise.resolve({
          kind: "move",
          move: observedMove,
          startsAllowed: true,
        });
      if (call.op === "start") return startAnswer.promise;
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.some(([call]) => call.op === "start"),
      ).toBe(true),
    );
    expect(
      useTaskMoveDialogStore.getState().reviews.get("task-1"),
    ).toMatchObject({
      viewerId: "user-me",
      taskId: "task-1",
      taskTitle: "Checkout latency",
    });

    const start = harness.taskMove.mock.calls.find(
      ([call]) => call.op === "start",
    )?.[0];
    if (start?.op !== "start") throw new Error("Expected a start");
    const { moveId } = start.body;
    observedMove = baseMove({ moveId });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(useTaskMoveDialogStore.getState().started).toMatchObject({
      taskId: "task-1",
      moveId,
      viewerId: "user-me",
    });
    act(() =>
      useTaskMoveDialogStore.getState().setMoveHidden("task-1", moveId, true),
    );
    startAnswer.resolve({
      kind: "move",
      move: observedMove,
      startsAllowed: false,
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(harness.activate).toHaveBeenCalledTimes(1);
    expect(
      useTaskMoveDialogStore
        .getState()
        .hiddenMoveIds.has(taskMoveInstanceKey("task-1", moveId)),
    ).toBe(true);
  });

  it("returns from Settings to the open setup row with its answer intact", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      sources: INPUTS.sources,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    const savedAnswer = await screen.findByRole("radio", {
      name: /Move the saved copies/,
    });
    await user.click(savedAnswer);
    await continueMove(user);
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const setup = await screen.findByRole("button", { name: /To set up/ });
    expect(setup.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen
        .getByRole("radio", { name: /Move the saved copies/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });

  it("purges suspended choices when Settings returns on another route or a new move replaces it", async () => {
    const inputs = harness.inputs;
    if (inputs === null || inputs.preview === null)
      throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    const draftKey = moveDraftKey("task-1", "env-acme");
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      true,
    );
    harness.pathname = "/settings";
    view.rerender(reviewDialog());
    harness.pathname = "/epics/task-2/chat";
    view.rerender(reviewDialog());
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-2",
      taskTitle: "Other task",
      environmentId: "env-other",
      teamName: "Other",
    });
    expect(useTaskMoveDialogStore.getState().suspendedForConnectors).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.has(draftKey)).toBe(
      false,
    );
  });

  it("resumes after a split-pane Settings tab closes on the same route", async () => {
    const inputs = outdatedTeamInputs();
    if (inputs.preview === null) throw new Error("expected move inputs");
    harness.inputs = {
      ...inputs,
      preview: {
        ...inputs.preview,
        bindingImpacts: [
          {
            chatId: "c-api",
            provider: "slack",
            scopeLabel: "#eng",
            outcome: "may_pause",
            canConnectToPrevent: true,
          },
        ],
      },
    };
    const user = userEvent.setup();
    const view = mount();
    const copy = { name: /Move Compare pool sizes as saved/ };
    await user.click(await screen.findByRole("checkbox", copy));
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    const tabs = useTabsStore.getState();
    useTabsStore.setState({
      ...tabs,
      activeItemId: "split-settings",
      items: [
        {
          kind: "split",
          id: "split-settings",
          left: { kind: "tab", ref: { kind: "epic", id: "task-1" } },
          right: { kind: "tab", ref: { kind: "settings", id: "settings" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
    });
    view.rerender(reviewDialog());
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    const splitState = useTabsStore.getState();
    useTabsStore.setState({ ...splitState, items: [], activeItemId: null });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(
      (await screen.findByRole("button", { name: /To set up/ })).getAttribute(
        "aria-expanded",
      ),
    ).toBe("true");
    expect(
      screen.getByRole("checkbox", copy).getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() =>
      expect(harness.refreshDestinationSetup).toHaveBeenCalled(),
    );
  });
});

it.each(["lost", "refused"])(
  "ignores a late %s answer after a poll shows success",
  async (outcome) => {
    const spy = vi.spyOn(notification, "error").mockClear();
    const pending = Promise.withResolvers<unknown>();
    let current: TaskMove | null = null;
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview,
        });
      if (call.op === "start") return pending.promise;
      return Promise.resolve({
        kind: "move",
        move: current,
        startsAllowed: true,
      });
    });
    mount();
    const user = userEvent.setup();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByTestId("task-move-start"));
    const id = rememberedMove("user-me", "task-1") ?? "";
    expect(id).toBeTruthy();
    current = baseMove({ moveId: id, state: "done", endReason: "moved" });
    await queryClient.refetchQueries({
      queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    if (outcome === "lost") pending.reject(new Error("late transport error"));
    else pending.resolve({ kind: "refused", code: "ADMIN_REQUIRED" });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  },
);
it("a failed refresh then a successful empty read retires the failed start", async () => {
  const pending = Promise.withResolvers<unknown>();
  let failRead = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: harness.inputs?.preview,
      });
    if (call.op === "start") return pending.promise;
    if (failRead) return Promise.reject(new Error("offline"));
    return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
  });
  mount();
  const user = userEvent.setup();
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  expect(rememberedMove("user-me", "task-1")).toBeTruthy();
  failRead = true;
  pending.reject(new Error("offline"));
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
  failRead = false;
  const key = taskMoveQueryKeys.move("user-me", "task-1");
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: key });
  });
  clock.mockRestore();
  expect(queryClient.getQueryState(key)?.status).toBe("success");
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect([
    useTaskMoveDialogStore.getState().reviews.size,
    rememberedMove("user-me", "task-1"),
  ]).toEqual([0, null]);
});
it("preserve B when A start returns after B and verification fails", async () => {
  const pending = Promise.withResolvers<unknown>();
  let current: TaskMove | null = null;
  let offline = false;
  harness.taskMove.mockImplementation((call) => {
    if (call.op === "preview")
      return Promise.resolve({
        kind: "preview",
        preview: harness.inputs?.preview,
      });
    if (call.op === "start") return pending.promise;
    if (offline) return Promise.reject(new Error("offline"));
    return Promise.resolve({
      kind: "move",
      move: current,
      startsAllowed: true,
    });
  });
  mount();
  const user = userEvent.setup();
  const queryKey = taskMoveQueryKeys.move("user-me", "task-1");
  await waitFor(() =>
    expect(screen.getByTestId("task-move-start")).toHaveProperty(
      "disabled",
      false,
    ),
  );
  await user.click(screen.getByTestId("task-move-start"));
  const id = rememberedMove("user-me", "task-1") ?? "";
  expect(id).toBeTruthy();
  current = baseMove({ moveId: id, state: "done", endReason: "moved" });
  await queryClient.refetchQueries({ queryKey });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  current = baseMove({
    moveId: crypto.randomUUID(),
    state: "done",
    endReason: "moved",
  });
  await queryClient.refetchQueries({ queryKey });
  expect(queryClient.getQueryData(queryKey)).toMatchObject({ move: current });
  offline = true;
  pending.resolve({
    kind: "move",
    move: baseMove({ moveId: id }),
    startsAllowed: false,
  });
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  expect(queryClient.getQueryData(queryKey)).toMatchObject({ move: current });
});

it("ignores a read begun before losing the start reply", async () => {
  const overlap = Promise.withResolvers<unknown>();
  const start = Promise.withResolvers<unknown>();
  const key = taskMoveQueryKeys.move("user-me", "task-1");
  let reads = 0;
  let id = "";
  const spy = vi.spyOn(notification, "error").mockClear();
  harness.taskMove.mockImplementation(async (call) => {
    if (call.op === "preview")
      return { kind: "preview", preview: harness.inputs?.preview };
    if (call.op === "start") {
      id = call.body.moveId;
      return start.promise;
    }
    reads++;
    if (reads === 1) return { kind: "move", move: null, startsAllowed: true };
    if (reads === 2) return overlap.promise;
    return {
      kind: "move",
      move: baseMove({ moveId: id, state: "done", endReason: "moved" }),
      startsAllowed: true,
    };
  });
  mount();
  const user = userEvent.setup();
  const btn = await screen.findByTestId("task-move-start");
  await waitFor(() => expect(btn).toHaveProperty("disabled", false));
  await user.click(btn);
  await waitFor(() => expect(id).toBeTruthy());
  expect(reads).toBe(1);
  const concurrent = queryClient.resetQueries({ queryKey: key, exact: true });
  expect(reads).toBe(2);
  start.reject(new Error("lost"));
  await act(async () => {
    await Promise.resolve();
  });
  overlap.resolve({ kind: "move", move: null, startsAllowed: true });
  await concurrent;
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});

it.each([
  "previous-done",
  "unavailable",
  "refusal",
  "delayed-verification",
  "unknown-previous",
] as const)("settles a lost start with %s", async (mode) => {
  const spy = vi.spyOn(notification, "error").mockClear();
  const prev = baseMove({
    moveId: crypto.randomUUID(),
    state: "done",
    endReason: "moved",
  });
  let stage = "initial";
  const fresh = Promise.withResolvers<unknown>();
  const old = mode === "previous-done" ? prev : null;
  const read = { kind: "move", move: old, startsAllowed: true };
  harness.taskMove.mockImplementation(async (call) => {
    if (call.op === "preview")
      return { kind: "preview", preview: harness.inputs?.preview };
    if (call.op === "start") {
      stage = "verify";
      throw new Error("network");
    }
    if (stage === "verify") {
      if (mode === "unavailable") throw new Error("offline");
      if (mode === "delayed-verification") return fresh.promise;
      if (mode === "unknown-previous") return { ...read, move: prev };
      if (mode === "refusal") return { kind: "refused", code: "NOT_OWNER" };
    }
    return read;
  });
  mount();
  const user = userEvent.setup();
  const start = () => screen.getByTestId("task-move-start");
  await waitFor(() => expect(start()).toHaveProperty("disabled", false));
  await user.click(start());
  await waitFor(() => expect(stage).toBe("verify"));
  if (mode === "delayed-verification") {
    try {
      await waitFor(() =>
        expect(screen.getByRole("dialog").textContent).toContain(
          "This move couldn't be checked",
        ),
      );
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      fresh.resolve(read);
      spy.mockRestore();
    }
    return;
  }
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  if (mode === "unavailable") {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "This move couldn't be checked",
      ),
    );
    expect(spy).not.toHaveBeenCalled();
    stage = "recover";
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
  }
  if (mode === "refusal") {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "Only the owner",
      ),
    );
    expect(screen.queryByTestId("task-move-start")).toBeNull();
  } else {
    await waitFor(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "This move couldn't be checked",
      ),
    );
    expect(start()).toHaveProperty("disabled", true);
    expect(spy).not.toHaveBeenCalled();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.now() + TASK_MOVE_TIMEOUT_MS + 1);
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
    clock.mockRestore();
    if (mode === "unknown-previous") {
      expect(notification.getToasts()).toContainEqual(
        expect.objectContaining({
          title: "We couldn't confirm this move. Check the task.",
        }),
      );
    } else {
      expect(spy).toHaveBeenCalledWith("Couldn't start the move. Try again.");
    }
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
    expect(spy).toHaveBeenCalledTimes(mode === "unknown-previous" ? 0 : 1);
  }
  spy.mockRestore();
});
