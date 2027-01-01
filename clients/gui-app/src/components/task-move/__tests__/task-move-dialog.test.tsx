import { toast as notification } from "sonner";
import { rememberedMove } from "@/stores/task-move/task-move-window";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveSetupStore } from "@/stores/task-move/task-move-setup-store";
import type { MovePlaceLabel } from "@/lib/task-move/task-move-overview";
import { useTabsStore } from "@/stores/tabs/store";
import {
  moveDraftKey,
  taskMoveInstanceKey,
  useTaskMoveDialogStore,
} from "@/stores/task-move/task-move-dialog-store";
import type { MoveInputs } from "@/lib/task-move/task-move-overview";
import {
  INPUTS,
  MINI,
  baseMove,
} from "@/lib/task-move/__tests__/task-move-fixtures";

const harness = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  inputs: null as MoveInputs | null,
  source: { kind: "personal", name: "Personal" } as MovePlaceLabel | null,
  refreshDestinationSetup: vi.fn(),
  recheckingSources: false,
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
  closeSystemOverlay: vi.fn(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/task-move/use-task-move-reads", () => ({
  useTaskMoveReads: () => ({
    inputs: harness.inputs,
    source: harness.source,
    loading: false,
    recheckingSources: harness.recheckingSources,
    failed: false,
    outsideOwner: false,
    refreshDestinationSetup: harness.refreshDestinationSetup,
  }),
}));

const { TaskMoveDialogHost } = await import("../task-move-dialog");
let queryClient: QueryClient;

function mount() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TaskMoveDialogHost />
    </QueryClientProvider>,
  );
  useTaskMoveDialogStore.getState().openOverview({
    taskId: "task-1",
    taskTitle: "Checkout latency",
    environmentId: "env-acme",
    teamName: "Acme Platform",
  });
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
  harness.recheckingSources = false;
  harness.pathname = "/";
  harness.search = "";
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

