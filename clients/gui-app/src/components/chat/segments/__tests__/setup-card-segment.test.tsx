import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  PaneDispatchContext,
  type PaneDispatch,
} from "@/components/epic-canvas/opening/selected-pane";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  mountWriteGateFleet,
  type FleetComputerState,
} from "@/lib/host/test-support/write-gate-fleet";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  SetupCardSegment,
  type SetupCardViewModel,
  type SetupCardWorkspace,
  type SetupWorkspaceState,
} from "@/components/chat/segments/setup-card-segment";

// Shapes the typed `createMutate` mock needs so per-call `onSuccess` handling
// (the perEntry-failure toast) can be exercised without `any` leakage.
type CreatePerEntryResult = {
  workspacePath: string;
  ok: boolean;
  worktreePath: string | null;
  branch: string | null;
  errorMessage: string | null;
};
type CreateMutateOptions = {
  onSuccess: (response: {
    binding: { entries: [] };
    perEntry: CreatePerEntryResult[];
  }) => void;
};

const focusTerminal = vi.hoisted(() => vi.fn());
const retryMutate = vi.hoisted(() => vi.fn());
const createMutate = vi.hoisted(() =>
  vi.fn<
    (variables: unknown, options: CreateMutateOptions | undefined) => void
  >(),
);
const errorToast = vi.hoisted(() => vi.fn());
// `value === undefined` models the "liveness not yet known" window (the query
// has not settled); an array models a settled `terminal.list` response.
const terminalSessions = vi.hoisted<{
  value:
    | ReadonlyArray<{ sessionId: string; status: string; sessionKind: string }>
    | undefined;
}>(() => ({ value: undefined }));
// The tab-scoped client. It stands in for "the tab host resolved", and it
// carries `getActiveHostId` because the card CALLS it: Retry on a provision
// failure resumes the queue that failure paused, and it resolves the chat's
// live session through (epicId, ownerId, hostId). An opaque `{}` sentinel used
// to be enough and is exactly the shape that hides a newly-read member until
// run time - so the stub names what the card reads. Set to `null` to model the
// unresolved-directory window.
const tabClient = vi.hoisted<{
  value: { readonly getActiveHostId: () => string | null } | null;
}>(() => ({ value: { getActiveHostId: () => "host-1" } }));
// Captures the client argument `SetupCardSegment` threads into the retry hook,
// so a test can assert Retry routes through the SAME tab client as the others.
const retryClientArg = vi.hoisted<{ value: object | null | "unset" }>(() => ({
  value: "unset",
}));

// The chat session the provision-failure Retry resumes. That arm chains
// `queue.resume` after a successful `worktree.create`, reaching the queue
// through the registry. Like `tabClient` above, the stub NAMES the members the
// card reads (`queue.status`, `resumeQueue`) instead of being a partial cast -
// the shape that hides a newly-read member until run time. `value: null` models
// a chat with no live session (the tile was closed).
const resumeQueue = vi.hoisted(() => vi.fn());
const sessionAuthorization = vi.hoisted(() => ({
  canAct: true,
  connectionStatus: "open",
}));
const peekedSession = vi.hoisted<{
  value: {
    readonly store: {
      readonly getState: () => {
        readonly queue: { readonly status: string };
        readonly resumeQueue: () => void;
        readonly access: { readonly canAct: boolean };
        readonly connectionStatus: string;
      };
    };
  } | null;
}>(() => ({ value: null }));
const peekArgs = vi.hoisted<{ value: readonly unknown[] | null }>(() => ({
  value: null,
}));

vi.mock("@/lib/registries/chat-session-registry", () => ({
  getChatSessionRegistry: () => ({
    peek: (...args: readonly unknown[]) => {
      peekArgs.value = args;
      return peekedSession.value;
    },
  }),
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => tabClient.value,
}));

vi.mock("@/hooks/terminal/use-terminal-list-for-query", () => ({
  useTerminalListFor: () => ({
    data:
      terminalSessions.value === undefined
        ? undefined
        : { sessions: terminalSessions.value },
  }),
}));

vi.mock("@/components/epic-canvas/renderers/chat-tile-focus-terminal", () => ({
  useFocusEpicTerminalSession: () => focusTerminal,
}));

