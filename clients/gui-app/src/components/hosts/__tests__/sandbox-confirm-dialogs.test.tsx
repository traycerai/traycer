import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render as renderWithProviders,
  screen,
  within,
} from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import type { RunningTask } from "@/hooks/host/use-running-agents";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  createTerminalSessionStore,
  type TerminalSessionStoreHandle,
} from "@/stores/terminals/terminal-session-store";
import {
  agentSessionFixture,
  liveSessionReport,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  WAKE_STRING_DISK,
  WAKE_STRING_MEMORY,
} from "@/lib/sandboxes/sandbox-strings";
import {
  chooseAcme,
  ACME_ACCOUNT,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { SandboxChangePayerDialog } from "@/components/hosts/sandbox-change-payer-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";

const mocks = vi.hoisted(() => ({
  programMaximum: undefined as number | undefined,
  report: { kind: "unknown" } as SandboxSessionReport,
  configuration: { kind: "personal" } as SandboxPageConfiguration | null,
  runningTasks: [] as ReadonlyArray<RunningTask>,
  wake: null as string | null,
  handles: [] as TerminalSessionStoreHandle[],
  handleHosts: new WeakMap<TerminalSessionStoreHandle, string>(),
  openTile: vi.fn<(intent: TileOpenIntent) => NestedFocusTarget | null>(),
  routeNotification: vi.fn<(navigate: unknown, target: unknown) => boolean>(),
  destroyMutate: vi.fn<(variables: undefined, options: object) => void>(),
  patchMutate: vi.fn<(variables: object, options: object) => void>(),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({ report: mocks.report, failed: false }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return {
      ...actual,
      useSandboxConfigurations: () => ({
        configurations:
          mocks.configuration === null
            ? [{ kind: "personal" as const }]
            : [{ kind: "personal" as const }, mocks.configuration],
        teamEnvironmentIds: new Set(
          mocks.configuration?.kind === "team" &&
            mocks.configuration.environmentId !== null
            ? [mocks.configuration.environmentId]
            : [],
        ),
        complete: true,
        personalEnvironmentId:
          mocks.configuration?.kind === "personal" ? "env-personal" : null,
      }),
      useSandboxWakeString: () => mocks.wake,
    };
  },
);
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-keep-mutation", () => ({
  useSandboxKeep: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: { keepProgramsMaxMinutes: mocks.programMaximum },
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-patch-mutation", () => ({
  useSandboxPatch: () => ({ isPending: false, mutate: mocks.patchMutate }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-destroy-mutation", () => ({
  useSandboxDestroy: () => ({
    isPending: false,
    mutate: mocks.destroyMutate,
  }),
}));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/host/use-running-agents", () => ({
  useRunningAgents: () => mocks.runningTasks,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/lib/notifications", () => ({
  routeNotificationForHost: (navigate: unknown, target: unknown) =>
    mocks.routeNotification(navigate, target),
}));
vi.mock("@/lib/registries/terminal-session-registry", () => ({
  getTerminalSessionRegistry: () => ({
    listHandles: () => mocks.handles,
    subscribe: () => () => undefined,
  }),
  getTerminalSessionHandleHostId: (handle: TerminalSessionStoreHandle) =>
    mocks.handleHosts.get(handle) ?? null,
}));