describe("task move review", () => {
  it("places the route above the review and permanent losses above the buttons", async () => {
    harness.inputs = INPUTS;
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
    harness.inputs = INPUTS;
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
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(header?.textContent).not.toContain("Personal");

    harness.source = { kind: "loading" };
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    expect(header?.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  });

  it("focuses the title on opening and keeps focus on the setup disclosure", async () => {
    const user = userEvent.setup();
    harness.inputs = INPUTS;
    mount();
    const choice = await screen.findByRole("radio", {
      name: /Move Compare pool sizes as saved/,
    });
    expect(document.activeElement).toBe(screen.getByRole("heading"));
    await user.click(choice);
    expect(document.activeElement).toBe(choice);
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
        name: /Move Compare pool sizes as saved/,
      }),
    );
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
    await screen.findByText(/couldn't be checked/);
    expect(move).toHaveProperty("disabled", true);
    expect(document.activeElement).toBe(screen.getByRole("heading"));
  });

  it("offers Check again in Stays when a source computer is unchecked", async () => {
    harness.inputs = INPUTS;
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole("button", { name: /Stays/ }));
    const computer = await screen.findByRole("group", { name: "Mac mini" });
    expect(computer.textContent).toContain("Off, not checked");
    const checkAgain = within(computer).getByRole("button", {
      name: "Check again",
    });
    await user.click(checkAgain);
    expect(harness.refreshDestinationSetup).toHaveBeenCalled();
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
      const radio = { name: /Move Compare pool sizes as saved on/ };
      await user.click(await screen.findByRole("radio", radio));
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
        await waitFor(() =>
          expect(screen.getByRole("radio", radio)).toHaveProperty(
            "disabled",
            true,
          ),
        );
        harness.inputs = original;
        await refresh();
        await waitFor(() =>
          expect(screen.getByRole("radio", radio)).toHaveProperty(
            "disabled",
            false,
          ),
        );
      }
      expect(
        screen.getByRole("radio", radio).getAttribute("aria-checked"),
      ).toBe("false");
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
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
        name: /Move Compare pool sizes as saved/,
      });
      await user.click(answer);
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
        answer,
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
    const group = await screen.findByRole("radiogroup", {
      name: /Find the p99 regression.*MacBook Pro/,
    });
    const disabled = within(group).getByRole("radio", { name: /Move Find/ });
    expect(disabled).toHaveProperty("disabled", true);
    expect(group.textContent).toContain("Mac mini");
  });

  it("describes an anonymous loss without assuming an invitation", async () => {
    harness.inputs = {
      ...INPUTS,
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

  it("warns about private workers only after choosing to move the offline bot", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
      chats: [
        ...INPUTS.chats,
        {
          ...INPUTS.chats[2],
          isPrivate: true,
          chatId: "child",
          parentChatId: "c-pool",
          chatKind: "agent",
        },
      ],
    };
    mount();
    const sync = await screen.findByRole("radio", {
      name: /Move Compare pool sizes/,
    });
    const warning = /will see 1 private chat of Compare pool sizes/;
    expect(screen.queryByText(warning)).toBeNull();
    await user.click(sync);
    expect(screen.getByText(warning)).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /Leave with me/ }));
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
  });

  it("reports worker counts beside private bot choices", async () => {
    const user = userEvent.setup();
    harness.inputs = {
      ...INPUTS,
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
      await screen.findByText(/Another bot has the same ID\./),
    ).toBeTruthy();

    expect(start()).toHaveProperty("disabled", true);
    expect(checkbox().getAttribute("aria-checked")).toBe("true");
    expect(checkbox()).toHaveProperty("disabled", false);
    await user.click(checkbox());
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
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
      sources: INPUTS.sources,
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

  it("discards saved setup and invalidates preview on a definite start refusal", async () => {
    const user = userEvent.setup();
    harness.taskMove.mockImplementation((call) => {
      if (call.op === "preview")
        return Promise.resolve({
          kind: "preview",
          preview: harness.inputs?.preview ?? null,
        });
      if (call.op === "start")
        return Promise.resolve({ kind: "refused", code: "CHAT_NOT_MOVABLE" });
      return Promise.resolve({ kind: "move", move: null, startsAllowed: true });
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId("task-move-start")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    const previewsBefore = harness.taskMove.mock.calls.filter(
      ([call]) => call.op === "preview",
    ).length;
    await user.click(screen.getByTestId("task-move-start"));
    await waitFor(() =>
      expect(useTaskMoveSetupStore.getState().records.size).toBe(0),
    );
    await waitFor(() =>
      expect(
        harness.taskMove.mock.calls.filter(([call]) => call.op === "preview")
          .length,
      ).toBeGreaterThan(previewsBefore),
    );
    expect(useTaskMoveDialogStore.getState().reviews.has("task-1")).toBe(false);
  });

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
      name: /Move Compare pool sizes as saved/,
    });
    await user.click(savedAnswer);
    await user.click(await screen.findByRole("button", { name: /To set up/ }));
    await user.click(
      await screen.findByRole("button", { name: "Connect now" }),
    );
    expect(
      useTaskMoveDialogStore.getState().suspendedForConnectors,
    ).not.toBeNull();
    expect(harness.navigate).toHaveBeenCalledWith("mcp-servers");
    harness.pathname = "/settings";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    harness.pathname = "/";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    const setup = await screen.findByRole("button", { name: /To set up/ });
    expect(setup.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen
        .getByRole("radio", { name: /Move Compare pool sizes as saved/ })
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
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    harness.pathname = "/epics/task-2/chat";
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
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
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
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
  failRead = false;
  const key = taskMoveQueryKeys.move("user-me", "task-1");
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: key });
  });
  expect(queryClient.getQueryState(key)?.status).toBe("success");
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
  const initial = Promise.withResolvers<unknown>();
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
    if (reads === 1) return initial.promise;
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
  const concurrent = queryClient.refetchQueries({ queryKey: key });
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
        "Only the task's owner",
      ),
    );
    expect(start()).toHaveProperty("disabled", true);
  } else {
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("Couldn't start the move. Try again."),
    );
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: taskMoveQueryKeys.move("user-me", "task-1"),
      });
    });
    expect(spy).toHaveBeenCalledTimes(1);
  }
  spy.mockRestore();
});