vi.mock("@/hooks/worktree/use-worktree-retry-setup-mutation", () => ({
  useWorktreeRetrySetupFor: (client: object | null) => {
    retryClientArg.value = client;
    return { mutate: retryMutate, isPending: false };
  },
}));

vi.mock("@/hooks/worktree/use-worktree-create-mutation", () => ({
  useWorktreeCreateForClient: () => ({
    mutate: createMutate,
    isPending: false,
  }),
}));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: errorToast,
}));

// Contract guard: the state union is exactly these five. If it drifts,
// `Exclude<...>` stops resolving to `never` and `bun run compile` fails.
type UnexpectedStates = Exclude<
  SetupWorkspaceState,
  "creating" | "setting-up" | "ready" | "failed" | "cancelled"
>;
const _noUnexpectedState: UnexpectedStates extends never ? true : false = true;
void _noUnexpectedState;

const VIEW_TAB_ID = "tab-1";
const EPIC_ID = "epic-1";
const OWNER_ID = "owner-1";

function workspace(
  overrides: Partial<SetupCardWorkspace> & { state: SetupWorkspaceState },
): SetupCardWorkspace {
  return {
    workspacePath: "/repo",
    label: "repo",
    setupExitCode: null,
    terminalSessionId: "term-1",
    worktreePath: "/worktrees/repo/feature",
    branch: "feature",
    errorMessage: null,
    retryFolderIntent: null,
    ...overrides,
  };
}

// The live (still-open) lifecycle by default. Stranded-historical cases spread
// `{ ...viewModel(...), isActive: false }` to model a window closed by a
// boundary while a workspace was still setting up.
function viewModel(
  state: SetupWorkspaceState,
  workspaces: ReadonlyArray<SetupCardWorkspace>,
): SetupCardViewModel {
  return {
    aggregate: {
      epicId: EPIC_ID,
      ownerId: OWNER_ID,
      ownerKind: "chat",
      state,
    },
    workspaces,
    createdAt: 5_000,
    isActive: true,
  };
}

function renderCard(model: SetupCardViewModel) {
  return renderCardWithDispatch(model, null);
}

function renderCardWithDispatch(
  model: SetupCardViewModel,
  dispatch: PaneDispatch | null,
) {
  return render(
    <TabHostProvider hostId="host-1">
      <PaneDispatchContext value={dispatch}>
        <TooltipProvider>
          <SetupCardSegment model={model} viewTabId={VIEW_TAB_ID} />
        </TooltipProvider>
      </PaneDispatchContext>
    </TabHostProvider>,
  );
}

// The card is a compact line; the dropdown (steps for single-repo, per-workspace
// rows for multi) is always reachable behind the toggle. `failed` auto-expands.
function expand() {
  fireEvent.click(screen.getByTestId("setup-card-toggle"));
}

beforeEach(() => {
  focusTerminal.mockReset();
  retryMutate.mockReset();
  createMutate.mockReset();
  errorToast.mockReset();
  terminalSessions.value = undefined;
  tabClient.value = { getActiveHostId: () => "host-1" };
  retryClientArg.value = "unset";
  resumeQueue.mockReset();
  sessionAuthorization.canAct = true;
  sessionAuthorization.connectionStatus = "open";
  peekArgs.value = null;
  // Paused by default: that is the state a provision failure leaves the queue
  // in, and it is the case the resume exists for.
  peekedSession.value = {
    store: {
      getState: () => ({
        queue: { status: "paused" },
        resumeQueue,
        access: { canAct: sessionAuthorization.canAct },
        connectionStatus: sessionAuthorization.connectionStatus,
      }),
    },
  };
});

afterEach(() => {
  cleanup();
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
    reportIssueDraftId: 0,
  });
});