import {
  SandboxDestroyDialog,
  SandboxIdleSettingsDialog,
  SandboxKeepDialog,
  SandboxStopDialog,
  SandboxSuspendAnywayDialog,
  SandboxSuspendDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";

const NAME = "build-box";
const SANDBOX = sandboxSummaryFixture({
  displayName: NAME,
  state: "awake",
  environmentId: "env-personal",
});
// The configuration and the row share this id, or the resolver reads the row as Personal.
const TEAM_ENVIRONMENT_ID = "env-team-1";
const TEAM_SANDBOX = sandboxSummaryFixture({
  displayName: NAME,
  state: "awake",
  environmentId: TEAM_ENVIRONMENT_ID,
});

function render(element: ReactElement) {
  const client = new QueryClient();
  return renderWithProviders(element, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function pickRestingNever(): void {
  fireEvent.click(
    screen.getByRole("combobox", { name: "Destroy when asleep for unit" }),
  );
  fireEvent.click(screen.getByRole("option", { name: "never" }));
}

function sessionsLine(): string {
  return screen.getByTestId("sandbox-confirm-sessions-line").textContent;
}

describe("sandbox confirm dialogs", () => {
  beforeEach(() => {
    mocks.report = { kind: "unknown" };
    mocks.configuration = { kind: "personal" };
    mocks.runningTasks = [];
    mocks.wake = null;
    mocks.handles = [];
    mocks.handleHosts = new WeakMap();
    mocks.openTile.mockReset();
    mocks.routeNotification.mockReset();
    mocks.destroyMutate.mockReset();
    mocks.programMaximum = undefined;
    mocks.patchMutate.mockReset();
  });
  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("says how many sessions are running, with the caption", () => {
    // A shell the list leaves out keeps Suspend's plain question.
    mocks.report = {
      ...liveSessionReport(
        {
          agents: [agentSessionFixture({})],
          terminals: [
            terminalSessionFixture({ sessionId: "t1", name: "build" }),
            terminalSessionFixture({ sessionId: "t2", name: "tests" }),
          ],
        },
        true,
      ),
      shells: 1,
    };
    render(
      <SandboxSuspendDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />,
    );
    // The count, then each session's pill.
    expect(sessionsLine()).toBe("3 sessions runningPlannerbuildtests");
    expect(
      screen.getByTestId("sandbox-confirm-sessions").textContent,
    ).toContain(
      "Known running agents and Task terminals. Other sessions may also keep this sandbox awake.",
    );
  });

  it.each([
    ["Suspend", SandboxSuspendDialog, "sandbox-confirm-suspend"],
    ["Stop", SandboxStopDialog, "sandbox-confirm-stop"],
  ])(
    "%s requires running agent turns and shells to finish or be stopped first",
    (_name, Dialog, testId) => {
      render(
        <Dialog
          sandbox={SANDBOX}
          name={SANDBOX.displayName}
          open
          onOpenChange={vi.fn()}
        />,
      );

      const copy = screen.getByTestId(testId).textContent;
      expect(copy).toContain("Finish or stop running agent turns and shells");
      expect(copy).not.toContain("interrupted");
      expect(copy).not.toContain("ends every process");
    },
  );

  const ONE_TERMINAL = {
    agents: [],
    terminals: [terminalSessionFixture({})],
  };

  function renderSuspendQuestion(sandbox: SandboxSummary): void {
    render(
      <SandboxSuspendDialog sandbox={sandbox} open onOpenChange={vi.fn()} />,
    );
  }

  it("asks Suspend anyway at once when the list names every open session", () => {
    mocks.report = liveSessionReport(ONE_TERMINAL, true);

    renderSuspendQuestion(SANDBOX);

    expect(
      screen.getByRole("heading", { name: `Suspend ${NAME} anyway?` }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suspend anyway" })).toBeTruthy();
  });

  const SESSIONS_CARRY_ON =
    "Agents and terminals pause and carry on after Resume. If their memory can't be restored, they stop and unsaved work is lost.";
  const SESSIONS_MAY_STOP =
    "This sandbox is still running and charges continue. Active agents and terminals may stop. Unsaved work may be lost.";

  it.each([
    ["keeps memory", WAKE_STRING_MEMORY, SESSIONS_CARRY_ON, SESSIONS_MAY_STOP],
    [
      "keeps only the disk",
      WAKE_STRING_DISK,
      SESSIONS_MAY_STOP,
      SESSIONS_CARRY_ON,
    ],
    [
      "keeps something the app does not know",
      null,
      SESSIONS_MAY_STOP,
      SESSIONS_CARRY_ON,
    ],
  ])(
    "says what happens to open sessions in both Suspend anyway questions when a Suspend %s",
    (_label, wake, shown, hidden) => {
      mocks.wake = wake;
      mocks.report = liveSessionReport(ONE_TERMINAL, true);

      for (const Dialog of [SandboxSuspendDialog, SandboxSuspendAnywayDialog]) {
        render(<Dialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />);

        expect(screen.getByText(shown)).toBeTruthy();
        expect(screen.queryByText(hidden)).toBeNull();
        cleanup();
      }
    },
  );

  it("asks Suspend anyway for one's own unnamed terminal outside a task", () => {
    mocks.wake = WAKE_STRING_MEMORY;
    mocks.report = liveSessionReport(
      {
        agents: [],
        terminals: [terminalSessionFixture({ taskId: null, name: null })],
      },
      true,
    );

    renderSuspendQuestion(SANDBOX);

    expect(
      screen.getByRole("heading", { name: `Suspend ${NAME} anyway?` }),
    ).toBeTruthy();
    expect(screen.getByText(SESSIONS_CARRY_ON)).toBeTruthy();
    expect(screen.getByTestId("sandbox-confirm-session-pill").textContent).toBe(
      "Terminal",
    );
  });

  it.each<readonly [string, SandboxSessionReport, SandboxSummary]>([
    [
      "no session is open",
      liveSessionReport({ agents: [], terminals: [] }, false),
      SANDBOX,
    ],
    [
      "a chat is another member's",
      liveSessionReport(
        {
          agents: [
            agentSessionFixture({
              taskId: null,
              sessionId: "opaque-1",
              name: null,
            }),
          ],
          terminals: [],
        },
        true,
      ),
      SANDBOX,
    ],
    [
      "a background shell runs",
      { ...liveSessionReport(ONE_TERMINAL, true), shells: 1 },
      SANDBOX,
    ],
    [
      "the host does not count shells",
      { ...liveSessionReport(ONE_TERMINAL, true), shells: null },
      SANDBOX,
    ],
    [
      "the sandbox runs Windows",
      liveSessionReport(ONE_TERMINAL, true),
      { ...SANDBOX, os: "windows" },
    ],
    [
      "a chat of one's own has no name yet",
      liveSessionReport(
        { agents: [agentSessionFixture({ name: null })], terminals: [] },
        true,
      ),
      SANDBOX,
    ],
    ["the report is not live", { kind: "stale", count: 1, at: 1_000 }, SANDBOX],
  ])("asks the plain Suspend question when %s", (_label, report, sandbox) => {
    mocks.report = report;

    renderSuspendQuestion(sandbox);

    expect(
      screen.getByRole("heading", { name: `Suspend ${NAME}?` }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suspend" })).toBeTruthy();
  });

  describe("the named sessions", () => {
    const HOST_ID = SANDBOX.hostId;

    function focusAgents(
      agents: ReadonlyArray<{
        readonly agentId: string;
        readonly title: string;
        readonly hostId: string;
      }>,
    ): void {
      mocks.runningTasks = [{ epicId: "epic-1", agents }];
    }

    function openTerminal(title: string, hostId: string): void {
      const handle = createTerminalSessionStore({
        scope: { kind: "epic", epicId: "epic-1" },
        sessionId: "term-1",
        cols: 80,
        rows: 24,
        reattachMode: "fresh",
        viewer: "presentation",
        streamClientFactory: () => ({
          supportsViewerFrames: () => false,
          sendAction: () => undefined,
          close: () => undefined,
        }),
      });
      handle.store.setState({ status: "running", title });
      mocks.handles = [handle];
      mocks.handleHosts.set(handle, hostId);
      useEpicCanvasStore.setState({
        tabsById: {
          "tab-1": { tabId: "tab-1", epicId: "epic-1", name: "Epic" },
        },
        canvasByTabId: {
          "tab-1": {
            root: {
              kind: "pane",
              id: "pane-1",
              tabInstanceIds: ["inst-1"],
              activeTabId: "inst-1",
              previewTabId: null,
              activationHistory: ["inst-1"],
            },
            activePaneId: "pane-1",
            sizesByGroupId: {},
            tilesByInstanceId: {
              "inst-1": {
                id: "term-1",
                instanceId: "inst-1",
                type: "terminal",
                name: "Shell",
                titleSource: "default",
                hostId,
                cwd: "/repo",
              },
            },
          },
        },
      });
    }

    it("lists a running agent on the sandbox's host and not one on another", () => {
      focusAgents([
        { agentId: "a1", title: "Planner", hostId: HOST_ID },
        { agentId: "a2", title: "Elsewhere", hostId: "other-host" },
      ]);
      render(
        <SandboxSuspendDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />,
      );
      const list = screen.getByTestId("known-host-sessions");
      expect(list.textContent).toBe("Planner");
    });

    it("lists an open Task terminal on the sandbox's host by its title", () => {
      openTerminal("make watch", HOST_ID);
      render(
        <SandboxStopDialog
          sandbox={SANDBOX}
          name={SANDBOX.displayName}
          open
          onOpenChange={vi.fn()}
        />,
      );
      expect(screen.getByTestId("known-host-sessions").textContent).toBe(
        "make watch",
      );
    });

    it("draws each session as a pill beside the line, by its name", () => {
      mocks.report = liveSessionReport(
        {
          agents: [agentSessionFixture({ name: "Planner" })],
          terminals: [terminalSessionFixture({ name: null })],
        },
        true,
      );
      render(
        <SandboxSuspendDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />,
      );
      expect(
        screen
          .getAllByTestId("sandbox-confirm-session-pill")
          .map((pill) => pill.textContent),
      ).toEqual(["Planner", "Terminal"]);
    });

    it("closes the dialog when a named session is opened", () => {
      focusAgents([{ agentId: "a1", title: "Planner", hostId: HOST_ID }]);
      mocks.routeNotification.mockReturnValue(true);
      const onOpenChange = vi.fn();
      render(
        <SandboxSuspendDialog
          sandbox={SANDBOX}
          open
          onOpenChange={onOpenChange}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Planner" }));
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    describe("the host's own list", () => {
      const WITHOUT_TILE_NAME = "idle shell";

      function renderSuspend(): void {
        render(
          <SandboxSuspendDialog
            sandbox={SANDBOX}
            open
            onOpenChange={vi.fn()}
          />,
        );
      }

      it("lists only the named sessions, a terminal agent not renamed as Terminal agent", () => {
        // A shell the list leaves out keeps Suspend's plain question.
        mocks.report = {
          ...liveSessionReport(
            {
              agents: [
                agentSessionFixture({ sessionId: "c1", name: "Planner" }),
                agentSessionFixture({ sessionId: "c2", name: null }),
                agentSessionFixture({
                  kind: "terminal-agent",
                  sessionId: "ta1",
                  name: null,
                }),
              ],
              terminals: [
                terminalSessionFixture({ sessionId: "t1", name: "make watch" }),
                terminalSessionFixture({ sessionId: "t2", name: null }),
              ],
            },
            true,
          ),
          shells: 1,
        };
        renderSuspend();

        expect(screen.getByTestId("known-host-sessions").textContent).toBe(
          "PlannerTerminal agentmake watch",
        );
        expect(
          screen.queryByRole("button", { name: "Terminal agent" }),
        ).toBeNull();
        expect(
          screen.getByText(
            "Known running agents and Task terminals. Other sessions may also keep this sandbox awake.",
          ),
        ).toBeDefined();
      });

      it("routes a chat to its task and closes the dialog when it opens", () => {
        mocks.report = liveSessionReport(
          {
            agents: [
              agentSessionFixture({
                sessionId: "chat-7",
                taskId: "epic-7",
                name: "Planner",
              }),
            ],
            terminals: [],
          },
          true,
        );
        mocks.routeNotification.mockReturnValue(true);
        const onOpenChange = vi.fn();
        render(
          <SandboxSuspendDialog
            sandbox={SANDBOX}
            open
            onOpenChange={onOpenChange}
          />,
        );

        fireEvent.click(screen.getByRole("button", { name: "Planner" }));

        expect(mocks.routeNotification.mock.calls[0]?.[1]).toEqual({
          kind: "chat",
          epicId: "epic-7",
          chatId: "chat-7",
        });
        expect(onOpenChange).toHaveBeenCalledWith(false);
      });

      it("routes to the tile of a terminal that has one, and lists one without a tile as plain text", () => {
        openTerminal("make watch", SANDBOX.hostId);
        mocks.report = liveSessionReport(
          {
            agents: [],
            terminals: [
              terminalSessionFixture({
                sessionId: "term-1",
                taskId: "epic-1",
                name: "make watch",
              }),
              terminalSessionFixture({
                sessionId: "term-9",
                taskId: "epic-1",
                name: WITHOUT_TILE_NAME,
              }),
            ],
          },
          false,
        );
        renderSuspend();

        expect(
          screen.queryByRole("button", { name: WITHOUT_TILE_NAME }),
        ).toBeNull();
        const list = screen.getByTestId("known-host-sessions");
        expect(within(list).getByText(WITHOUT_TILE_NAME)).toBeDefined();

        fireEvent.click(
          within(list).getByRole("button", { name: "make watch" }),
        );

        expect(mocks.routeNotification).toHaveBeenCalledTimes(1);
        expect(mocks.routeNotification.mock.calls[0]?.[1]).toEqual({
          kind: "terminal",
          epicId: "epic-1",
          terminalId: "term-1",
          tabId: "tab-1",
          paneId: "pane-1",
          tileInstanceId: "inst-1",
        });
      });

      it("links no terminal to a tile on another host", () => {
        openTerminal("make watch", "other-host");
        mocks.report = liveSessionReport(
          {
            agents: [],
            terminals: [
              terminalSessionFixture({
                sessionId: "term-1",
                taskId: "epic-1",
                name: "make watch",
              }),
            ],
          },
          false,
        );
        renderSuspend();

        const list = screen.getByTestId("known-host-sessions");
        expect(within(list).getByText("make watch")).toBeDefined();
        expect(within(list).queryByRole("button")).toBeNull();
      });

      it("falls back to what this window knows when the report is not live", () => {
        focusAgents([{ agentId: "a1", title: "Planner", hostId: HOST_ID }]);
        mocks.report = { kind: "stale", count: 2, at: 1_000 };
        renderSuspend();

        expect(screen.getByTestId("known-host-sessions").textContent).toBe(
          "Planner",
        );
      });
    });

    it.each([
      [
        "Suspend",
        SandboxSuspendDialog,
        "sandbox-confirm-suspend",
        "Storage uses acme's credits.",
      ],
      [
        "Stop",
        SandboxStopDialog,
        "sandbox-confirm-stop",
        "The disk is kept at the lower storage rate on acme's credits.",
      ],
    ])(
      "ends a team %s dialog's sessions block at the caption, with no sentence about who is told",
      (_name, Dialog, dialogTestId, teamStorageLine) => {
        mocks.configuration = {
          kind: "team",
          teamId: "team-1",
          teamName: "acme",
          environmentId: TEAM_ENVIRONMENT_ID,
        };
        // A shell the list leaves out keeps Suspend's plain question.
        mocks.report = {
          ...liveSessionReport(
            { agents: [agentSessionFixture({})], terminals: [] },
            true,
          ),
          shells: 1,
        };
        render(
          <Dialog
            sandbox={TEAM_SANDBOX}
            name={TEAM_SANDBOX.displayName}
            open
            onOpenChange={vi.fn()}
          />,
        );

        expect(screen.getByTestId(dialogTestId).textContent).toContain(
          teamStorageLine,
        );

        expect(
          screen.getByText(
            "Known running agents and Task terminals. Other sessions may also keep this sandbox awake.",
          ),
        ).toBeDefined();
        expect(
          screen.getByTestId("sandbox-confirm-sessions").textContent,
        ).not.toContain("told");
      },
    );

    it("ends the Destroy dialog's sessions block at the caption, with no sentence about who is told", () => {
      mocks.report = liveSessionReport(
        { agents: [agentSessionFixture({})], terminals: [] },
        true,
      );
      render(
        <SandboxDestroyDialog
          name={SANDBOX.displayName}
          hostState={undefined}
          sandbox={SANDBOX}
          open
          onOpenChange={vi.fn()}
          onDestroyed={null}
        />,
      );
      expect(
        screen.getByText(
          "Known running agents and Task terminals. Other sessions may also be interrupted.",
        ),
      ).toBeDefined();
      expect(
        screen.getByTestId("sandbox-confirm-sessions").textContent,
      ).not.toContain("told");
    });
  });

  it("says 1 session running in the singular", () => {
    mocks.report = liveSessionReport(
      { agents: [], terminals: [terminalSessionFixture({})] },
      false,
    );
    render(
      <SandboxStopDialog
        sandbox={SANDBOX}
        name={SANDBOX.displayName}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(sessionsLine()).toBe("1 session runningbuild");
  });

  it("says the count is unknown, never a zero, when no report is held", () => {
    render(
      <SandboxSuspendDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />,
    );
    expect(sessionsLine()).toBe("Sessions unknown · no report yet");
  });

  describe("Destroy", () => {
    function renderDestroy(): void {
      render(
        <SandboxDestroyDialog
          name={SANDBOX.displayName}
          hostState={undefined}
          sandbox={SANDBOX}
          open
          onOpenChange={vi.fn()}
          onDestroyed={null}
        />,
      );
    }

    it("names the live count in the outcome sentence", () => {
      mocks.report = liveSessionReport(
        {
          agents: [agentSessionFixture({})],
          terminals: [terminalSessionFixture({})],
        },
        true,
      );
      renderDestroy();
      expect(
        screen.getByTestId("confirm-destructive-dialog").textContent,
      ).toContain("Destroying ends 1 agent and 1 terminal.");
      expect(
        screen.getByTestId("confirm-destructive-dialog").textContent,
      ).not.toMatch(/bots?.*stop|stop.*bots?/iu);
      expect(
        screen.getByTestId("confirm-destructive-dialog").textContent,
      ).toMatch(/published history.*remain|published.*history.*stay/iu);
    });

    it("says every running session ends when the count is unknown", () => {
      renderDestroy();
      expect(
        screen.getByTestId("confirm-destructive-dialog").textContent,
      ).toContain("Destroying ends every running session.");
    });

    it("keeps Destroy disabled until the typed name matches", () => {
      renderDestroy();
      const confirm = screen.getByTestId("confirm-action");
      const input = screen.getByTestId("sandbox-confirm-destroy-typed");
      expect(confirm.hasAttribute("disabled")).toBe(true);

      fireEvent.change(input, { target: { value: "build" } });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      fireEvent.click(confirm);
      expect(mocks.destroyMutate).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: ` ${NAME} ` } });
      expect(confirm.hasAttribute("disabled")).toBe(false);
      fireEvent.click(confirm);
      expect(mocks.destroyMutate).toHaveBeenCalledTimes(1);
    });
  });
  describe("Destroy, by what runs on the sandbox", () => {
    const TAIL =
      "The disk and its files are lost. Published chat history stays readable.";

    it("names the live split, then lists the named sessions and gives the caption, with no count line", () => {
      mocks.report = liveSessionReport(
        {
          agents: [agentSessionFixture({ name: "Planner" })],
          terminals: [
            terminalSessionFixture({ sessionId: "t1", name: "make watch" }),
            terminalSessionFixture({ sessionId: "t2", name: null }),
          ],
        },
        true,
      );
      render(
        <SandboxDestroyDialog
          name={SANDBOX.displayName}
          hostState={undefined}
          sandbox={SANDBOX}
          open
          onOpenChange={vi.fn()}
          onDestroyed={null}
        />,
      );

      const description = screen.getByText(
        `Destroying ends 1 agent and 2 terminals. ${TAIL}`,
      );
      const list = screen.getByTestId("known-host-sessions");
      const caption = screen.getByText(
        "Known running agents and Task terminals. Other sessions may also be interrupted.",
      );
      expect(list.textContent).toBe("Plannermake watch");
      expect(
        description.compareDocumentPosition(list) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        list.compareDocumentPosition(caption) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.queryByTestId("sandbox-confirm-sessions-line")).toBeNull();
    });

    it.each(["stopped", "released"] as const)(
      "says nothing runs on an ordinary %s sandbox, with no sessions block",
      (state) => {
        render(
          <SandboxDestroyDialog
            name={NAME}
            hostState={undefined}
            sandbox={sandboxSummaryFixture({
              displayName: NAME,
              state,
            })}
            open
            onOpenChange={vi.fn()}
            onDestroyed={null}
          />,
        );

        expect(
          screen.getByText(`Nothing is running on it. ${TAIL}`),
        ).toBeDefined();
        expect(screen.queryByText(/bots? stop working/u)).toBeNull();
        expect(screen.queryByTestId("sandbox-confirm-sessions")).toBeNull();
      },
    );
  });

  it("keeps the opening sentence for a sandbox already mid-destroy, never Nothing is running", () => {
    render(
      <SandboxDestroyDialog
        name={NAME}
        hostState={undefined}
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          state: "destroying",
        })}
        open
        onOpenChange={vi.fn()}
        onDestroyed={null}
      />,
    );

    const dialog = screen.getByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain(
      "Destroying ends every running session.",
    );
    expect(dialog.textContent).not.toContain("Nothing is running on it.");
  });

  it("gives the Keep dialog no sessions block, which Suspend and Stop keep", () => {
    mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
    render(<SandboxKeepDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />);

    expect(screen.queryByTestId("sandbox-confirm-sessions")).toBeNull();
    expect(screen.queryByText(/0 sessions running/)).toBeNull();
    expect(
      screen.queryByText(
        "Known running agents and Task terminals. Other sessions may also be interrupted.",
      ),
    ).toBeNull();
    cleanup();

    render(
      <SandboxStopDialog
        sandbox={SANDBOX}
        name={SANDBOX.displayName}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sandbox-confirm-sessions")).toBeDefined();
  });

  it.each([null, { userId: "priya", displayName: "Priya" }] as const)(
    "names Acme's storage credits in Suspend and Stop when wakePayer is %s",
    (wakePayer) => {
      mocks.configuration = {
        kind: "team",
        teamId: "team-a",
        teamName: "Acme",
        environmentId: "team-a",
      };
      const sandbox = sandboxSummaryFixture({
        displayName: NAME,
        state: "awake",
        environmentId: "team-a",
        wakePayer,
      });
      render(
        <SandboxSuspendDialog sandbox={sandbox} open onOpenChange={vi.fn()} />,
      );
      const suspend = screen.getByTestId("sandbox-confirm-suspend").textContent;
      expect(suspend).toContain("Storage uses Acme's credits.");
      expect(suspend).not.toContain("until another member wakes it");
      cleanup();

      render(
        <SandboxStopDialog
          sandbox={sandbox}
          name={sandbox.displayName}
          open
          onOpenChange={vi.fn()}
        />,
      );
      expect(screen.getByTestId("sandbox-confirm-stop").textContent).toContain(
        "The disk is kept at the lower storage rate on Acme's credits.",
      );
    },
  );

  it("leaves payer wording out of Suspend, Stop and Keep while ownership is unknown", () => {
    mocks.configuration = null;
    const unknownSandbox = sandboxSummaryFixture({
      displayName: NAME,
      state: "awake",
      environmentId: null,
    });
    render(
      <SandboxSuspendDialog
        sandbox={unknownSandbox}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const suspend = screen.getByTestId("sandbox-confirm-suspend").textContent;
    expect(suspend).not.toContain("Storage uses your credits.");
    expect(suspend).not.toContain("Storage uses");
    cleanup();

    render(
      <SandboxStopDialog
        name={unknownSandbox.displayName}
        sandbox={unknownSandbox}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const stop = screen.getByTestId("sandbox-confirm-stop").textContent;
    expect(stop).toContain("The disk is kept at the lower storage rate.");
    expect(stop).not.toContain("on your credits");
    cleanup();

    render(
      <SandboxKeepDialog
        sandbox={unknownSandbox}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const keep = screen.getByTestId("sandbox-confirm-keep").textContent;
    expect(keep).not.toContain("Paid by you while awake.");
    expect(keep).not.toContain(
      "'s defaults; change them on the row afterwards.",
    );
  });

  it.each([
    ["team-a", "Paid by Acme, for running time and storage."],
    ["gone", "Team account unavailable."],
  ])("keeps the private sandbox's listed payer %s", (payerTeamId, sentence) => {
    mocks.configuration = {
      kind: "team",
      teamId: "team-a",
      teamName: "Acme",
      environmentId: TEAM_ENVIRONMENT_ID,
    };
    render(
      <SandboxKeepDialog
        sandbox={{ ...SANDBOX, payerTeamId }}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sandbox-confirm-keep").textContent).toContain(
      sentence,
    );
  });

  it("keeps Personal's payer sentence even with Acme selected", () => {
    chooseAcme();
    render(<SandboxKeepDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />);

    expect(screen.getByTestId("sandbox-confirm-keep").textContent).toContain(
      "Paid by you while awake.",
    );
  });

  it.each([
    {
      payerTeamId: null,
      choice: "Acme",
      account: ACME_ACCOUNT,
      from: "your own account",
      to: "Acme",
    },
    {
      payerTeamId: ACME_ACCOUNT.teamId,
      choice: "Your own account",
      account: { type: "PERSONAL" },
      from: "Acme",
      to: "your own account",
    },
  ])(
    "saves only the changed payer from $from to $to",
    ({ payerTeamId, choice, account, from, to }) => {
      chooseAcme();
      render(
        <SandboxChangePayerDialog
          sandbox={{ ...SANDBOX, state: "stopped", payerTeamId }}
          open
          onOpenChange={vi.fn()}
        />,
      );
      const save = screen.getByRole("button", { name: "Save" });
      expect(save).toHaveProperty("disabled", true);
      fireEvent.click(screen.getByRole("radio", { name: choice }));
      expect(
        screen.getByText(
          `From now on ${to} pays for running time and storage. What was used so far stays on ${from}.`,
        ),
      ).toBeTruthy();
      expect(save).toHaveProperty("disabled", false);
      fireEvent.click(save);
      expect(
        mocks.patchMutate.mock.calls.map(([request]) => request),
      ).toStrictEqual([
        {
          accountContext: account,
          displayName: null,
          idleMinutes: null,
          destroyAfterRestingMinutes: null,
        },
      ]);
    },
  );

  describe("dates, counted from a pinned now", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // Mid-July: neither the hour nor the seven days after it cross a clock
      // change in any zone with daylight saving, so these local times hold
      // everywhere.
      vi.setSystemTime(new Date(2026, 6, 15, 10, 36));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function stopSentence(destroyAfterRestingMinutes: number | null): string {
      render(
        <SandboxStopDialog
          name={NAME}
          sandbox={sandboxSummaryFixture({
            displayName: NAME,
            destroyAfterRestingMinutes,
          })}
          open
          onOpenChange={vi.fn()}
        />,
      );
      return screen.getByTestId("sandbox-confirm-stop").textContent;
    }

    it("ends the Stop dialog with the destroy date and time", () => {
      expect(stopSentence(60)).toContain(
        "Destroyed on Jul 15 at 11:36 unless started.",
      );
    });

    it.each([null, 0])(
      "gives the Stop dialog no destroy date for a sandbox kept until destroyed (%s)",
      (kept) => {
        const text = stopSentence(kept);
        expect(text).not.toContain("destroy-after");
        expect(text).not.toContain("Destroyed on");
      },
    );

    it("gives the Stop dialog no destroy date for a withdrawn row, even one with a resting period that would otherwise show one", () => {
      render(
        <SandboxStopDialog
          name={NAME}
          sandbox={sandboxSummaryFixture({
            displayName: NAME,
            destroyAfterRestingMinutes: 60,
            withdrawalEndsAt: Date.UTC(2026, 11, 1),
          })}
          open
          onOpenChange={vi.fn()}
        />,
      );
      const text = screen.getByTestId("sandbox-confirm-stop").textContent;
      expect(text).not.toContain("Destroyed on");
    });

    it("gives the Keep preview its date with a time", () => {
      render(
        <SandboxKeepDialog sandbox={SANDBOX} open onOpenChange={vi.fn()} />,
      );
      expect(screen.getByTestId("sandbox-confirm-keep").textContent).toContain(
        "If it stays suspended or stopped for 7 days starting now, it will be removed on Jul 22 at 10:36.",
      );
    });

    it("names the team paying for an awake sandbox regardless of its wake payer", () => {
      mocks.configuration = {
        kind: "team",
        teamId: "team-a",
        teamName: "Acme",
        environmentId: "team-a",
      };
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer", username: "viewer" },
      });
      const sandbox = sandboxSummaryFixture({
        displayName: NAME,
        state: "awake",
        environmentId: "team-a",
        wakePayer: { userId: "priya", displayName: "Priya" },
      });
      render(
        <SandboxKeepDialog sandbox={sandbox} open onOpenChange={vi.fn()} />,
      );

      const dialog = screen.getByTestId("sandbox-confirm-keep");
      expect(
        within(dialog).getAllByText("Paid by Acme while awake."),
      ).toHaveLength(1);
      expect(dialog.textContent).not.toContain("who pays are unchanged");
      expect(dialog.textContent).not.toContain("Paid by Priya while awake.");
      expect(dialog.textContent).not.toContain("Paid by you while awake.");
    });

    it("names the team rather than the viewer when the viewer woke it", () => {
      mocks.configuration = {
        kind: "team",
        teamId: "team-a",
        teamName: "Acme",
        environmentId: "team-a",
      };
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "viewer", username: "viewer" },
      });
      const sandbox = sandboxSummaryFixture({
        displayName: NAME,
        state: "awake",
        environmentId: "team-a",
        wakePayer: { userId: "viewer", displayName: "Viewer" },
      });
      render(
        <SandboxKeepDialog sandbox={sandbox} open onOpenChange={vi.fn()} />,
      );

      expect(
        within(screen.getByTestId("sandbox-confirm-keep")).getAllByText(
          "Paid by Acme while awake.",
        ),
      ).toHaveLength(1);
    });

    it("counts a changed resting period from the pinned now and names the suspended or stopped state", () => {
      render(
        <SandboxIdleSettingsDialog
          sandbox={sandboxSummaryFixture({
            displayName: NAME,
            state: "awake",
            destroyAfterRestingMinutes: 10_080,
          })}
          open
          onOpenChange={vi.fn()}
        />,
      );
      expect(
        screen.getByRole("textbox", { name: "Suspend when idle for" }),
      ).toBeDefined();
      fireEvent.change(
        screen.getByRole("textbox", { name: "Destroy when asleep for" }),
        { target: { value: "2" } },
      );

      expect(
        screen.getByTestId("sandbox-idle-settings-preview").textContent,
      ).toBe(
        "Destroyed on Jul 17 at 10:36 if it's suspended or stopped from now on.",
      );
    });

    it("drops payer wording from a withdrawn row whose owner is unknown", () => {
      mocks.configuration = null;
      render(
        <SandboxKeepDialog
          sandbox={sandboxSummaryFixture({
            displayName: NAME,
            withdrawalEndsAt: Date.UTC(2026, 11, 1),
            environmentId: null,
          })}
          open
          onOpenChange={vi.fn()}
        />,
      );
      const text = screen.getByTestId("sandbox-confirm-keep").textContent;
      expect(
        screen
          .getByTestId("sandbox-confirm-keep")
          .hasAttribute("aria-describedby"),
      ).toBe(false);
      expect(text).not.toContain("Paid by you while awake.");
      expect(text).not.toContain(
        "'s defaults; change them on the row afterwards.",
      );
      expect(text).not.toContain("idle days");
      expect(text).not.toContain("Destroyed after");
    });
  });

  it("keeps the custom editor open while changing 120 hours through 12 to 121", () => {
    mocks.programMaximum = 10080;
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          keepProgramsMinutes: 7200,
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const input = screen.getByLabelText("Custom duration");
    fireEvent.change(input, { target: { value: "12" } });
    expect(screen.getByLabelText("Custom duration")).toBe(input);
    fireEvent.change(input, { target: { value: "121" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.patchMutate.mock.calls[0][0]).toMatchObject({
      keepProgramsMinutes: 7260,
    });
  });

  it("changes the program deadline without resetting idle or deletion", () => {
    mocks.programMaximum = 10080;
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          idleMinutes: null,
          keepProgramsMinutes: 1440,
          destroyAfterRestingMinutes: 10080,
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const picker = screen.getByTestId("sandbox-idle-settings-programs-value");
    expect(picker.textContent).toContain("24 hours");
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "72 hours" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.patchMutate.mock.calls[0][0]).toEqual({
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
      keepProgramsMinutes: 4320,
    });
  });

  it("preserves refreshed idle and deletion periods while editing only programs", () => {
    mocks.programMaximum = 10080;
    const dialog = (
      idleMinutes: number,
      destroyAfterRestingMinutes: number,
    ) => (
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          idleMinutes,
          keepProgramsMinutes: 720,
          destroyAfterRestingMinutes,
        })}
        open
        onOpenChange={vi.fn()}
      />
    );
    const view = render(dialog(30, 720));
    fireEvent.click(screen.getByTestId("sandbox-idle-settings-programs-value"));
    fireEvent.click(screen.getByRole("option", { name: "72 hours" }));
    view.rerender(dialog(45, 10080));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.patchMutate.mock.calls[0][0]).toEqual({
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
      keepProgramsMinutes: 4320,
    });
  });

  it("preserves a refreshed program period while editing only idle time", () => {
    mocks.programMaximum = 10080;
    const dialog = (minutes: number) => (
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          idleMinutes: 30,
          keepProgramsMinutes: minutes,
        })}
        open
        onOpenChange={vi.fn()}
      />
    );
    const view = render(dialog(720));
    fireEvent.change(screen.getByTestId("sandbox-idle-settings-idle-value"), {
      target: { value: "45" },
    });
    view.rerender(dialog(1440));
    expect(
      screen.getByTestId("sandbox-idle-settings-programs-value").textContent,
    ).toContain("24 hours");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.patchMutate.mock.calls[0][0]).toEqual({
      displayName: null,
      idleMinutes: 45,
      destroyAfterRestingMinutes: null,
    });
  });

  it("hides the control if a server no longer advertises the setting", () => {
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          keepProgramsMinutes: 1440,
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(
      screen.queryByTestId("sandbox-idle-settings-programs-value"),
    ).toBeNull();
  });

  it("previews an idle period of Never as three whole sentences and saves it as 0", () => {
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    pickRestingNever();
    expect(
      screen.getByTestId("sandbox-idle-settings-preview").textContent,
    ).toBe(
      "Kept until you destroy it. Never applies to idle cleanup. Out-of-credit sandboxes are deleted after 30 days.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.patchMutate.mock.calls.map(([request]) => request)).toEqual([
      { displayName: null, idleMinutes: 30, destroyAfterRestingMinutes: 0 },
    ]);
  });

  it("refuses an emptied resting number with a time unit at its field, sending nothing", () => {
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          destroyAfterRestingMinutes: 10_080,
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    const resting = screen.getByRole("textbox", {
      name: "Destroy when asleep for",
    });
    fireEvent.change(resting, { target: { value: "" } });

    expect(screen.getByRole("alert").textContent).toBe("Enter a whole number.");
    expect(
      screen.getByRole("textbox", {
        name: "Destroy when asleep for",
        description: "Enter a whole number.",
      }),
    ).toBe(resting);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.submit(resting);
    expect(mocks.patchMutate).not.toHaveBeenCalled();
  });

  it("gives a withdrawn row's idle settings form no resting preview at all, even once the resting value is changed", () => {
    render(
      <SandboxIdleSettingsDialog
        sandbox={sandboxSummaryFixture({
          displayName: NAME,
          destroyAfterRestingMinutes: 10_080,
          withdrawalEndsAt: Date.UTC(2026, 11, 1),
        })}
        open
        onOpenChange={vi.fn()}
      />,
    );
    pickRestingNever();
    expect(screen.queryByTestId("sandbox-idle-settings-preview")).toBeNull();
  });

  describe("a team pod", () => {
    const POD = sandboxSummaryFixture({
      displayName: "Auto",
      kind: "automation",
      state: "awake",
      environmentId: TEAM_ENVIRONMENT_ID,
    });
    const POD_NAME = "Auto (Pod 2)";
    const TAIL =
      "The disk and its files are lost. Published chat history stays readable.";
    const SHELLS = "Destroying this pod ends any running shells.";

    function renderPodDestroy(
      pod: SandboxSummary,
      name: string,
      hostState: HostSandboxState | null | undefined,
    ): void {
      render(
        <SandboxDestroyDialog
          sandbox={pod}
          name={name}
          hostState={hostState}
          open
          onOpenChange={vi.fn()}
          onDestroyed={null}
        />,
      );
    }

    it("words its Stop dialog by the label it is shown by", () => {
      mocks.report = liveSessionReport(
        { agents: [agentSessionFixture({})], terminals: [] },
        true,
      );
      render(
        <SandboxStopDialog
          sandbox={POD}
          name={POD_NAME}
          open
          onOpenChange={vi.fn()}
        />,
      );
      expect(screen.getByText("Stop Auto (Pod 2)?")).toBeDefined();
      expect(
        screen.getByText(
          "Running shells stop. Files are kept. The next shell starts it again.",
        ),
      ).toBeDefined();
      expect(
        screen.getByText("Other shells may also be running."),
      ).toBeDefined();
      expect(
        screen.getByTestId("sandbox-confirm-stop-action").textContent,
      ).toBe("Stop");
      expect(
        screen.getByTestId("sandbox-confirm-stop").textContent,
      ).not.toContain("Finish or stop running agent turns");
    });

    it("warns of the live sessions, then of its shells, when it is awake", () => {
      mocks.report = liveSessionReport(
        { agents: [agentSessionFixture({})], terminals: [] },
        true,
      );
      renderPodDestroy(POD, POD_NAME, "awake");
      expect(
        screen.getByText(`Destroying ends 1 agent. ${SHELLS} ${TAIL}`),
      ).toBeDefined();
    });

    it("drops the sessions sentence from its warning when no live session is listed", () => {
      mocks.report = liveSessionReport({ agents: [], terminals: [] }, true);
      renderPodDestroy(POD, POD_NAME, "awake");
      expect(screen.getByText(`${SHELLS} ${TAIL}`)).toBeDefined();
      expect(screen.getByTestId("sandbox-confirm-sessions")).toBeDefined();
    });

    it("warns of its shells when the registry reports it awake while its row says released, never that nothing runs", () => {
      renderPodDestroy(
        sandboxSummaryFixture({ ...POD, state: "released" }),
        POD_NAME,
        "awake",
      );
      const dialog = screen.getByTestId("confirm-destructive-dialog");
      expect(dialog.textContent).toContain(`${SHELLS} ${TAIL}`);
      expect(dialog.textContent).not.toContain("Nothing is running on it.");
      expect(screen.getByTestId("sandbox-confirm-sessions")).toBeDefined();
    });

    it.each(["released"] as const)(
      "says nothing runs on a released pod the registry also has at rest (registry %s), with no sessions block (V8)",
      (hostState) => {
        renderPodDestroy(
          sandboxSummaryFixture({ ...POD, state: "released" }),
          POD_NAME,
          hostState,
        );
        const dialog = screen.getByTestId("confirm-destructive-dialog");
        expect(
          screen.getByText(`Nothing is running on it. ${TAIL}`),
        ).toBeDefined();
        expect(dialog.textContent).not.toContain("Destroying ends every");
        expect(screen.queryByTestId("sandbox-confirm-sessions")).toBeNull();
      },
    );

    it.each(["starting", "resuming", null, undefined] as const)(
      "makes no claim that nothing runs on a released pod while the registry is %s",
      (hostState) => {
        renderPodDestroy(
          sandboxSummaryFixture({ ...POD, state: "released" }),
          POD_NAME,
          hostState,
        );
        const dialog = screen.getByTestId("confirm-destructive-dialog");
        expect(dialog.textContent).toContain(`${SHELLS} ${TAIL}`);
        expect(dialog.textContent).not.toContain("Nothing is running on it.");
      },
    );

    it("confirms a typed name with its whitespace collapsed as the title renders it", () => {
      renderPodDestroy(POD, "Night   shift", "awake");
      expect(screen.getByText("Destroy Night shift?")).toBeDefined();
      const confirm = screen.getByTestId("confirm-action");
      const input = screen.getByTestId("sandbox-confirm-destroy-typed");
      fireEvent.change(input, { target: { value: "Night shi" } });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      fireEvent.change(input, { target: { value: " Night  \t shift " } });
      expect(confirm.hasAttribute("disabled")).toBe(false);
      fireEvent.click(confirm);
      expect(mocks.destroyMutate).toHaveBeenCalledTimes(1);
    });

    it.each(["", "   "])("never confirms a blank name (%j)", (blank) => {
      renderPodDestroy({ ...POD, displayName: blank }, blank, "awake");
      const confirm = screen.getByTestId("confirm-action");
      const input = screen.getByTestId("sandbox-confirm-destroy-typed");
      expect(confirm.hasAttribute("disabled")).toBe(true);
      fireEvent.change(input, { target: { value: "  " } });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      fireEvent.click(confirm);
      expect(mocks.destroyMutate).not.toHaveBeenCalled();
    });
  });
});