describe("<SetupCardSegment /> worktree location", () => {
  it("shows the branch and worktree path in the single-repo expanded view", () => {
    renderCard(
      viewModel("ready", [
        workspace({
          state: "ready",
          branch: "my-feature",
          worktreePath: "/home/me/.traycer/worktrees/app/my-feature",
        }),
      ]),
    );
    expand();
    expect(screen.getByTestId("setup-card-branch").textContent).toBe(
      "my-feature",
    );
    const path = screen.getByTestId("setup-card-worktree-path");
    expect(path.textContent).toBe("/home/me/.traycer/worktrees/app/my-feature");
    // The path truncates from the START (leaf stays visible); the full path is
    // on hover via FilePathTooltip (a portal), so there is no `title` attr.
    expect(path.getAttribute("title")).toBeNull();
  });

  it("shows a branch + path per workspace in the multi-repo expanded view", () => {
    renderCard(
      viewModel("setting-up", [
        workspace({
          state: "ready",
          workspacePath: "/api",
          label: "api",
          branch: "api-feature",
          worktreePath: "/wt/api/api-feature",
        }),
        workspace({
          state: "setting-up",
          workspacePath: "/web",
          label: "web",
          branch: "web-feature",
          worktreePath: "/wt/web/web-feature",
        }),
      ]),
    );
    expand();
    expect(
      screen
        .getAllByTestId("setup-card-branch")
        .map((node) => node.textContent),
    ).toEqual(["api-feature", "web-feature"]);
    expect(
      screen
        .getAllByTestId("setup-card-worktree-path")
        .map((node) => node.textContent),
    ).toEqual(["/wt/api/api-feature", "/wt/web/web-feature"]);
  });

  it("renders no location line when branch and path are both absent", () => {
    renderCard(
      viewModel("ready", [
        workspace({ state: "ready", branch: null, worktreePath: null }),
      ]),
    );
    expand();
    expect(screen.queryByTestId("setup-card-branch")).toBeNull();
    expect(screen.queryByTestId("setup-card-worktree-path")).toBeNull();
  });
});

describe("<SetupCardSegment /> creating", () => {
  it("shows 'Creating worktree' and no terminal action while the worktree is being created", () => {
    // During `git worktree add` there is no setup terminal yet.
    renderCard(
      viewModel("creating", [
        workspace({ state: "creating", terminalSessionId: null }),
      ]),
    );
    // Collapsed header reflects the create phase, not "Setting up".
    expect(screen.getByText("Creating worktree")).toBeTruthy();
    expand();
    // The setup step is present but pending (no Open-terminal until setup runs).
    expect(screen.getByText("Setting up worktree")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open terminal/i })).toBeNull();
  });

  it("shows the create-phase header for a multi-repo creating window", () => {
    renderCard(
      viewModel("creating", [
        workspace({
          state: "creating",
          workspacePath: "/a",
          terminalSessionId: null,
        }),
        workspace({
          state: "creating",
          workspacePath: "/b",
          terminalSessionId: null,
        }),
      ]),
    );
    expect(screen.getByText("Creating 2 worktrees")).toBeTruthy();
  });
});

describe("<SetupCardSegment /> compact line + expand", () => {
  it("is collapsed by default and toggles the dropdown open and shut", () => {
    renderCard(viewModel("ready", [workspace({ state: "ready" })]));

    expect(screen.queryByTestId("setup-card-steps")).toBeNull();
    expand();
    expect(screen.getByTestId("setup-card-steps")).toBeTruthy();
    expand();
    expect(screen.queryByTestId("setup-card-steps")).toBeNull();
  });

  it("auto-expands a failed card so Retry is immediately reachable", () => {
    renderCard(
      viewModel("failed", [workspace({ state: "failed", setupExitCode: 1 })]),
    );

    expect(screen.getByRole("button", { name: "Retry setup" })).toBeTruthy();
  });
});

describe("<SetupCardSegment /> single-repo dropdown (two steps)", () => {
  it("shows the two setup steps with the live phase active", () => {
    renderCard(viewModel("setting-up", [workspace({ state: "setting-up" })]));

    // Collapsed line shows the phase; the steps live in the dropdown.
    expect(screen.getByText("Setting up worktree")).toBeTruthy();
    expect(screen.queryByTestId("setup-card-steps")).toBeNull();
    expand();
    const steps = screen.getByTestId("setup-card-steps");
    expect(within(steps).getByText("Creating worktree")).toBeTruthy();
    expect(within(steps).getByText("Setting up worktree")).toBeTruthy();
    expect(
      within(steps).getByRole("button", { name: "Open terminal" }),
    ).toBeTruthy();
    // Cancel is not offered anywhere.
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("shows a live elapsed counter in the header while setting up", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      renderCard(viewModel("setting-up", [workspace({ state: "setting-up" })]));
      // createdAt 5s, now 10s -> 5s elapsed, shown on the (collapsed) line.
      expect(screen.getByText("5s")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a compact ready line and reveals Open terminal on expand", () => {
    renderCard(
      viewModel("ready", [workspace({ state: "ready", label: "my-feature" })]),
    );

    expect(screen.getByText("Worktree ready")).toBeTruthy();
    expect(screen.getByText(/my-feature/)).toBeTruthy();
    expand();
    expect(screen.getByRole("button", { name: "Open terminal" })).toBeTruthy();
  });

  it("auto-expands on failure, showing the exit code, Retry and Open terminal", () => {
    renderCard(
      viewModel("failed", [workspace({ state: "failed", setupExitCode: 1 })]),
    );

    expect(screen.getByText("Setup failed")).toBeTruthy();
    const steps = screen.getByTestId("setup-card-steps");
    expect(within(steps).getByText(/exit 1/)).toBeTruthy();
    expect(
      within(steps).getByRole("button", { name: "Open terminal" }),
    ).toBeTruthy();

    fireEvent.click(within(steps).getByRole("button", { name: "Retry setup" }));
    expect(retryMutate).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      ownerId: OWNER_ID,
      ownerKind: "chat",
      workspacePath: "/repo",
    });
  });

  it("re-provisions a provision failure via worktree.create, not retrySetup", () => {
    const folderIntent = {
      kind: "worktree" as const,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new" as const,
        name: "traycer/fresh-fox",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    };
    renderCard(
      viewModel("failed", [
        workspace({
          state: "failed",
          worktreePath: null,
          errorMessage: "fatal: could not create work tree dir",
          retryFolderIntent: folderIntent,
        }),
      ]),
    );

    expect(
      screen.getByRole("button", {
        name: "Worktree creation failed. fatal: could not create work tree dir",
      }),
    ).toBeTruthy();
    const createStep = screen.getByText("Creating worktree").closest("li");
    expect(createStep?.querySelector(".text-destructive")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry creation" }));
    expect(createMutate).toHaveBeenCalledTimes(1);
    expect(createMutate.mock.calls[0][0]).toEqual({
      epicId: EPIC_ID,
      ownerId: OWNER_ID,
      ownerKind: "chat",
      entries: [
        {
          ...folderIntent,
          branch: {
            ...folderIntent.branch,
            collision: "fail",
          },
        },
      ],
    });
    expect(retryMutate).not.toHaveBeenCalled();
  });

  it("toasts the per-entry error when the re-provision resolves with a failed entry", () => {
    // A failed entry does NOT reject the RPC - it rides `perEntry` on a
    // successful response - so the hook-level onError toast never fires and
    // the per-call onSuccess must surface it instead.
    const folderIntent = {
      kind: "worktree" as const,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new" as const,
        name: "traycer/fresh-fox",
        source: "main",
        carryUncommittedChanges: false,
      },
      scripts: null,
    };
    renderCard(
      viewModel("failed", [
        workspace({
          state: "failed",
          worktreePath: null,
          errorMessage: "git worktree add failed",
          retryFolderIntent: folderIntent,
        }),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry creation" }));

    const options = createMutate.mock.calls[0][1];
    expect(options).toBeDefined();

    // An all-ok response never toasts.
    options?.onSuccess({
      binding: { entries: [] },
      perEntry: [
        {
          workspacePath: "/repo",
          ok: true,
          worktreePath: "/worktrees/fresh-fox",
          branch: "traycer/fresh-fox",
          errorMessage: null,
        },
      ],
    });
    expect(errorToast).not.toHaveBeenCalled();

    options?.onSuccess({
      binding: { entries: [] },
      perEntry: [
        {
          workspacePath: "/repo",
          ok: false,
          worktreePath: null,
          branch: "traycer/fresh-fox",
          errorMessage:
            "traycer/fresh-fox is already checked out in /elsewhere",
        },
      ],
    });
    expect(errorToast).toHaveBeenCalledWith(
      "traycer/fresh-fox is already checked out in /elsewhere",
      undefined,
      expect.objectContaining({ title: "Worktree re-provision failed" }),
    );
  });

  /**
   * The provision failure PAUSED the queue, so re-provisioning without
   * resuming leaves the seeded prompt parked behind a failure that no longer
   * exists - one gesture that only half works. The resume is scoped to this arm
   * on purpose: a `retrySetup` pause is the user's own, and a queue that is not
   * paused is never touched.
   */
  function renderProvisionFailure(): void {
    renderCard(provisionFailureModel());
  }

  function renderProvisionFailureWithDispatch(dispatch: PaneDispatch): void {
    renderCardWithDispatch(provisionFailureModel(), dispatch);
  }

  function provisionFailureModel(): SetupCardViewModel {
    return viewModel("failed", [
      workspace({
        state: "failed",
        worktreePath: null,
        errorMessage: "git worktree add failed",
        retryFolderIntent: {
          kind: "worktree" as const,
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new" as const,
            name: "traycer/fresh-fox",
            source: "main",
            carryUncommittedChanges: false,
          },
          scripts: null,
        },
      }),
    ]);
  }

  function clickRetryCreation(): void {
    fireEvent.click(screen.getByRole("button", { name: "Retry creation" }));
  }

  // Annotated rather than inferred: a bare `[]` in a hoisted const widens to
  // `never[]`, which is not assignable to the empty TUPLE `CreateMutateOptions`
  // declares ("may have more elements"). The inline literals in the cases above
  // are contextually typed by the parameter and so never hit this.
  const ALL_OK_RESPONSE: {
    binding: { entries: [] };
    perEntry: CreatePerEntryResult[];
  } = {
    binding: { entries: [] },
    perEntry: [
      {
        workspacePath: "/repo",
        ok: true,
        worktreePath: "/worktrees/fresh-fox",
        branch: "traycer/fresh-fox",
        errorMessage: null,
      },
    ],
  };

  it("resumes the paused queue once after a successful re-provision, for the chat session it names", () => {
    renderProvisionFailure();
    clickRetryCreation();
    // Not before the RPC resolves - a resume on click would restart the turn
    // against a worktree that still does not exist.
    expect(resumeQueue).not.toHaveBeenCalled();

    createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE);
    expect(resumeQueue).toHaveBeenCalledTimes(1);
    // Resolved through (epicId, ownerId, tab hostId), not a default host.
    expect(peekArgs.value).toEqual([EPIC_ID, OWNER_ID, "host-1"]);
  });

  it("does not resume if the chat handle is no longer registered when Retry completes", () => {
    renderProvisionFailure();
    clickRetryCreation();
    peekedSession.value = null;

    createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE);

    expect(peekArgs.value).toEqual([EPIC_ID, OWNER_ID, "host-1"]);
    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("does not resume if the chat loses write authorization before Retry completes", () => {
    renderProvisionFailure();
    clickRetryCreation();
    sessionAuthorization.canAct = false;

    createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE);

    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("resumes a successful bound chat without a registry lookup", () => {
    const handle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-1",
      epicId: EPIC_ID,
      chatId: OWNER_ID,
      userId: "user-1",
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        close: () => undefined,
      }),
    });
    handle.store.setState((state) => ({
      connectionStatus: "open",
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { ...state.queue, status: "paused" },
    }));
    const resume = vi.spyOn(handle.store.getState(), "resumeQueue");
    const scope = {
      epicId: EPIC_ID,
      hostId: "host-1",
      address: { chatId: OWNER_ID, tileInstanceId: "setup-card-tile" },
      boundHandle: handle,
    };
    render(
      <ChatTileSessionContext value={scope}>
        <TabHostProvider hostId="host-1">
          <PaneDispatchContext value={null}>
            <TooltipProvider>
              <SetupCardSegment
                model={provisionFailureModel()}
                viewTabId={VIEW_TAB_ID}
              />
            </TooltipProvider>
          </PaneDispatchContext>
        </TabHostProvider>
      </ChatTileSessionContext>,
    );

    clickRetryCreation();
    act(() => createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE));

    expect(peekArgs.value).toBeNull();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("does not resume when the pane revokes the retry gesture before completion", () => {
    const gesture = Symbol("retry gesture");
    let allowed = true;
    renderProvisionFailureWithDispatch({
      begin: () => gesture,
      allows: (candidate) => allowed && candidate === gesture,
    });
    clickRetryCreation();
    allowed = false;

    createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE);

    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("does not resume when the re-provision came back with a failed entry", () => {
    renderProvisionFailure();
    clickRetryCreation();

    createMutate.mock.calls[0][1]?.onSuccess({
      binding: { entries: [] },
      perEntry: [
        {
          workspacePath: "/repo",
          ok: false,
          worktreePath: null,
          branch: "traycer/fresh-fox",
          errorMessage:
            "traycer/fresh-fox is already checked out in /elsewhere",
        },
      ],
    });
    expect(errorToast).toHaveBeenCalled();
    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("leaves a queue that is not paused alone", () => {
    peekedSession.value = {
      store: {
        getState: () => ({
          queue: { status: "idle" },
          resumeQueue,
          access: { canAct: true },
          connectionStatus: "open",
        }),
      },
    };
    renderProvisionFailure();
    clickRetryCreation();

    createMutate.mock.calls[0][1]?.onSuccess(ALL_OK_RESPONSE);
    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("never resumes on the script-failure retrySetup arm", () => {
    renderCard(viewModel("cancelled", [workspace({ state: "cancelled" })]));
    expand();
    fireEvent.click(screen.getByRole("button", { name: "Retry setup" }));

    expect(retryMutate).toHaveBeenCalledTimes(1);
    expect(createMutate).not.toHaveBeenCalled();
    expect(resumeQueue).not.toHaveBeenCalled();
  });

  it("renders the provision failure reason on the failed card", () => {
    renderCard(
      viewModel("failed", [
        workspace({
          state: "failed",
          worktreePath: null,
          errorMessage: "fatal: a branch named 'traycer/x' already exists",
        }),
      ]),
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "fatal: a branch named 'traycer/x' already exists",
    );
  });

  it("offers Retry on a cancelled setup after expand", () => {
    renderCard(viewModel("cancelled", [workspace({ state: "cancelled" })]));

    expect(screen.getByText("Setup cancelled")).toBeTruthy();
    expand();
    fireEvent.click(screen.getByRole("button", { name: "Retry setup" }));
    expect(retryMutate).toHaveBeenCalledWith(
      expect.objectContaining({ workspacePath: "/repo" }),
    );
  });

  it("gates the failed-setup report action on capability and reports only fixed generic context", () => {
    renderCard(
      viewModel("failed", [workspace({ state: "failed", setupExitCode: 1 })]),
    );

    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Worktree setup failed",
        message: null,
        code: null,
        source: "Setup",
      },
    });
  });

  it("omits the report action for a cancelled (non-failed) setup", () => {
    renderCard(viewModel("cancelled", [workspace({ state: "cancelled" })]));
    expand();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });
});

describe("<SetupCardSegment /> Open terminal liveness", () => {
  it("enables Open terminal when the session is live and focuses it on click", () => {
    terminalSessions.value = [
      { sessionId: "term-1", status: "running", sessionKind: "terminal" },
    ];
    renderCard(viewModel("ready", [workspace({ state: "ready" })]));
    expand();

    const button = screen.getByRole("button", { name: "Open terminal" });
    expect(button).not.toHaveProperty("disabled", true);
    fireEvent.click(button);
    expect(focusTerminal).toHaveBeenCalledWith(
      "term-1",
      "/worktrees/repo/feature",
      {
        name: "Terminal",
        origin: "setup",
        originProviderId: undefined,
      },
    );
  });

  it("disables Open terminal once liveness reports it gone, with the reason in a tooltip not the label", () => {
    terminalSessions.value = [];
    renderCard(viewModel("ready", [workspace({ state: "ready" })]));
    expand();

    // The label stays "Open terminal" (no appended "(session ended)"); the
    // reason is delivered via a tooltip on the disabled button.
    const button = screen.getByTestId("setup-card-open-terminal-ended");
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.textContent).toContain("Open terminal");
    expect(button.textContent).not.toContain("session ended");
    fireEvent.click(button);
    expect(focusTerminal).not.toHaveBeenCalled();
  });

  it("omits Open terminal when no terminal was ever linked", () => {
    terminalSessions.value = [];
    renderCard(
      viewModel("failed", [
        workspace({ state: "failed", terminalSessionId: null }),
      ]),
    );
    // failed auto-expands.

    expect(screen.queryByRole("button", { name: /Open terminal/ })).toBeNull();
    // Recovery path remains.
    expect(screen.getByRole("button", { name: "Retry setup" })).toBeTruthy();
  });
});

describe("<SetupCardSegment /> multi-repo", () => {
  const workspaces: ReadonlyArray<SetupCardWorkspace> = [
    workspace({
      state: "ready",
      workspacePath: "/api",
      label: "api",
      terminalSessionId: "term-api",
    }),
    workspace({
      state: "ready",
      workspacePath: "/web",
      label: "web",
      terminalSessionId: "term-web",
    }),
    workspace({
      state: "setting-up",
      workspacePath: "/worker",
      label: "worker",
      terminalSessionId: "term-worker",
    }),
  ];

  it("renders one consolidated line, expanding to a sub-row per workspace", () => {
    renderCard(viewModel("setting-up", workspaces));

    expect(screen.getByText("Setting up 3 worktrees")).toBeTruthy();
    expect(screen.getByText(/2 of 3 done/)).toBeTruthy();
    // Sub-rows live in the dropdown.
    expect(screen.queryByTestId("setup-card-workspace-/api")).toBeNull();
    expand();
    for (const path of ["/api", "/web", "/worker"]) {
      const row = screen.getByTestId(`setup-card-workspace-${path}`);
      expect(
        within(row).getByRole("button", { name: "Open terminal" }),
      ).toBeTruthy();
    }
    // No Cancel affordance on any sub-row.
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("retries the correct workspace from its sub-row", () => {
    const failing: ReadonlyArray<SetupCardWorkspace> = [
      workspace({
        state: "ready",
        workspacePath: "/api",
        label: "api",
        terminalSessionId: "term-api",
      }),
      workspace({
        state: "failed",
        workspacePath: "/worker",
        label: "worker",
        setupExitCode: 2,
        terminalSessionId: "term-worker",
      }),
    ];
    renderCard(viewModel("failed", failing));
    // failed auto-expands.

    const row = screen.getByTestId("setup-card-workspace-/worker");
    fireEvent.click(within(row).getByRole("button", { name: "Retry setup" }));
    expect(retryMutate).toHaveBeenCalledWith({
      epicId: EPIC_ID,
      ownerId: OWNER_ID,
      ownerKind: "chat",
      workspacePath: "/worker",
    });
    // The succeeded sibling exposes no retry affordance.
    const apiRow = screen.getByTestId("setup-card-workspace-/api");
    expect(
      within(apiRow).queryByRole("button", { name: "Retry setup" }),
    ).toBeNull();
  });

  it("shows the create + setup steps and a branch/path header per workspace", () => {
    renderCard(
      viewModel("setting-up", [
        workspace({
          state: "ready",
          workspacePath: "/api",
          label: "api",
          branch: "api-feat",
          worktreePath: "/wt/api/api-feat",
          terminalSessionId: "term-api",
        }),
        workspace({
          state: "setting-up",
          workspacePath: "/web",
          label: "web",
          branch: "web-feat",
          worktreePath: "/wt/web/web-feat",
          terminalSessionId: "term-web",
        }),
      ]),
    );
    expand();
    for (const path of ["/api", "/web"]) {
      const row = screen.getByTestId(`setup-card-workspace-${path}`);
      // The identical two-step "create + setup" view, per workspace.
      const steps = within(row).getByTestId("setup-card-steps");
      expect(within(steps).getByText("Creating worktree")).toBeTruthy();
      expect(within(steps).getByText("Setting up worktree")).toBeTruthy();
      // The header carries this worktree's own branch + path.
      expect(within(row).getByTestId("setup-card-branch")).toBeTruthy();
      expect(within(row).getByTestId("setup-card-worktree-path")).toBeTruthy();
    }
  });
});

describe("<SetupCardSegment /> in-flight vs stranded (isActive)", () => {
  it("renders a stranded setting-up window statically: no timer, 'incomplete'", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      renderCard({
        ...viewModel("setting-up", [workspace({ state: "setting-up" })]),
        isActive: false,
      });

      // No ticking elapsed counter (it would read "5s" if it rendered).
      expect(screen.queryByText("5s")).toBeNull();
      // The line reads "incomplete", not the live "Setting up worktree".
      expect(screen.getByText("Worktree setup incomplete")).toBeTruthy();
      expect(screen.queryByText("Setting up worktree")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the live elapsed counter while a sibling repo is still setting up despite a failed rollup", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      renderCard(
        viewModel("failed", [
          workspace({
            state: "failed",
            workspacePath: "/api",
            label: "api",
            setupExitCode: 1,
            terminalSessionId: "term-api",
          }),
          workspace({
            state: "setting-up",
            workspacePath: "/web",
            label: "web",
            terminalSessionId: "term-web",
          }),
        ]),
      );

      // aggregate rolled up to "failed", but a repo is still in flight, so the
      // header keeps the live timer (keyed on any-workspace-setting-up, NOT the
      // rollup, which would have hidden it).
      expect(screen.getByText("5s")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the live timer on a stranded multi-repo window", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(10_000);
      renderCard({
        ...viewModel("setting-up", [
          workspace({
            state: "ready",
            workspacePath: "/api",
            label: "api",
            terminalSessionId: "term-api",
          }),
          workspace({
            state: "setting-up",
            workspacePath: "/web",
            label: "web",
            terminalSessionId: "term-web",
          }),
        ]),
        isActive: false,
      });

      expect(screen.queryByText("5s")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("<SetupCardSegment /> tab-host scoping", () => {
  it("routes Retry through the SAME tab client as the other actions", () => {
    renderCard(viewModel("failed", [workspace({ state: "failed" })]));

    // The client threaded into the retry hook is exactly the tab client (the
    // same one liveness/Open use), not the app-wide default host.
    expect(retryClientArg.value).toBe(tabClient.value);
  });

  it("hides Retry while the tab client is unresolved", () => {
    tabClient.value = null;

    // Failed card (auto-expanded): Retry would no-op against a null client, so
    // it's hidden until the tab host client resolves.
    renderCard(viewModel("failed", [workspace({ state: "failed" })]));
    expect(screen.queryByRole("button", { name: "Retry setup" })).toBeNull();
  });
});

describe("<SetupCardSegment /> Retry where the tab's computer cannot take it", () => {
  const folderIntent = {
    kind: "worktree" as const,
    workspacePath: "/repo",
    repoIdentifier: null,
    isPrimary: true,
    branch: {
      type: "new" as const,
      name: "traycer/fresh-fox",
      source: "main",
      carryUncommittedChanges: false,
    },
    scripts: null,
  };

  // The tab's client names "host-1" (see `tabClient`); the authority says who
  // serves the app and what that computer's lease is. A computer serves only
  // while ready, and the cloud keeps serving while the tab's computer is not.
  function serveFrom(
    peer: "cloud" | "computer",
    tabComputer: FleetComputerState,
  ): void {
    if (peer === "cloud") {
      mountWriteGateFleet({
        servedBy: "cloud",
        computers: { "host-1": tabComputer },
      });
      return;
    }
    mountWriteGateFleet({
      servedBy: { computer: "host-2" },
      computers: { "host-1": tabComputer, "host-2": "ready" },
    });
  }

  function failedSetup(): SetupCardViewModel {
    return viewModel("failed", [workspace({ state: "failed" })]);
  }

  function failedProvision(): SetupCardViewModel {
    return viewModel("failed", [
      workspace({
        state: "failed",
        worktreePath: null,
        errorMessage: "fatal: could not create work tree dir",
        retryFolderIntent: folderIntent,
      }),
    ]);
  }

  it("disables Retry setup on Traycer cloud while the tab's computer is not ready, and sends nothing", () => {
    serveFrom("cloud", "offline");
    renderCard(failedSetup());

    const retry = screen.getByRole("button", { name: "Retry setup" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(retryMutate).not.toHaveBeenCalled();
  });

  it("disables Retry creation on Traycer cloud while the tab's computer is not ready, and sends nothing", () => {
    serveFrom("cloud", "connecting");
    renderCard(failedProvision());

    const retry = screen.getByRole("button", { name: "Retry creation" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(createMutate).not.toHaveBeenCalled();
  });

  it("enables Retry setup on Traycer cloud once the tab's computer is ready", () => {
    serveFrom("cloud", "ready");
    renderCard(failedSetup());

    fireEvent.click(screen.getByRole("button", { name: "Retry setup" }));
    expect(retryMutate).toHaveBeenCalledTimes(1);
  });

  it("disables Retry setup on a computer while the tab's computer is offline, and sends nothing", () => {
    serveFrom("computer", "offline");
    renderCard(failedSetup());

    const retry = screen.getByRole("button", { name: "Retry setup" });
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(retryMutate).not.toHaveBeenCalled();
  });

  it.each([["connecting"], ["ready"]] as const)(
    "enables Retry setup on a computer while the tab's computer is %s",
    (state) => {
      serveFrom("computer", state);
      renderCard(failedSetup());

      fireEvent.click(screen.getByRole("button", { name: "Retry setup" }));
      expect(retryMutate).toHaveBeenCalledTimes(1);
    },
  );
});
