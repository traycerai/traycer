import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import type {
  WorktreeDeleteBatchOutputChannel,
  WorktreeDeleteBatchPhase,
  WorktreeInside,
  WorktreeInsideConsent,
  WorktreeInsideRefusal,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { WorktreeDeleteBatchStreamCallbacks } from "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { WorktreeHostEntryV16 } from "@traycer/protocol/host/index";
import type {
  WorktreeEntryScripts,
  WorktreeSubmoduleMergeFactV12,
} from "@traycer/protocol/host/worktree-schemas";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { WorktreesList } from "@/components/settings/panels/worktrees-settings-panel";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import { useWorktreeListing } from "@/components/settings/panels/worktrees-listing-query";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  __resetWorktreeDeleteRunForTests,
  clearSettledWorktreeDeleteSuccessesForHostIfQuiescent,
  summarizeWorktreeDeleteRuns,
  NO_WORKTREE_DELETE_CONSENT,
  useWorktreeDeleteRun,
} from "@/components/settings/panels/use-worktree-delete-run";
import { hostQueryKeys } from "@/lib/query-keys";
import { WORKTREE_BINDING_INVALIDATIONS } from "@/hooks/worktree/invalidations";
import {
  DEFAULT_WORKTREE_SORT_MODE,
  EMPTY_WORKTREE_TIER_FILTERS,
  useWorktreesSettingsViewStore,
} from "@/stores/settings/worktrees-settings-view-store";
import { useWorktreesSettingsSelectionStore } from "@/stores/settings/worktrees-settings-selection-store";
import {
  installWorktreeVirtualizerOffsetHeight,
  WORKTREE_TEST_VIRTUAL_ITEM_HEIGHT,
} from "./worktrees-virtualizer-test-utils";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
} from "@/components/settings/environment/configuration-source";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  botConfirmSkipped,
  setBotConfirmSkipped,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";

// The delete is a stream: mock the wrapper so a test can drive server frames
// (started / phase / output / complete / failed) and assert the modal + cache
// behaviour without a real socket.
//
// Tests drive PER-TARGET callbacks even though the host opens one batch
// command: the mock adapts the command's path-tagged callbacks into the
// per-target shape and synthesizes the terminal `command.complete` once every
// target has settled, exactly as the host does. That keeps these tests about
// what the panel shows, not about which wire shape carried it.
interface PerTargetCallbacks {
  readonly onStarted: (hasTeardown: boolean) => void;
  readonly onPhase: (phase: WorktreeDeleteBatchPhase) => void;
  readonly onOutput: (
    channel: WorktreeDeleteBatchOutputChannel,
    chunk: string,
  ) => void;
  readonly onComplete: (deleted: boolean) => void;
  readonly onFailed: (
    reason: string,
    holders: ReadonlyArray<WorktreeBusyHolder> | undefined,
    code: "WORKTREE_BUSY" | undefined,
  ) => void;
  /** Refused because other worktrees are inside this one. */
  readonly onInside: (refusal: WorktreeInsideRefusal) => void;
}

const streamMock = vi.hoisted(() => ({
  callbacks: null as PerTargetCallbacks | null,
  callbacksByPath: new Map<string, PerTargetCallbacks>(),
  paths: [] as string[],
  scriptsByPath: new Map<string, WorktreeEntryScripts | null>(),
  throwForPaths: new Set<string>(),
  /**
   * The last command's RAW callbacks. Tests use these to play a re-attached
   * observer: the host does not replay per-target frames, so `onCommandComplete`
   * can legitimately arrive for targets whose own frames were never delivered.
   */
  commandCallbacks: null as WorktreeDeleteBatchStreamCallbacks | null,
  closeCount: 0,
  commandCount: 0,
  stopOwnersByPath: new Map<string, boolean>(),
  allowInsideByPath: new Map<string, readonly WorktreeInsideConsent[]>(),
}));

// Capture the confirm-time "dropped rows" toast so its class-summarized copy can
// be asserted.
const toastMock = vi.hoisted(() => ({ messages: [] as string[] }));
vi.mock("sonner", () => ({
  toast: {
    message: (message: string) => {
      toastMock.messages.push(message);
    },
    success: (message: string) => {
      toastMock.messages.push(message);
    },
    error: (message: string) => {
      toastMock.messages.push(message);
    },
  },
}));

// `null` is the panel without a host runtime, as most of these tests run it. A
// test about signing out mounts a binding over a real `AuthService`.
const runtimeMock = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () => runtimeMock.binding ?? actual.useHostBinding(),
  };
});

const routerMock = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => routerMock.navigate,
}));

const tabNavigationMock = vi.hoisted(() => ({
  navigateToTabIntent: vi.fn(),
  openOrFocusEpicIntent: vi.fn(
    (input: { readonly epicId: string; readonly focus: unknown }) => ({
      kind: "epic",
      epicId: input.epicId,
      tabId: `tab-${input.epicId}`,
      focus: input.focus,
    }),
  ),
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: tabNavigationMock.navigateToTabIntent,
  openOrFocusEpicIntent: tabNavigationMock.openOrFocusEpicIntent,
}));

// Render the Radix dropdown menus inline + always-open so tests can assert /
// click the Select and Sort menu items without fighting pointer-open semantics
// in jsdom (mirrors the established mock in folder-controls.test).
vi.mock("@/components/ui/dropdown-menu", () => {
  const passthrough = (props: { readonly children: ReactNode }): ReactNode =>
    props.children;
  const item = (props: {
    readonly children: ReactNode;
    readonly onSelect?: () => void;
    readonly disabled?: boolean;
    readonly "aria-label"?: string;
    readonly className?: string;
    readonly title?: string;
    readonly variant?: string;
    readonly "data-testid"?: string;
  }): ReactNode => (
    <button
      type="button"
      aria-label={props["aria-label"]}
      className={props.className}
      data-variant={props.variant}
      data-testid={props["data-testid"]}
      disabled={props.disabled ?? false}
      onClick={props.onSelect}
      title={props.title}
    >
      {props.children}
    </button>
  );
  const checkboxItem = (props: {
    readonly children: ReactNode;
    readonly onSelect?: () => void;
    readonly checked?: boolean;
    readonly "data-testid"?: string;
  }): ReactNode => (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={props.checked ? "true" : "false"}
      data-testid={props["data-testid"]}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  );
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: (props: {
      readonly children: ReactNode;
      readonly className?: string;
      readonly "data-testid"?: string;
    }) => (
      <div className={props.className} data-testid={props["data-testid"]}>
        {props.children}
      </div>
    ),
    DropdownMenuItem: item,
    DropdownMenuCheckboxItem: checkboxItem,
    DropdownMenuSeparator: () => <div role="separator" />,
    DropdownMenuLabel: (props: { readonly children: ReactNode }) => (
      <div>{props.children}</div>
    ),
  };
});

vi.mock(
  "@traycer-clients/shared/host-transport/worktree-delete-batch-stream-client",
  () => ({
    WorktreeDeleteBatchStreamClient: class {
      constructor(options: {
        readonly commandId: string;
        readonly targets: ReadonlyArray<{
          readonly worktreePath: string;
          readonly scripts: WorktreeEntryScripts | null;
          readonly stopOwners: boolean;
          readonly allowInside: readonly WorktreeInsideConsent[];
        }>;
        readonly callbacks: WorktreeDeleteBatchStreamCallbacks;
      }) {
        streamMock.commandCount += 1;
        streamMock.commandCallbacks = options.callbacks;
        const paths = options.targets.map((target) => target.worktreePath);
        paths.forEach((path) => streamMock.paths.push(path));
        if (paths.some((path) => streamMock.throwForPaths.has(path))) {
          throw new Error(`cannot subscribe ${paths.join(", ")}`);
        }
        options.targets.forEach((target) => {
          streamMock.scriptsByPath.set(target.worktreePath, target.scripts);
          streamMock.stopOwnersByPath.set(
            target.worktreePath,
            target.stopOwners,
          );
          streamMock.allowInsideByPath.set(
            target.worktreePath,
            target.allowInside,
          );
        });

        const settledPaths = new Set<string>();
        let deletedCount = 0;
        const settleTarget = (path: string, deleted: boolean): void => {
          if (settledPaths.has(path)) return;
          settledPaths.add(path);
          if (deleted) deletedCount += 1;
          if (settledPaths.size < paths.length) return;
          options.callbacks.onCommandComplete({
            requestedCount: paths.length,
            deletedCount,
            failedCount: paths.length - deletedCount,
          });
        };

        paths.forEach((path) => {
          const perTarget: PerTargetCallbacks = {
            onStarted: (hasTeardown) =>
              options.callbacks.onTargetStarted(path, hasTeardown),
            onPhase: (phase) => options.callbacks.onTargetPhase(path, phase),
            onOutput: (channel, chunk) =>
              options.callbacks.onTargetOutput(path, channel, chunk),
            onComplete: (deleted) => {
              options.callbacks.onTargetComplete(
                path,
                deleted,
                undefined,
                undefined,
              );
              settleTarget(path, deleted);
            },
            onFailed: (reason, holders, code) => {
              options.callbacks.onTargetFailed(path, reason, {
                holders,
                code: code === "WORKTREE_BUSY" ? code : undefined,
                inside: undefined,
                errorTail: undefined,
              });
              settleTarget(path, false);
            },
            onInside: (inside) => {
              options.callbacks.onTargetFailed(
                path,
                `Another Git worktree is inside this one: ${inside.worktrees[0].path}.`,
                {
                  holders: undefined,
                  code: "WORKTREE_INSIDE",
                  inside,
                  errorTail: undefined,
                },
              );
              settleTarget(path, false);
            },
          };
          streamMock.callbacksByPath.set(path, perTarget);
          streamMock.callbacks = perTarget;
        });
      }
      close(): void {
        streamMock.closeCount += 1;
      }
    },
  }),
);

// A real `WsStreamClient` whose factory throws if dialled - the mocked stream
// wrapper above never calls `.subscribe`, so it is only a non-null token that
// lets `useWorktreeDeleteRun` proceed past its `streamClient === null` gate.
function stubStreamClient(): WsStreamClient<HostStreamRpcRegistry> {
  return new WsStreamClient<HostStreamRpcRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    // This endpoint resolves no host, so there is none to name.
    hostId: null,
    endpoint: () => null,
    bearer: () => null,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: {
      create: () => {
        throw new Error("stream WS factory must not be dialled in tests");
      },
    },
    dialTimeoutMs: 1,
    openAckTimeoutMs: 1,
    pingIntervalMs: 1,
    pongTimeoutMs: 1,
    initialBackoffMs: 1,
    maxBackoffMs: 1,
  });
}

function stubOpenStreamTransport() {
  return {
    wsStreamClient: stubStreamClient(),
    close: vi.fn(),
  };
}

type WorktreeSubmoduleMergeFactInput = Omit<
  WorktreeSubmoduleMergeFactV12,
  "unmergedCommitCount" | "unmergedCommitSubjects"
> &
  Partial<
    Pick<
      WorktreeSubmoduleMergeFactV12,
      "unmergedCommitCount" | "unmergedCommitSubjects"
    >
  >;

function entry(
  over: Partial<Omit<WorktreeHostEntryV16, "submodules">> & {
    worktreePath: string;
    branch: string;
    submodules?: readonly WorktreeSubmoduleMergeFactInput[];
  },
): WorktreeHostEntryV16 {
  const { submodules, ...rest } = over;
  return {
    repoLabel: "acme/app",
    repoIdentifier: { owner: "acme", repo: "app" },
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    // v1.2 staleness + merge-provenance signals default to the "no signal /
    // older host" shape so each test opts into only the fields it exercises.
    owners: [],
    lastActivityAt: null,
    branchStatus: null,
    createdAt: null,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules:
      submodules?.map((submodule) => ({
        ...submodule,
        unmergedCommitCount: submodule.unmergedCommitCount ?? null,
        unmergedCommitSubjects: submodule.unmergedCommitSubjects ?? null,
      })) ?? [],
    atBaseCommit: false,
    resolvedAt: 1,
    presence: "present",
    gitUnreadable: false,
    ...rest,
  };
}

const STREAM_FATAL: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "bearer rejected",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const BUSY_HOLDERS: readonly WorktreeBusyHolder[] = [
  {
    ownerRef: {
      epicId: "epic-1",
      ownerKind: "terminal-agent",
      ownerId: "tui-1",
    },
    holdKind: "terminal-agent-pty",
    activity: "working",
    label: "Claude Code agent polite-ocelot is working",
  },
];

const WORKTREES: WorktreeHostEntryV16[] = [
  entry({
    worktreePath: "/wt/clean",
    branch: "feat-clean",
    scripts: {
      setup: {
        default: "bun install",
        macos: null,
        windows: null,
        linux: null,
      },
      teardown: {
        default: "bun run cleanup",
        macos: null,
        windows: null,
        linux: null,
      },
      updatedAt: 1,
    },
  }),
  entry({
    worktreePath: "/wt/dirty",
    branch: "feat-dirty",
    uncommittedCount: 3,
  }),
  entry({ worktreePath: "/wt/busy", branch: "feat-busy", inUse: true }),
];

let virtualViewportHeight = 100_000;
let restoreOffsetHeight: (() => void) | null = null;
// jsdom's default width is the desktop toolbar. A phone test assigns a
// narrower width and this file puts the desktop width back before the next
// render, because the media-query shim does not notify subscribers.
const DESKTOP_INNER_WIDTH = window.innerWidth;

beforeEach(() => {
  window.innerWidth = DESKTOP_INNER_WIDTH;
  useWorktreesSettingsViewStore.setState({
    searchText: "",
    sortMode: DEFAULT_WORKTREE_SORT_MODE,
    tierFilters: EMPTY_WORKTREE_TIER_FILTERS,
    inactiveDays: null,
  });
  useWorktreesSettingsSelectionStore.setState({
    selectedPathsByHost: new Map(),
  });
  virtualViewportHeight = 100_000;
  restoreOffsetHeight = installWorktreeVirtualizerOffsetHeight(
    () => virtualViewportHeight,
  );
});

afterEach(() => {
  window.innerWidth = DESKTOP_INNER_WIDTH;
  if (restoreOffsetHeight !== null) {
    restoreOffsetHeight();
  }
  restoreOffsetHeight = null;
});

/** The toolbar shell. The filter grid's container-query classes also contain
 * `worktrees-toolbar`, so a substring match stops on the grid. */
function worktreesToolbar(start: Element): HTMLElement {
  let current: Element | null = start;
  while (current !== null) {
    if (
      current instanceof HTMLElement &&
      current.classList.contains("@container/worktrees-toolbar")
    ) {
      return current;
    }
    current = current.parentElement;
  }
  throw new Error("expected the worktrees toolbar");
}

function worktreeRow(branch: string): HTMLElement {
  const row = screen.getByText(branch).closest('[data-testid="worktree-row"]');
  if (!(row instanceof HTMLElement)) {
    throw new Error(`expected a worktree row for ${branch}`);
  }
  return row;
}

function repoHeader(label: string): HTMLElement {
  const header = screen.getByRole("button", { name: `Collapse ${label}` });
  if (header.getAttribute("data-testid") !== "worktree-repo-header") {
    throw new Error(`expected a repository header for ${label}`);
  }
  return header;
}

// Treat every passed worktree as already-enriched (its base entry IS its enriched
// entry) - the default the behavioural tests want, so tiers classify immediately.
// Tests that exercise the pending/lazy path pass their own partial overlay.
function fullyEnriched(
  worktrees: readonly WorktreeHostEntryV16[],
): ReadonlyMap<string, WorktreeHostEntryV16> {
  return new Map(worktrees.map((entry) => [entry.worktreePath, entry]));
}

function renderList(args: {
  readonly hostId: string;
  readonly queryClient: QueryClient;
  readonly worktrees: readonly WorktreeHostEntryV16[];
  readonly enrichedByPath:
    | ReadonlyMap<string, WorktreeHostEntryV16>
    | undefined;
  readonly erroredPaths: ReadonlySet<string> | undefined;
  readonly seededPaths: ReadonlySet<string> | undefined;
  readonly onVisiblePathsChange:
    | ((paths: readonly string[]) => void)
    | undefined;
  readonly taskTitlesByEpicId: ReadonlyMap<string, string> | undefined;
}) {
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={args.queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  return render(
    <Wrapper>
      <WorktreesList
        openStreamTransport={() => () => stubOpenStreamTransport()}
        hostId={args.hostId}
        worktrees={args.worktrees}
        enrichedByPath={args.enrichedByPath ?? fullyEnriched(args.worktrees)}
        erroredPaths={args.erroredPaths ?? new Set()}
        seededPaths={args.seededPaths ?? new Set()}
        onVisiblePathsChange={args.onVisiblePathsChange ?? vi.fn()}
        taskTitlesByEpicId={args.taskTitlesByEpicId ?? new Map()}
        toolbarProps={testToolbarProps()}
      />
    </Wrapper>,
  );
}

function defaultWorktreesList(toolbarProps: ToolbarTestProps): ReactNode {
  return (
    <WorktreesList
      openStreamTransport={() => () => stubOpenStreamTransport()}
      hostId="host-a"
      worktrees={WORKTREES}
      enrichedByPath={fullyEnriched(WORKTREES)}
      erroredPaths={new Set()}
      seededPaths={new Set()}
      onVisiblePathsChange={vi.fn()}
      taskTitlesByEpicId={new Map()}
      toolbarProps={toolbarProps}
    />
  );
}

// Renders the toolbar with explicit props (the `renderList` helper always
// passes the null-timestamp default) so tests can exercise the freshness label.
function renderListWithToolbar(toolbarProps: ToolbarTestProps): void {
  const queryClient = new QueryClient();
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  render(<Wrapper>{defaultWorktreesList(toolbarProps)}</Wrapper>);
}

function renderDefault(): void {
  renderList({
    hostId: "host-a",
    queryClient: new QueryClient(),
    worktrees: WORKTREES,
    enrichedByPath: undefined,
    erroredPaths: undefined,
    seededPaths: undefined,
    onVisiblePathsChange: undefined,
    taskTitlesByEpicId: undefined,
  });
}

// Re-renders the SAME mounted tree with a fresh `worktrees` prop - the shape
// of a background delete's host poll landing while the panel stays mounted.
// A remount would sidestep the very effect (`clearCompletedDeletedMissingFromList`)
// these progress-pruning tests exist to exercise.
function rerenderWorktreeList(
  rendered: RenderResult,
  queryClient: QueryClient,
  worktrees: readonly WorktreeHostEntryV16[],
): void {
  rendered.rerender(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WorktreesList
          openStreamTransport={() => () => stubOpenStreamTransport()}
          hostId="host-a"
          worktrees={worktrees}
          enrichedByPath={fullyEnriched(worktrees)}
          erroredPaths={new Set()}
          seededPaths={new Set()}
          onVisiblePathsChange={vi.fn()}
          taskTitlesByEpicId={new Map()}
          toolbarProps={testToolbarProps()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function confirmDelete(branch: string): void {
  fireEvent.click(
    screen.getByRole("button", { name: `Delete worktree ${branch}` }),
  );
  fireEvent.click(screen.getByTestId("confirm-action"));
}

// No selection mode: checkboxes are always present. Hand-pick rows directly.
function selectRows(branches: readonly string[]): void {
  for (const branch of branches) {
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Select worktree ${branch}` }),
    );
  }
}

function callbacksFor(path: string): PerTargetCallbacks {
  const callbacks = streamMock.callbacksByPath.get(path);
  if (callbacks === undefined) {
    throw new Error(`expected callbacks for ${path}`);
  }
  return callbacks;
}

type ToolbarTestProps = {
  // The automatic-cleanup chip's slot. `null` here: the chip mounts a host
  // read of its own, and these tests are about the list, not the policy
  // (`worktree-auto-cleanup-chip.test.tsx` owns that).
  policies: ReactNode;
  onRefresh: () => Promise<unknown>;
  refreshing: boolean;
  canRefresh: boolean;
  lastUpdatedAt: number | null;
};

function testToolbarProps(): ToolbarTestProps {
  return {
    policies: null,
    onRefresh: vi.fn(),
    refreshing: false,
    canRefresh: true,
    lastUpdatedAt: null,
  };
}

function toolbarButtonLabels(): string[] {
  const actions = screen.getByTestId("worktrees-toolbar-actions");
  return within(actions)
    .getAllByRole("button")
    .map((button) => {
      return button.getAttribute("aria-label") ?? button.textContent.trim();
    });
}

describe("useWorktreeListing", () => {
  afterEach(() => {
    cleanup();
  });

  it("accumulates finite base-list pages", async () => {
    const first = entry({ worktreePath: "/wt/a", branch: "feat-a" });
    const second = entry({ worktreePath: "/wt/b", branch: "feat-b" });
    const requests: Array<{
      readonly cursor: string | null;
      readonly limit: number | null;
      readonly activityPaths: readonly string[] | null;
      readonly includeActivity: boolean;
    }> = [];
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {
          "worktree.listAllForHost": (params) => {
            requests.push(params);
            if (params.cursor === null) {
              return {
                worktrees: [first],
                nextCursor: first.worktreePath,
              };
            }
            return {
              worktrees: [second],
              nextCursor: null,
            };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const queryClient = new QueryClient();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useWorktreeListing(client, true), {
      wrapper,
    });

    await waitFor(() => {
      expect(result.current.worktrees.map((item) => item.worktreePath)).toEqual(
        ["/wt/a", "/wt/b"],
      );
    });
    // Every page of the automatic listing sends `forceRefresh: false`: a poll
    // must serve the host's TTL-cached view, never force a disk recompute.
    // Only the toolbar's Refresh sends `true`.
    expect(requests).toEqual([
      {
        includeActivity: false,
        activityPaths: null,
        cursor: null,
        limit: 32,
        forceRefresh: false,
      },
      {
        includeActivity: false,
        activityPaths: null,
        cursor: first.worktreePath,
        limit: 32,
        forceRefresh: false,
      },
    ]);
  });

  // The 5-minute host-side TTL rests on "staleness between polls is acceptable
  // BECAUSE manual refresh is the freshness path", so the refresh MUST send
  // `forceRefresh: true` - and the fresh data must land in the SAME cache entry
  // the view already reads, not a forked `forceRefresh: true` key.
  it("sends forceRefresh: true for a manual refresh and lands it in the same cache entry", async () => {
    const stale = entry({ worktreePath: "/wt/a", branch: "stale" });
    const fresh = entry({ worktreePath: "/wt/a", branch: "fresh" });
    const requests: Array<{ readonly forceRefresh: boolean }> = [];
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {
          "worktree.listAllForHost": (params) => {
            requests.push({ forceRefresh: params.forceRefresh });
            // The host serves its TTL-cached (stale) view unless forced.
            return {
              worktrees: [params.forceRefresh ? fresh : stale],
              nextCursor: null,
            };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const queryClient = new QueryClient();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useWorktreeListing(client, true), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.worktrees.map((item) => item.branch)).toEqual([
        "stale",
      ]);
    });
    expect(requests).toEqual([{ forceRefresh: false }]);

    // Exactly what the toolbar's Refresh button runs (worktrees-settings-panel):
    // one awaited resolve-now request, with no global force window.
    await act(async () => {
      await result.current.refresh();
    });

    expect(requests).toEqual([{ forceRefresh: false }, { forceRefresh: true }]);
    // Same hook instance - so the forced response landed in the entry this
    // view reads, rather than a second, forked cache entry.
    await waitFor(() => {
      expect(result.current.worktrees.map((item) => item.branch)).toEqual([
        "fresh",
      ]);
    });
  });

  it("flags a truncated list as partial instead of hiding the failed page", async () => {
    const first = entry({ worktreePath: "/wt/a", branch: "feat-a" });
    let firstPageCalls = 0;
    let secondPageCalls = 0;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {
          "worktree.listAllForHost": (params) => {
            if (params.cursor === null) {
              firstPageCalls += 1;
              return {
                worktrees: [first],
                nextCursor: first.worktreePath,
              };
            }
            secondPageCalls += 1;
            throw new Error("host unreachable");
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useWorktreeListing(client, true), {
      wrapper,
    });

    await waitFor(() => {
      expect(secondPageCalls).toBeGreaterThan(0);
    });
    await waitFor(() => {
      expect(result.current.isPartial).toBe(true);
    });
    // The earlier page's data survives - a truncated list is still useful,
    // and must never be reported as `isError`/`isEmpty` (both would hide it).
    expect(result.current.worktrees.map((item) => item.worktreePath)).toEqual([
      "/wt/a",
    ]);
    expect(result.current.isError).toBe(false);
    expect(result.current.isEmpty).toBe(false);
    expect(result.current.errorMessage).not.toBeNull();

    const firstPageCallsBeforeRetry = firstPageCalls;
    const secondPageCallsBeforeRetry = secondPageCalls;
    await act(async () => {
      await result.current.retryPartial();
    });
    // Retrying resumes only the failed page - the already-landed first page
    // must not be re-requested.
    expect(firstPageCalls).toBe(firstPageCallsBeforeRetry);
    expect(secondPageCalls).toBe(secondPageCallsBeforeRetry + 1);
  });
});

describe("WorktreesList delete flow", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    __resetWorktreeDeleteRunForTests();
    streamMock.callbacks = null;
    streamMock.callbacksByPath.clear();
    streamMock.paths = [];
    streamMock.scriptsByPath.clear();
    streamMock.throwForPaths.clear();
    streamMock.commandCallbacks = null;
    streamMock.closeCount = 0;
    streamMock.commandCount = 0;
    streamMock.stopOwnersByPath.clear();
    streamMock.allowInsideByPath.clear();
    toastMock.messages = [];
  });

  it("keeps in-use delete enabled so a busy refusal can open the force-delete confirm", () => {
    renderDefault();
    const busyButton = screen.getByRole("button", {
      name: "Delete worktree feat-busy",
    });
    expect(busyButton.hasAttribute("disabled")).toBe(false);
  });

  it("renders unresolved rows as checking and excludes them from destructive selection", () => {
    const unresolved = entry({
      worktreePath: "/wt/unresolved",
      branch: "feat-unresolved",
      // These schema-safe defaults would otherwise classify as clean enough
      // to select. resolvedAt is the authoritative fail-closed gate.
      resolvedAt: null,
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: true,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unresolved],
      enrichedByPath: fullyEnriched([unresolved]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    screen.getByTestId("worktree-tier-pill-pending-spinner");
    screen.getByText("Waiting for host verification…");
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-unresolved" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: /status is still being checked/i })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("lets a settled-Unknown unresolved row be selected and deleted through unknown-risk confirmation", () => {
    const unresolvedUnknown = entry({
      worktreePath: "/wt/dangling",
      branch: "feat-dangling",
      resolvedAt: null,
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: false,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unresolvedUnknown],
      enrichedByPath: new Map(),
      erroredPaths: new Set([unresolvedUnknown.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    screen.getByText(
      "Couldn't verify this worktree with git. Refresh to retry, or delete it.",
    );
    expect(screen.queryByText("Waiting for host verification…")).toBeNull();
    const checkbox = screen.getByRole("checkbox", {
      name: "Select worktree feat-dangling",
    });
    expect(checkbox.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-dangling" }),
    );
    screen.getByText("Delete worktree with unknown status?");
    screen.getByText(/branch and activity status could not be verified/u);
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete anyway",
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/dangling"]);
  });

  it("names the real reason on a checking row's non-selectable checkbox", () => {
    const unresolved = entry({
      worktreePath: "/wt/checking",
      branch: "feat-checking",
      resolvedAt: null,
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: true,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unresolved],
      enrichedByPath: new Map(),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const checkbox = screen.getByRole("checkbox", {
      name: "Select worktree feat-checking",
    });
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");
    expect(checkbox.getAttribute("aria-description")).toBe(
      "Status is still being checked",
    );
  });

  it("keeps an unresolved base authoritative for deletion while displaying its cached tier", () => {
    const unresolvedBase = entry({
      worktreePath: "/wt/regressed",
      branch: "feat-regressed",
      resolvedAt: null,
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: true,
    });
    const staleResolvedEnrichment = entry({
      worktreePath: "/wt/regressed",
      branch: "feat-regressed",
      resolvedAt: 100,
      inUse: false,
      uncommittedCount: 0,
      gitRemovable: true,
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const deleteRunsBefore = streamMock.paths.length;
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unresolvedBase],
      enrichedByPath: fullyEnriched([staleResolvedEnrichment]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("merged");
    expect(
      screen.queryByTestId("worktree-tier-pill-pending-spinner"),
    ).toBeNull();
    const checkbox = screen.getByRole("checkbox", {
      name: "Select worktree feat-regressed",
    });
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");
    const deleteButton = screen.getByRole("button", {
      name: /status is still being checked/i,
    });
    expect(deleteButton.hasAttribute("disabled")).toBe(true);
    fireEvent.click(deleteButton);
    expect(streamMock.paths).toHaveLength(deleteRunsBefore);
  });

  it("gates delete on live data: a snapshot-seeded row keeps its restored tier but is not deletable", () => {
    const seededRow = entry({
      worktreePath: "/wt/seeded",
      branch: "feat-seeded",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const queryClient = new QueryClient();
    const rendered = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: [seededRow],
      enrichedByPath: undefined, // overlay present, exactly as the restore seeds it
      erroredPaths: undefined,
      seededPaths: new Set(["/wt/seeded"]),
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    // Display keeps the restored tier - warm-open value is not sacrificed:
    // the row shows its "Landed" pill, never the pending spinner. (The tier
    // filter menu also says "Landed", hence getAllByText.)
    expect(screen.getAllByText("Landed").length).toBeGreaterThan(0);
    expect(
      screen.queryByTestId("worktree-tier-pill-pending-spinner"),
    ).toBeNull();
    // But the delete affordance reads the DELETE-scoped state: seeded =
    // still-checking, so the row action is disabled with the checking copy.
    const gatedButton = screen.getByRole("button", {
      name: /status is still being checked/i,
    });
    expect(gatedButton.hasAttribute("disabled")).toBe(true);

    // Once the live probe replaces the seed (the path leaves `seededPaths`),
    // the same row becomes deletable through the normal confirmation. Drive
    // that as a prop update on the LIVE tree rather than a remount: the row's
    // memo comparator is what has to notice the change, and a fresh mount
    // would sidestep it entirely.
    rendered.rerender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={[seededRow]}
            enrichedByPath={fullyEnriched([seededRow])}
            erroredPaths={new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-seeded" }),
    );
    screen.getByText("Delete worktree?");
  });

  it("drops snapshot-seeded rows from a bulk delete request", () => {
    const seeded = entry({
      worktreePath: "/wt/seeded",
      branch: "feat-seeded",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const live = entry({
      worktreePath: "/wt/live",
      branch: "feat-live",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [seeded, live],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: new Set(["/wt/seeded"]),
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-select-all"));

    // A seeded row counts as still-checking for the selection action bar:
    // bulk delete is blocked with the checking notice (same rule as a row
    // whose probe genuinely hasn't landed), so no confirmation can open that
    // would trust the seeded entry.
    screen.getByText("1 selected worktree is still checking status");
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    expect(screen.queryByText("Delete 2 worktrees?")).toBeNull();
    expect(screen.queryByText("Delete worktree?")).toBeNull();
  });

  it("keeps a stable toolbar; the selection action bar is separate and only shown when selecting", () => {
    renderDefault();

    // Toolbar action group stays put regardless of selection: expand-all and
    // Refresh (last so it never shifts). Filter/Sort live in the row below.
    expect(toolbarButtonLabels()).toEqual([
      "Collapse all",
      "Refresh worktrees",
    ]);
    expect(screen.queryByTestId("worktrees-selection-action-bar")).toBeNull();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );

    expect(toolbarButtonLabels()).toEqual([
      "Collapse all",
      "Refresh worktrees",
    ]);
    // Select-all, expand/collapse, and refresh stay in the action group.
    // Search, filter, and sort are the band under it. The combined filter
    // menu and the list-actions menu stay absent at every width.
    expect(
      screen.queryByRole("button", { name: /Filter and sort/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "List actions" })).toBeNull();
    const desktopActions = screen.getByTestId("worktrees-toolbar-actions");
    expect(
      desktopActions.contains(screen.getByTestId("worktrees-select-all")),
    ).toBe(true);
    expect(
      desktopActions.contains(screen.getByTestId("worktrees-toggle-all-repos")),
    ).toBe(true);
    expect(
      desktopActions.contains(screen.getByTestId("worktrees-filter-trigger")),
    ).toBe(false);
    expect(
      desktopActions.contains(screen.getByTestId("worktrees-sort-trigger")),
    ).toBe(false);
    const desktopToolbar = worktreesToolbar(
      screen.getByTestId("worktrees-filter-trigger"),
    );
    expect(desktopToolbar.childElementCount).toBe(2);
    expect(desktopToolbar.children[0]?.contains(desktopActions)).toBe(true);
    expect(
      desktopToolbar.children[1]?.contains(
        screen.getByRole("searchbox", { name: "Search worktrees" }),
      ),
    ).toBe(true);
    const actionBar = screen.getByTestId("worktrees-selection-action-bar");
    expect(actionBar.className).toContain("border-border");
    expect(actionBar.className).toContain("ring-foreground");
    expect(actionBar.className).toContain("bg-popover");
    within(actionBar).getByText("1 selected");
    within(actionBar).getByRole("button", {
      name: "Delete 1 selected worktree",
    });
    expect(
      within(actionBar).getByTestId("worktrees-list-delete-selected").className,
    ).toContain("whitespace-nowrap");
  });

  it("shows policy, selection, refresh, filter, and sort inline on a phone, with one Task rollup", () => {
    window.innerWidth = 390;
    const worktree = entry({
      worktreePath: "/wt/alpha",
      branch: "feat-alpha",
      owners: [
        {
          epicId: "epic-1",
          ownerKind: "chat",
          ownerId: "chat-1",
          updatedAt: 1,
        },
      ],
      prState: "merged",
      prNumber: 20,
      prUrl: "https://github.com/acme/app/pull/20",
      mergedHeadShaMatches: true,
      submodules: [
        {
          repoIdentifier: { owner: "acme", repo: "sub" },
          branch: "feat-alpha",
          prState: "merged",
          prNumber: 21,
          prUrl: "https://github.com/acme/sub/pull/21",
          mergedHeadShaMatches: true,
          mergedIntoDefault: true,
          atPinnedCommit: false,
        },
      ],
    });
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={[worktree]}
            enrichedByPath={fullyEnriched([worktree])}
            erroredPaths={new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map([["epic-1", "Payments revamp"]])}
            toolbarProps={{
              ...testToolbarProps(),
              policies: (
                <div data-testid="worktree-policy-slot">Cleanup policy</div>
              ),
            }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("button", { name: "List actions" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Filter and sort/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy paths" })).toBeNull();
    expect(screen.queryByText("Copy paths")).toBeNull();

    const policy = screen.getByTestId("worktree-policy-slot");
    const selectAll = screen.getByRole("checkbox", {
      name: "Select all visible worktrees",
    });
    const collapse = screen.getByRole("button", { name: "Collapse all" });
    const refresh = screen.getByRole("button", { name: "Refresh worktrees" });
    const search = screen.getByRole("searchbox", { name: "Search worktrees" });
    const filter = screen.getByRole("button", { name: "Filter: All" });
    const sort = screen.getByRole("button", { name: "Sort: Newest" });
    const toolbar = worktreesToolbar(filter);
    for (const control of [
      policy,
      selectAll,
      collapse,
      refresh,
      search,
      filter,
      sort,
    ]) {
      expect(toolbar.contains(control)).toBe(true);
      expect(control.closest("[data-slot='popover-content']")).toBeNull();
    }
    expect(filter.textContent).toContain("All");
    expect(sort.textContent).toContain("Newest");

    const header = repoHeader("acme/app");
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    expect(header.className).toContain("bg-background");
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    expect(
      within(header).queryByRole("button", { name: /Open Task/ }),
    ).toBeNull();
    const row = worktreeRow("feat-alpha");
    within(row).getByRole("button", { name: "Open Task Payments revamp" });
    expect(within(row).getByTestId("task-merge-rollup").textContent).toBe(
      "Task Merged",
    );
    expect(screen.getAllByTestId("task-merge-rollup")).toHaveLength(1);
    expect(within(row).queryByRole("button", { name: "Details" })).toBeNull();
    within(row).getByRole("button", {
      name: "Worktree actions for feat-alpha",
    });
  });

  it("shows the freshness label for a real timestamp and suppresses it while refreshing", () => {
    renderListWithToolbar({
      ...testToolbarProps(),
      lastUpdatedAt: Date.now() - 60_000,
      refreshing: false,
    });
    const label = screen.getByTestId("worktrees-updated-ago");
    expect(label.textContent).toMatch(/^Updated /);
    expect(label.parentElement?.className).not.toContain("invisible");
    expect(label.parentElement?.getAttribute("aria-hidden")).not.toBe("true");

    cleanup();

    // While a manual refresh is in flight the timestamp stays mounted and
    // only turns invisible (the spinning Refresh button stands in for it).
    renderListWithToolbar({
      ...testToolbarProps(),
      lastUpdatedAt: Date.now() - 60_000,
      refreshing: true,
    });
    const hidden = screen.getByTestId("worktrees-updated-ago");
    expect(hidden.parentElement?.className).toContain("invisible");
    expect(hidden.parentElement?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps Updated ago, a full-width search, and separate filter and sort at every width", () => {
    for (const width of [DESKTOP_INNER_WIDTH, 390]) {
      cleanup();
      window.innerWidth = width;
      renderListWithToolbar({
        ...testToolbarProps(),
        lastUpdatedAt: Date.now() - 60_000,
        refreshing: false,
      });

      const stamp = screen.getByTestId("worktrees-updated-ago");
      expect(stamp.textContent).toMatch(/^Updated /);
      expect(stamp.parentElement?.className).not.toContain("invisible");

      const search = screen.getByRole("searchbox", {
        name: "Search worktrees",
      });
      expect(search.parentElement?.className).toContain(
        "@xs/worktrees-toolbar:col-span-2",
      );
      expect(search.parentElement?.className).toContain(
        "@lg/worktrees-toolbar:col-span-4",
      );

      const filter = screen.getByTestId("worktrees-filter-trigger");
      const sort = screen.getByTestId("worktrees-sort-trigger");
      expect(filter.className).toContain("min-w-0");
      expect(sort.className).toContain("min-w-0");
      for (const trigger of [filter, sort]) {
        const reserved = [...trigger.querySelectorAll("[data-label]")];
        expect(reserved.length).toBeGreaterThan(0);
        for (const node of reserved) {
          expect(node.getAttribute("aria-hidden")).toBe("true");
          expect(node.className).toContain("invisible");
          expect(node.className).toContain("col-start-1");
          expect(node.className).toContain("row-start-1");
        }
      }
      expect(screen.queryByRole("button", { name: "List actions" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Filter and sort/ }),
      ).toBeNull();
    }
  });

  it("selecting the first row does not insert a new top bar that shifts the list", () => {
    renderDefault();
    const scrollRegion = screen.getByTestId("worktrees-virtual-scroll");
    const wrapper = scrollRegion.parentElement;
    expect(scrollRegion.previousElementSibling).toBeNull();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );

    // Selecting the first row must not insert a new bar ABOVE the list: the
    // scroll region keeps its position, and the contextual action bar that
    // appears is an out-of-flow overlay inside the SAME wrapper, not a
    // preceding sibling that would push the list down.
    expect(scrollRegion.previousElementSibling).toBeNull();
    const actionBar = screen.getByTestId("worktrees-selection-action-bar");
    expect(actionBar.parentElement).toBe(wrapper);
    expect(actionBar.className).toContain("absolute");
  });

  it("clears the selection and hides the action bar and count", () => {
    renderDefault();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-dirty" }),
    );
    expect(screen.getByText("2 selected")).not.toBeNull();

    fireEvent.click(screen.getByTestId("worktrees-clear-selection-inline"));

    expect(screen.queryByTestId("worktrees-selection-action-bar")).toBeNull();
    expect(screen.queryByText("2 selected")).toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-clean" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("preserves selection when the Worktrees settings panel remounts", () => {
    const rendered = renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );
    expect(screen.getByText("1 selected")).not.toBeNull();

    rendered.unmount();
    renderDefault();

    expect(screen.getByText("1 selected")).not.toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-clean" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-dirty" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("gives the scroll viewport a minimum bottom clearance while selecting, and removes it once cleared", () => {
    renderDefault();
    const scrollRegion = screen.getByTestId("worktrees-virtual-scroll");
    expect(scrollRegion.style.paddingBottom).toBe("");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );

    // jsdom reports a zero-height action bar (no real layout), so the
    // clearance mechanism falls back to its seeded minimum rather than
    // collapsing to zero - the same floor the old fixed `pb-16` provided.
    expect(scrollRegion.style.paddingBottom).toBe("64px");

    fireEvent.click(screen.getByTestId("worktrees-clear-selection-inline"));

    expect(scrollRegion.style.paddingBottom).toBe("");
  });

  it("grows the scroll clearance to match a taller (wrapped) action bar instead of the fixed minimum", () => {
    renderDefault();

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );
    const actionBar = screen.getByTestId("worktrees-selection-action-bar");
    // Simulate the bar wrapping to two lines (narrow width, or the
    // `Checking` notice pushing it taller) by measuring taller than the
    // seeded minimum clearance.
    Object.defineProperty(actionBar, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        width: 300,
        height: 96,
        top: 0,
        right: 300,
        bottom: 96,
        left: 0,
        toJSON: () => ({}),
      }),
    });

    // Force a re-render of the same mounted action bar (no unmount, so the
    // mocked node and its override survive) so the height observer's
    // snapshot is re-read against the taller measurement.
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-dirty" }),
    );

    const scrollRegion = screen.getByTestId("worktrees-virtual-scroll");
    // 96px measured height + the bar's own gap/offset clearance (32px),
    // clearly exceeding the 64px seeded minimum - proving the clearance
    // tracks the bar's real rendered height rather than a hard-coded value.
    expect(scrollRegion.style.paddingBottom).toBe("128px");
  });

  it("renders an actionable select-all control with enabled foreground contrast", () => {
    renderDefault();

    const selectAll = screen.getByTestId("worktrees-select-all");
    expect(selectAll.hasAttribute("disabled")).toBe(false);
    // The outline button inherits its resting text color. Check that the
    // enabled control does not add a muted foreground class.
    expect(selectAll.classList.contains("text-muted-foreground")).toBe(false);
  });

  it("excludes an in-use row and a backgrounded-deleting row from select-all", () => {
    renderDefault();
    confirmDelete("feat-dirty");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
    });
    // Backgrounds the running delete so the row stays locked as "deleting".
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    const busyCheckbox = screen.getByRole("checkbox", {
      name: "Select worktree feat-busy",
    });
    // In-use is selectable-deliberately, but select-all never pre-selects it.
    expect(busyCheckbox.getAttribute("aria-disabled")).toBe("false");
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-dirty" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    // Select-all only picks up the one remaining select-all-eligible row (feat-clean).
    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    expect(screen.getByText("1 selected")).not.toBeNull();
    expect(busyCheckbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/dirty", "/wt/clean"]);
  });

  it("select-all-visible only picks rows matching an active search", () => {
    renderDefault();

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search worktrees" }),
      { target: { value: "dirty" } },
    );
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    expect(screen.getByText("1 selected")).not.toBeNull();

    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/dirty"]);
  });

  it("preserves hidden selections when a searched worktree is deselected", () => {
    renderDefault();

    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    expect(screen.getByText("2 selected")).not.toBeNull();

    const search = screen.getByRole("searchbox", {
      name: "Search worktrees",
    });
    fireEvent.change(search, { target: { value: "clean" } });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );

    expect(screen.queryByTestId("worktrees-selection-action-bar")).toBeNull();

    fireEvent.change(search, { target: { value: "" } });

    expect(screen.getByText("1 selected")).not.toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-clean" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-dirty" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/dirty"]);
  });

  it("collapses and expands a repo section", () => {
    const multiRepoWorktrees = [
      ...WORKTREES,
      entry({
        repoLabel: "acme/api",
        repoIdentifier: { owner: "acme", repo: "api" },
        worktreePath: "/wt/api-clean",
        branch: "feat-api-clean",
      }),
    ];
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: multiRepoWorktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    screen.getByRole("button", { name: "Delete worktree feat-clean" });
    screen.getByRole("button", { name: "Delete worktree feat-api-clean" });

    const headerWrappers = screen
      .getAllByTestId("worktree-repo-header")
      .map((header) => header.closest("[data-index]"));
    const stickyRepoHeader = headerWrappers.find((wrapper) =>
      wrapper?.className.includes("sticky"),
    );
    expect(stickyRepoHeader).toBeTruthy();
    expect(stickyRepoHeader?.className).toContain("bg-background");
    expect(stickyRepoHeader?.className).not.toContain("bg-[color-mix(");
    expect(
      headerWrappers.filter((wrapper) => wrapper?.className.includes("sticky")),
    ).toHaveLength(1);
    expect(
      headerWrappers.filter((wrapper) =>
        wrapper?.className.includes("absolute"),
      ).length,
    ).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Collapse acme/app" }));

    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    screen.getByRole("button", { name: "Delete worktree feat-api-clean" });

    fireEvent.click(screen.getByRole("button", { name: "Expand acme/app" }));

    screen.getByRole("button", { name: "Delete worktree feat-clean" });
  });

  it("collapses and expands all repos and selects only visible worktrees", () => {
    const multiRepoWorktrees = [
      ...WORKTREES,
      entry({
        repoLabel: "acme/api",
        repoIdentifier: { owner: "acme", repo: "api" },
        worktreePath: "/wt/api-clean",
        branch: "feat-api-clean",
      }),
    ];
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: multiRepoWorktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));

    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Delete worktree feat-api-clean",
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));

    screen.getByRole("button", { name: "Delete worktree feat-clean" });
    screen.getByRole("button", { name: "Delete worktree feat-api-clean" });

    fireEvent.click(screen.getByRole("button", { name: "Collapse acme/app" }));
    // Only the visible acme/api row can be hand-selected; the collapsed acme/app
    // rows are not reachable.
    expect(
      screen.queryByRole("checkbox", { name: "Select worktree feat-clean" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-api-clean" }),
    );

    expect(screen.getByText("1 selected")).not.toBeNull();
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(streamMock.paths).toEqual(["/wt/api-clean"]);
  });

  it("keeps row actions in one compact overflow with destructive delete", () => {
    renderDefault();

    const row = screen
      .getByText("feat-clean")
      .closest('[data-testid="worktree-row"]');
    if (row === null) throw new Error("expected feat-clean row");

    const trigger = within(row as HTMLElement).getByRole("button", {
      name: "Worktree actions for feat-clean",
    });
    expect(trigger.className).not.toContain("opacity-0");
    expect(trigger.className).not.toContain("group-hover/selectable-row");

    const menu = within(row as HTMLElement).getByTestId(
      "worktree-row-actions-menu",
    );
    expect(menu.className).toContain("w-max");
    expect(menu.className).toContain("14rem");
    expect(
      within(menu).getByRole("button", { name: "Manage script" }),
    ).not.toBeNull();
    expect(within(menu).getByTestId("worktree-row-copy-path")).not.toBeNull();
    const deleteButton = within(menu).getByRole("button", {
      name: "Delete worktree feat-clean",
    });
    expect(deleteButton.getAttribute("data-variant")).toBe("destructive");
  });

  it("copies the worktree path through the overflow menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      renderDefault();

      const row = screen
        .getByText("feat-clean")
        .closest('[data-testid="worktree-row"]');
      if (row === null) throw new Error("expected feat-clean row");
      const menu = within(row as HTMLElement).getByTestId(
        "worktree-row-actions-menu",
      );
      const copyButton = within(menu).getByTestId("worktree-row-copy-path");

      await act(async () => {
        fireEvent.click(copyButton);
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith("/wt/clean");
      expect(toastMock.messages).toContain("Copied worktree path");
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("shows an error toast when the clipboard copy fails", () => {
    // jsdom has no navigator.clipboard by default, so the copy attempt
    // synchronously fails - this is the everyday jsdom/test-env path.
    renderDefault();

    const row = screen
      .getByText("feat-clean")
      .closest('[data-testid="worktree-row"]');
    if (row === null) throw new Error("expected feat-clean row");
    const menu = within(row as HTMLElement).getByTestId(
      "worktree-row-actions-menu",
    );
    const copyButton = within(menu).getByTestId("worktree-row-copy-path");

    fireEvent.click(copyButton);

    expect(toastMock.messages).toContain("Couldn't copy path to clipboard.");
    expect(toastMock.messages).not.toContain("Copied worktree path");
  });

  it("saves reviewed scripts before a later delete starts", async () => {
    vi.useFakeTimers();
    renderDefault();

    const row = screen
      .getByText("feat-clean")
      .closest('[data-testid="worktree-row"]');
    if (row === null) throw new Error("expected feat-clean row");
    fireEvent.click(
      within(row as HTMLElement).getByRole("button", {
        name: "Manage script",
      }),
    );

    const dialog = screen.getByTestId("worktree-script-review-dialog");
    within(dialog).getByText("Manage setup and teardown scripts");
    within(dialog).getByText("Worktree path");
    within(dialog).getByText("/wt/clean");
    expect(
      within(dialog).getAllByRole("button", { name: "Close" }),
    ).toHaveLength(2);
    expect(
      within(dialog).queryByRole("button", { name: /delete/i }),
    ).toBeNull();
    screen.getByDisplayValue("bun install");
    const saveButton = within(dialog).getByRole("button", { name: "Save" });
    expect(saveButton.getAttribute("disabled")).not.toBeNull();

    const teardown = screen.getByLabelText("Teardown script (Default)");
    fireEvent.change(teardown, {
      target: { value: "bun run cleanup:reviewed" },
    });
    expect(saveButton.getAttribute("disabled")).toBeNull();
    fireEvent.click(saveButton);

    expect(saveButton.getAttribute("disabled")).not.toBeNull();
    expect(
      screen.getByTestId("worktree-script-review-dialog-save-spinner"),
    ).not.toBeNull();
    expect(streamMock.paths).toEqual([]);

    // The save now resolves on a microtask (not a fixed timer), then shows "Saved".
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(dialog)
        .getByRole("button", { name: "Saved" })
        .getAttribute("disabled"),
    ).not.toBeNull();

    // The close timer (kept) then auto-closes the dialog.
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(screen.queryByTestId("worktree-script-review-dialog")).toBeNull();

    confirmDelete("feat-clean");

    expect(streamMock.paths).toEqual(["/wt/clean"]);
    expect(streamMock.scriptsByPath.get("/wt/clean")).toEqual({
      setup: {
        default: "bun install",
        macos: null,
        windows: null,
        linux: null,
      },
      teardown: {
        default: "bun run cleanup:reviewed",
        macos: null,
        windows: null,
        linux: null,
      },
    });
  });

  it("selects visible deletable worktrees and starts bulk deletes in the background", () => {
    renderDefault();

    // No selection yet -> no action bar. The in-use row is selectable but
    // never pre-selected (select-all leaves it out).
    expect(screen.queryByTestId("worktrees-selection-action-bar")).toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-busy" })
        .getAttribute("aria-disabled"),
    ).toBe("false");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-clean" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-dirty" }),
    );

    expect(screen.getByText("2 selected")).not.toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-clean" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-dirty" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));

    // Aggregate-by-class confirmation names the dirty loss and the neutral
    // unverified caveat instead of a single stacked warning.
    screen.getByText("Delete 2 worktrees?");
    expectScrollableDialogLayout(
      screen.getByTestId("worktree-bulk-delete-dialog"),
    );
    screen.getByTestId("worktree-bulk-delete-dirty-loss");
    screen.getByText("1 not selected: 1 in use");
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(streamMock.paths).toEqual(["/wt/clean", "/wt/dirty"]);
    screen.getByText("Deleting worktrees");
    screen.getByText("0/2 deleted");
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      2,
    );
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-dirty" }),
    ).toBeNull();
  });

  it("sends one command for a cross-repo bulk delete while every selected row shows progress", () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const multiRepoWorktrees = [
      ...WORKTREES,
      entry({
        repoLabel: "acme/api",
        repoIdentifier: { owner: "acme", repo: "api" },
        worktreePath: "/wt/api-clean",
        branch: "feat-api-clean",
      }),
    ];
    renderList({
      hostId: "host-a",
      queryClient,
      worktrees: multiRepoWorktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-clean", "feat-dirty", "feat-api-clean"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    // Every selected target rides ONE command: the host schedules them (two at
    // a time, host-wide), so the renderer no longer meters the fan-out and no
    // longer decides which two go first.
    expect(streamMock.commandCount).toBe(1);
    expect(streamMock.paths).toEqual([
      "/wt/clean",
      "/wt/dirty",
      "/wt/api-clean",
    ]);
    screen.getByText("0/3 deleted");
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      3,
    );
    expect(screen.queryByText("Queued…")).toBeNull();
    expect(screen.getAllByText("Deleting…")).toHaveLength(3);
    expect(
      screen.queryByRole("button", {
        name: "Delete worktree feat-api-clean",
      }),
    ).toBeNull();

    act(() => {
      callbacksFor("/wt/clean").onComplete(true);
    });

    screen.getByText("1/3 deleted");
    expect(streamMock.commandCount).toBe(1);
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      3,
    );
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => {
      callbacksFor("/wt/dirty").onComplete(true);
    });
    screen.getByText("2/3 deleted");
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      3,
    );
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => {
      callbacksFor("/wt/api-clean").onComplete(true);
    });
    screen.getByText("3/3 deleted");
    expect(invalidateSpy).toHaveBeenCalledTimes(
      WORKTREE_BINDING_INVALIDATIONS.length + 2,
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-a", "worktree.listAllForHost"),
      refetchType: "active",
    });
  });

  it("fails every target non-modally when the command stream cannot start", () => {
    const multiRepoWorktrees = [
      ...WORKTREES,
      entry({
        repoLabel: "acme/api",
        repoIdentifier: { owner: "acme", repo: "api" },
        worktreePath: "/wt/api-clean",
        branch: "feat-api-clean",
      }),
      entry({
        repoLabel: "acme/web",
        repoIdentifier: { owner: "acme", repo: "web" },
        worktreePath: "/wt/web-clean",
        branch: "feat-web-clean",
      }),
    ];
    streamMock.throwForPaths.add("/wt/api-clean");
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: multiRepoWorktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows([
      "feat-clean",
      "feat-dirty",
      "feat-api-clean",
      "feat-web-clean",
    ]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    // The whole selection is one command, so a transport that cannot even be
    // opened fails all of it - and, being a batch, says so in the progress
    // strip rather than popping a modal over rows the user selected together.
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    screen.getByText("0/4 deleted, 4 failed");
  });

  it("names the decline in the progress strip when every failed target in a batch was declined for one reason", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "teardown_failed",
        undefined,
      );
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/dirty",
        false,
        "teardown_failed",
        undefined,
      );
    });

    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    // Two failures, so the sentence speaks of the worktrees, not "the worktree".
    screen.getByText(
      "0/2 deleted, 2 failed. The teardown script didn't finish successfully, so the worktrees were left in place - check the script and try again.",
    );
  });

  it("shows each backgrounded batch failure's own error tail beneath the progress strip, tied to its path", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "removal_failed",
        "fatal: cannot remove '/wt/clean': Directory not empty",
      );
      streamMock.commandCallbacks?.onTargetFailed(
        "/wt/dirty",
        "git worktree remove failed",
        {
          holders: undefined,
          code: undefined,
          inside: undefined,
          errorTail: "error: unable to unlink '/wt/dirty/file'",
        },
      );
    });

    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    const entries = screen.getAllByTestId("worktree-delete-batch-failure");
    expect(entries).toHaveLength(2);
    const byPath = (path: string): HTMLElement => {
      const entry = entries.find((candidate) =>
        candidate.textContent.includes(path),
      );
      if (entry === undefined) throw new Error(`no failure entry for ${path}`);
      return entry;
    };
    const clean = byPath("/wt/clean");
    expect(
      within(clean).getByTestId("worktree-delete-error-tail").textContent,
    ).toBe("fatal: cannot remove '/wt/clean': Directory not empty");
    const dirty = byPath("/wt/dirty");
    expect(
      within(dirty).getByTestId("worktree-delete-error-tail").textContent,
    ).toBe("error: unable to unlink '/wt/dirty/file'");
    expect(within(clean).queryByText(/dirty/)).toBeNull();
  });

  it("lists no batch failure entry for a failed target that has no error tail", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "removal_failed",
        undefined,
      );
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/dirty",
        true,
        undefined,
        undefined,
      );
    });
    expect(screen.queryByTestId("worktree-delete-error-tail")).toBeNull();
  });

  it("keeps the counts alone in the strip when a batch's failures have different reasons", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "teardown_failed",
        undefined,
      );
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/dirty",
        false,
        "removal_failed",
        undefined,
      );
    });

    screen.getByText("0/2 deleted, 2 failed");
  });

  it("keeps the counts alone when one failure was a named decline and the other was not", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "teardown_failed",
        undefined,
      );
      // A host that did not name a reason for this one.
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/dirty",
        false,
        undefined,
        undefined,
      );
    });

    // Exact match: no sentence may follow the counts.
    screen.getByText("0/2 deleted, 2 failed");
  });

  it("names the decline for a single failure even when other targets were deleted", () => {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    act(() => {
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        true,
        undefined,
        undefined,
      );
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/dirty",
        false,
        "removal_failed",
        undefined,
      );
    });

    screen.getByText(
      "1/2 deleted, 1 failed. The worktree couldn't be fully removed and part of it may still be on disk - refresh the list and try again, or check the folder.",
    );
  });

  it("settles targets whose frames were missed while disconnected when the aggregate arrives", () => {
    renderDefault();

    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    act(() => {
      callbacksFor("/wt/clean").onComplete(true);
    });
    screen.getByText("1/2 deleted");
    // Both rows still read as in-flight: the deleted one until the list drops
    // it, and `/wt/dirty` because it genuinely has not settled yet.
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      2,
    );

    // The socket dropped, `/wt/dirty` settled host-side while nobody was
    // listening, and the re-attached observer receives only the aggregate -
    // the host never replays per-target frames.
    act(() => {
      streamMock.commandCallbacks?.onCommandComplete({
        requestedCount: 2,
        deletedCount: 2,
        failedCount: 0,
      });
    });

    // The stranded row settles rather than spinning forever, and it settles
    // honestly: the client cannot know that target's outcome, so it points at
    // the refreshed list instead of inventing one. (The remaining spinner is
    // the confirmed-deleted row, which the refreshed list prunes.)
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      1,
    );
    screen.getByText("1/2 deleted, 1 failed");
  });

  it("invalidates when a replacement host closes the observe session once every target already settled", () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    renderList({
      hostId: "host-a",
      queryClient,
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    const command = streamMock.commandCallbacks;

    // A replacement host can close the reattached observer after it already
    // received both target frames, but before it receives the aggregate command
    // frame.
    act(() => {
      command?.onTargetComplete("/wt/clean", true, undefined, undefined);
      command?.onTargetComplete("/wt/dirty", true, undefined, undefined);
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => {
      command?.onConnectionStatus({
        status: "closed",
        reason: {
          kind: "fatalError",
          signInVerdict: null,
          details: STREAM_FATAL,
        },
        retryCause: null,
        continuity: null,
        startSent: true,
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-a", "worktree.listAllForHost"),
      refetchType: "active",
    });
  });

  it("keeps a background batch's total stable as the list drops already-deleted rows mid-batch, and prunes the whole group only once every member has settled", () => {
    const targets = [
      entry({ worktreePath: "/wt/x", branch: "feat-x" }),
      entry({ worktreePath: "/wt/y", branch: "feat-y" }),
      entry({ worktreePath: "/wt/z", branch: "feat-z" }),
    ];
    const queryClient = new QueryClient();
    const rendered = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: targets,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-x", "feat-y", "feat-z"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.commandCount).toBe(1);
    screen.getByText("0/3 deleted");

    // First target lands, and the host's next poll no longer lists it - the
    // real shape of a background delete succeeding while its siblings are
    // still running.
    act(() => {
      callbacksFor("/wt/x").onComplete(true);
    });
    rerenderWorktreeList(rendered, queryClient, [targets[1], targets[2]]);
    // The batch is still active for y/z: x's settled success must still
    // count toward the group's total instead of being dropped (and its
    // count lost) the moment it leaves the list.
    screen.getByText("1/3 deleted");

    act(() => {
      callbacksFor("/wt/y").onComplete(true);
    });
    rerenderWorktreeList(rendered, queryClient, [targets[2]]);
    screen.getByText("2/3 deleted");

    act(() => {
      callbacksFor("/wt/z").onComplete(true);
    });
    screen.getByText("3/3 deleted");

    // Only now - every member terminal and every path gone from the list -
    // does the whole-success group get pruned as one unit.
    rerenderWorktreeList(rendered, queryClient, []);
    expect(screen.queryByText("3/3 deleted")).toBeNull();
    expect(screen.queryByText("Worktrees deleted")).toBeNull();
  });

  it("keeps a mixed batch's success counted after the list refreshes and the panel remounts, until the batch is dismissed", () => {
    const targets = [
      entry({ worktreePath: "/wt/p", branch: "feat-p" }),
      entry({ worktreePath: "/wt/q", branch: "feat-q" }),
    ];
    const queryClient = new QueryClient();
    const rendered = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: targets,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-p", "feat-q"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    act(() => {
      callbacksFor("/wt/p").onComplete(true);
      callbacksFor("/wt/q").onFailed("delete failed", undefined, undefined);
    });
    screen.getByText("1/2 deleted, 1 failed");

    // The host's next poll drops the successfully-deleted row; the failed
    // one (still on disk) stays listed. A mixed group is never auto-pruned,
    // so the success must still be counted.
    rerenderWorktreeList(rendered, queryClient, [targets[1]]);
    screen.getByText("1/2 deleted, 1 failed");

    // Settings closes/reopens (or the section switches): the panel unmounts
    // and remounts against the same host. The quiescent-success sweep that
    // runs on unmount must not drop the success out of a mixed group either.
    rendered.unmount();
    const remounted = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: [targets[1]],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    screen.getByText("1/2 deleted, 1 failed");

    fireEvent.click(screen.getByTestId("worktree-delete-progress-dismiss"));
    expect(screen.queryByText(/\d+\/\d+ deleted/)).toBeNull();
    remounted.unmount();
  });

  it("scopes list-refresh pruning and quiescent-success pruning to the host that owns the run", () => {
    const openStreamTransport = () => () => stubOpenStreamTransport();
    const hostATarget = entry({
      worktreePath: "/wt/host-a-1",
      branch: "feat-host-a-1",
    });
    const hostBTarget = entry({
      worktreePath: "/wt/host-b-1",
      branch: "feat-host-b-1",
    });

    const hostA = renderHook(() =>
      useWorktreeDeleteRun("host-a", openStreamTransport, vi.fn()),
    );
    const hostB = renderHook(() =>
      useWorktreeDeleteRun("host-b", openStreamTransport, vi.fn()),
    );

    act(() => {
      hostA.result.current.startBatchBackgrounded([hostATarget], new Map());
    });
    act(() => {
      hostB.result.current.startBatchBackgrounded([hostBTarget], new Map());
    });
    act(() => {
      callbacksFor("/wt/host-a-1").onComplete(true);
      callbacksFor("/wt/host-b-1").onComplete(true);
    });

    // host-a's own list refresh (its worktree is gone) must not touch
    // host-b's settled success.
    act(() => {
      hostA.result.current.clearCompletedDeletedMissingFromList(new Set());
    });
    const afterListRefresh = summarizeWorktreeDeleteRuns(
      hostB.result.current.runs,
    );
    expect(afterListRefresh.total).toBe(1);
    expect(afterListRefresh.deleted).toBe(1);
    expect(afterListRefresh.failed).toBe(0);

    // Ditto for the quiescent-success sweep that runs when a host's
    // Worktrees view unmounts.
    act(() => {
      clearSettledWorktreeDeleteSuccessesForHostIfQuiescent("host-a");
    });
    const afterQuiescentSweep = summarizeWorktreeDeleteRuns(
      hostB.result.current.runs,
    );
    expect(afterQuiescentSweep.total).toBe(1);
    expect(afterQuiescentSweep.deleted).toBe(1);
    expect(afterQuiescentSweep.failed).toBe(0);
  });

  it("shows a plain confirm for a clean worktree", () => {
    renderDefault();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-clean" }),
    );
    screen.getByText("Delete worktree?");
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete worktree",
    );
  });

  it.each(["single", "batch", "force"])(
    "withdraws the %s delete prompt on demotion and keeps it closed on restoration",
    (kind) => {
      const queryClient = new QueryClient();
      const list = defaultWorktreesList(testToolbarProps());
      const tree = (role: ConfigurationRole) => (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
              {list}
            </ConfigurationSourceContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>
      );
      const view = render(tree("editor"));
      if (kind === "batch") {
        selectRows(["feat-clean", "feat-dirty"]);
        fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
        screen.getByText("Delete 2 worktrees?");
      } else if (kind === "force") {
        confirmDelete("feat-clean");
        act(() => {
          callbacksFor("/wt/clean").onFailed(
            "Worktree is in use",
            BUSY_HOLDERS,
            "WORKTREE_BUSY",
          );
        });
        screen.getByTestId("teardown-force-delete-confirm");
      } else {
        fireEvent.click(
          screen.getByRole("button", { name: "Delete worktree feat-clean" }),
        );
        screen.getByText("Delete worktree?");
      }

      view.rerender(tree("viewer"));
      expect(screen.queryByRole("dialog")).toBeNull();
      view.rerender(tree("editor"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(streamMock.commandCount).toBe(kind === "force" ? 1 : 0);
    },
  );

  it("requires an extra discard confirm naming the change count when dirty", () => {
    renderDefault();
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-dirty" }),
    );
    screen.getByText("Discard 3 uncommitted changes?");
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete and discard",
    );
    screen.getByText(/3 uncommitted changes that will be permanently lost/i);
  });

  it("opens the progress modal and drives the delete stream on confirm", () => {
    renderDefault();
    confirmDelete("feat-clean");
    // The confirm started the stream for the chosen worktree.
    expect(streamMock.paths).toEqual(["/wt/clean"]);
    screen.getByTestId("worktree-delete-progress-modal");

    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
      streamMock.callbacks?.onOutput("stdout", "tearing down\n");
      streamMock.callbacks?.onPhase("remove");
      streamMock.callbacks?.onComplete(true);
    });
    // Success copy on a clean removal.
    screen.getByText("Worktree deleted");
    expect(streamMock.closeCount).toBe(1);
  });

  it("shows only the scoped modal (not the row) while a delete runs in the foreground", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
    });
    screen.getByTestId("worktree-delete-progress-modal");
    expect(screen.queryByTestId("worktree-row-deleting-spinner")).toBeNull();
    screen.getByRole("button", { name: "Delete worktree feat-clean" });
  });

  it("shows an error in the modal when the host reports deleted: false", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(false);
      streamMock.callbacks?.onComplete(false);
    });
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "Couldn't remove the worktree",
    );
  });

  it("names why the host declined to delete a worktree it does not manage", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", false);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "not_managed",
        undefined,
      );
    });
    const message = screen.getByTestId("worktree-delete-error").textContent;
    expect(message).toContain("isn't a worktree");
    expect(message).not.toMatch(/delete it yourself/i);
    expect(message).not.toContain("may still be in use");
  });

  it("names a failed teardown script when the host declined for that reason", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", true);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "teardown_failed",
        undefined,
      );
    });
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "teardown script",
    );
  });

  it("names a removal that left files behind when the host declined for that reason", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", false);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "removal_failed",
        undefined,
      );
    });
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "on disk",
    );
  });

  it("shows the error tail of a failed removal in a plain pre beside the decline sentence", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", false);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "removal_failed",
        "fatal: cannot remove '/wt/clean': <b>Directory not empty</b>",
      );
    });
    const tail = screen.getByTestId("worktree-delete-error-tail");
    expect(tail.tagName).toBe("PRE");
    // Plain text: markup in git output is shown, never interpreted.
    expect(tail.textContent).toBe(
      "fatal: cannot remove '/wt/clean': <b>Directory not empty</b>",
    );
    expect(tail.querySelector("b")).toBeNull();
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "on disk",
    );
  });

  it("shows the error tail of a failed target frame in the modal", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetFailed(
        "/wt/clean",
        "git worktree remove failed",
        {
          holders: undefined,
          code: undefined,
          inside: undefined,
          errorTail: "error: unable to unlink '/wt/clean/file'",
        },
      );
    });
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "git worktree remove failed",
    );
    expect(screen.getByTestId("worktree-delete-error-tail").textContent).toBe(
      "error: unable to unlink '/wt/clean/file'",
    );
  });

  it("renders no error tail when the host sent none", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", false);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        false,
        "removal_failed",
        undefined,
      );
    });
    screen.getByTestId("worktree-delete-error");
    expect(screen.queryByTestId("worktree-delete-error-tail")).toBeNull();
  });

  it("does not render an error tail on a successful deletion", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.commandCallbacks?.onTargetStarted("/wt/clean", false);
      streamMock.commandCallbacks?.onTargetComplete(
        "/wt/clean",
        true,
        undefined,
        "warning: stray stderr from a successful removal",
      );
    });
    screen.getByText("Worktree deleted");
    expect(screen.queryByTestId("worktree-delete-error-tail")).toBeNull();
  });

  it("shows the failure reason in the modal on a failed frame", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onFailed(
        "Worktree /wt/clean is in use by an active agent session",
        undefined,
        undefined,
      );
    });
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "in use by an active agent session",
    );
    expect(streamMock.closeCount).toBe(1);
  });

  function reportBusy(path: string): void {
    act(() => {
      callbacksFor(path).onFailed(
        "Worktree is in use",
        BUSY_HOLDERS,
        "WORKTREE_BUSY",
      );
    });
  }

  function pressDirty(second: string): HTMLElement {
    renderDefault();
    selectRows(["feat-clean", "feat-dirty", "feat-busy"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    reportBusy("/wt/dirty");
    reportBusy(second);
    const question = screen.getByRole("dialog", {
      name: "Delete worktree feat-dirty?",
    });
    const stop = within(question).getByRole("button", {
      name: "Stop all & delete",
    });
    fireEvent.pointerDown(stop);
    return stop;
  }

  it("drops a press when a new delete replaces the offer for the same path", () => {
    const sameHost = renderHook(() =>
      useWorktreeDeleteRun(
        "host-a",
        () => () => stubOpenStreamTransport(),
        vi.fn(),
      ),
    );
    renderDefault();
    confirmDelete("feat-clean");
    reportBusy("/wt/clean");
    const pressed = screen.getByRole("button", { name: "Stop all & delete" });
    fireEvent.pointerDown(pressed);
    const target = entry({ worktreePath: "/wt/clean", branch: "feat-clean" });
    act(() => {
      sameHost.result.current.start(target, null, NO_WORKTREE_DELETE_CONSENT);
      callbacksFor("/wt/clean").onFailed(
        "In use again",
        BUSY_HOLDERS,
        "WORKTREE_BUSY",
      );
    });
    screen.getByRole("dialog", { name: "Delete worktree feat-clean?" });
    fireEvent.pointerUp(pressed);
    fireEvent.click(pressed);
    expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(false);
  });

  it.each(["busy", "unreachable", "declined"])(
    "keeps Stop all & delete on the pressed worktree when another computer reports %s",
    (outcome) => {
      const other = renderHook(() =>
        useWorktreeDeleteRun(
          "host-b",
          () => () => stubOpenStreamTransport(),
          vi.fn(),
        ),
      );
      const target = entry({ worktreePath: "/wt/other", branch: "other" });
      act(() =>
        other.result.current.start(target, null, NO_WORKTREE_DELETE_CONSENT),
      );
      act(() => other.result.current.background());

      const stop = pressDirty("/wt/clean");
      if (outcome === "busy") reportBusy("/wt/other");
      else if (outcome === "declined")
        act(() => callbacksFor("/wt/other").onComplete(false));
      else
        act(() =>
          callbacksFor("/wt/other").onFailed(
            "Unreachable",
            undefined,
            undefined,
          ),
        );
      fireEvent.pointerUp(stop);
      fireEvent.click(stop);

      expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(false);
      expect(streamMock.stopOwnersByPath.get("/wt/dirty")).toBe(true);
      expect(other.result.current.target).toBe(target);
    },
  );

  it("keeps each busy worktree question in place until answered and forces only the chosen one", () => {
    const pressed = pressDirty("/wt/busy");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.pointerUp(pressed);
    fireEvent.click(pressed);
    expect(streamMock.commandCount).toBe(1);

    screen.getByRole("dialog", { name: "Delete worktree feat-busy?" });
    reportBusy("/wt/clean");
    screen.getByRole("dialog", { name: "Delete worktree feat-busy?" });
    fireEvent.click(screen.getByRole("button", { name: "Stop all & delete" }));
    expect(streamMock.stopOwnersByPath).toEqual(
      new Map([
        ["/wt/dirty", false],
        ["/wt/busy", true],
        ["/wt/clean", false],
      ]),
    );
    act(() => callbacksFor("/wt/busy").onComplete(true));
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    screen.getByRole("dialog", { name: "Delete worktree feat-clean?" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/\d+\/\d+ deleted/)).toBeNull();
    expect(screen.queryByTestId("worktree-row-deleting-spinner")).toBeNull();
  });

  it("opens the force-delete dialog on a typed busy refusal and retries with stopOwners", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onFailed(
        "Worktree is in use",
        BUSY_HOLDERS,
        "WORKTREE_BUSY",
      );
    });
    expect(screen.queryByTestId("worktree-delete-error")).toBeNull();
    screen.getByRole("dialog", { name: "Delete worktree feat-clean?" });
    screen.getByText(
      "Anything working in this worktree when the delete runs will be stopped.",
    );
    expect(
      screen.getByTestId("teardown-disclosure-working").textContent,
    ).toContain(
      "Terminal agent “Claude Code agent polite-ocelot” is working — will be stopped",
    );
    expect(screen.getByTestId("teardown-disclosure").textContent).not.toMatch(
      /\bbusy\b/i,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop all & delete" }));
    expect(streamMock.commandCount).toBe(2);
    expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(true);
  });

  // The remote carrier reports `open` only with the host's first frame, so a
  // command can be sent and closed with no `open` at all.
  it("reports a batch command closed after its start was sent as unconfirmed, never re-sending it", () => {
    renderDefault();
    confirmDelete("feat-clean");

    act(() => {
      streamMock.commandCallbacks?.onConnectionStatus({
        status: "closed",
        reason: {
          kind: "fatalError",
          signInVerdict: null,
          details: STREAM_FATAL,
        },
        retryCause: null,
        continuity: null,
        startSent: true,
      });
    });

    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "Lost connection to the host before this delete was confirmed.",
    );
    expect(streamMock.commandCount).toBe(1);
  });

  it("reports a batch command closed before its start was sent as a lost connection", () => {
    renderDefault();
    confirmDelete("feat-clean");

    act(() => {
      streamMock.commandCallbacks?.onConnectionStatus({
        status: "closed",
        reason: {
          kind: "fatalError",
          signInVerdict: null,
          details: STREAM_FATAL,
        },
        retryCause: null,
        continuity: null,
        startSent: false,
      });
    });

    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "Lost connection to the host before the delete finished.",
    );
  });

  it("shows the host's reason in the modal when a busy refusal has no holders", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onFailed(
        "Worktree /wt/clean is in use by an active agent session",
        undefined,
        undefined,
      );
    });
    expect(
      screen.queryByRole("dialog", { name: "Delete worktree feat-clean?" }),
    ).toBeNull();
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "in use by an active agent session",
    );
  });

  it("leaves the worktree untouched when the force-delete dialog is cancelled", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onFailed(
        "Worktree is in use",
        BUSY_HOLDERS,
        "WORKTREE_BUSY",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Delete worktree feat-clean?" }),
    ).toBeNull();
    expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(false);
    screen.getByRole("button", { name: "Delete worktree feat-clean" });
  });

  it("invalidates the host captured at delete start, even after a host swap mid-flight", () => {
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const rendered = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    confirmDelete("feat-clean");

    // The selector swaps to host-b while the host-a delete is still in
    // flight; the list re-renders with the new host id.
    rendered.rerender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-b"
            worktrees={WORKTREES}
            enrichedByPath={fullyEnriched(WORKTREES)}
            erroredPaths={new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    act(() => {
      streamMock.callbacks?.onComplete(true);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-a", "worktree.listAllForHost"),
      refetchType: "active",
    });
    for (const method of WORKTREE_BINDING_INVALIDATIONS) {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.methodScope("host-a", method),
        refetchType: "all",
      });
    }
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-b", "worktree.listAllForHost"),
      refetchType: "active",
    });
  });

  it("backgrounds a running delete: hides the panel and marks the row as deleting", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
    });

    // While running, the action backgrounds the delete.
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    // The panel is gone but the delete keeps running (the stream stays open).
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    expect(streamMock.closeCount).toBe(0);
    // The worktree's row carries the in-progress treatment and is no longer
    // selectable for deletion.
    expect(screen.getByTestId("worktree-row-deleting-spinner")).not.toBeNull();
    screen.getByText("Deleting…");
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
  });

  it("remembers a backgrounded delete after the list unmounts and remounts", () => {
    const rendered = renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    rendered.unmount();
    expect(streamMock.closeCount).toBe(0);

    renderDefault();

    expect(screen.getByTestId("worktree-row-deleting-spinner")).not.toBeNull();
    screen.getByText("Deleting…");
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
  });

  it("backgrounds a foreground delete when the list unmounts", () => {
    const rendered = renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    confirmDelete("feat-clean");
    act(() => {
      callbacksFor("/wt/clean").onStarted(true);
      callbacksFor("/wt/clean").onPhase("teardown");
    });

    rendered.unmount();
    expect(streamMock.closeCount).toBe(0);

    renderDefault();

    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    screen.getByText("0/1 deleted");
    expect(screen.getByTestId("worktree-row-deleting-spinner")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
  });

  it("keeps every backgrounded delete row locked when another delete starts", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      callbacksFor("/wt/clean").onStarted(true);
      callbacksFor("/wt/clean").onPhase("teardown");
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    confirmDelete("feat-dirty");

    expect(streamMock.paths).toEqual(["/wt/clean", "/wt/dirty"]);
    expect(screen.getByTestId("worktree-row-deleting-spinner")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    screen.getByTestId("worktree-delete-progress-modal");

    act(() => {
      callbacksFor("/wt/dirty").onStarted(false);
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      2,
    );
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-dirty" }),
    ).toBeNull();

    act(() => {
      callbacksFor("/wt/clean").onComplete(true);
    });

    expect(screen.getAllByTestId("worktree-row-deleting-spinner")).toHaveLength(
      2,
    );
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-dirty" }),
    ).toBeNull();
  });

  it("keeps a completed background delete locked until the refreshed list drops it", () => {
    const queryClient = new QueryClient();
    const rendered = renderList({
      hostId: "host-a",
      queryClient,
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(false);
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    act(() => {
      streamMock.callbacks?.onComplete(true);
    });

    // The stale row is still in the list, so keep it locked as deleting instead
    // of briefly restoring the normal delete affordance.
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    expect(screen.getByTestId("worktree-row-deleting-spinner")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-clean" }),
    ).toBeNull();
    expect(streamMock.closeCount).toBe(1);

    rendered.rerender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={WORKTREES.filter(
              (worktree) => worktree.worktreePath !== "/wt/clean",
            )}
            enrichedByPath={fullyEnriched(
              WORKTREES.filter(
                (worktree) => worktree.worktreePath !== "/wt/clean",
              ),
            )}
            erroredPaths={new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByText("feat-clean")).toBeNull();
    expect(screen.queryByTestId("worktree-row-deleting-spinner")).toBeNull();
  });

  it("re-surfaces the panel with the error when a backgrounded delete fails", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(false);
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();

    act(() => {
      streamMock.callbacks?.onFailed(
        "Worktree /wt/clean is busy",
        undefined,
        undefined,
      );
    });

    // The failure brings the panel back so the error is visible.
    screen.getByTestId("worktree-delete-progress-modal");
    expect(screen.getByTestId("worktree-delete-error").textContent).toContain(
      "is busy",
    );
  });

  it("closes a completed foreground delete instead of backgrounding it", () => {
    renderDefault();
    confirmDelete("feat-clean");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onComplete(true);
    });
    // Terminal success: the modal now offers an explicit Close.
    screen.getByText("Worktree deleted");

    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    // Close fully dismisses the finished delete - it must NOT background it
    // (which would leave a deleting row and fire a spurious progress strip).
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    expect(screen.queryByTestId("worktree-row-deleting-spinner")).toBeNull();
    expect(screen.queryByText("1/1 deleted")).toBeNull();
    screen.getByRole("button", { name: "Delete worktree feat-clean" });
  });

  it("surfaces a batch failure in the strip without a modal, and Dismiss clears it", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: WORKTREES,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-clean", "feat-dirty"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(streamMock.paths).toEqual(["/wt/clean", "/wt/dirty"]);
    act(() => {
      callbacksFor("/wt/clean").onComplete(true);
      callbacksFor("/wt/dirty").onFailed(
        "Worktree /wt/dirty is busy",
        undefined,
        undefined,
      );
    });

    // A batch failure must not pop a modal; it shows in the strip with a count.
    expect(screen.queryByTestId("worktree-delete-progress-modal")).toBeNull();
    screen.getByText("Some worktrees couldn't be deleted");
    screen.getByText("1/2 deleted, 1 failed");

    fireEvent.click(screen.getByTestId("worktree-delete-progress-dismiss"));
    expect(screen.queryByText("1/2 deleted, 1 failed")).toBeNull();
    expect(screen.queryByTestId("worktree-delete-progress-dismiss")).toBeNull();
  });
  describe("a worktree with another one inside", () => {
    const INNER: WorktreeInside = {
      path: "/wt/clean/.claude/worktrees/fix-tax",
      knownToGit: true,
      locked: false,
      commitsStay: true,
      uncommittedFiles: 0,
      mayLose: false,
    };
    const LOSSY: WorktreeInside = {
      path: "/wt/clean/.claude/worktrees/lossy",
      knownToGit: true,
      locked: true,
      commitsStay: false,
      uncommittedFiles: 2,
      mayLose: true,
    };
    const QUESTION = "Delete worktree feat-clean and the one inside it?";

    beforeEach(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "viewer" },
      });
    });
    afterEach(() => {
      useBotRulesListStore.setState({ skipped: {} });
      useAuthStore.setState({ contextMetadata: null });
    });

    const NOTHING_BEGUN = { agentsStopped: false, teardownRan: false };

    function refuseInside(
      worktrees: WorktreeInside[],
      begun: typeof NOTHING_BEGUN,
    ): void {
      act(() => {
        callbacksFor("/wt/clean").onInside({ worktrees, ...begun });
      });
    }

    function deleteClean(): void {
      renderDefault();
      confirmDelete("feat-clean");
    }

    const sentAllowInside = () => streamMock.allowInsideByPath.get("/wt/clean");

    it.each([
      "Delete both",
      "Delete both and always allow",
      "Stop all & delete",
    ])("%s leaves unedited scripts for the host to read", (button) => {
      deleteClean();
      expect(streamMock.scriptsByPath.get("/wt/clean")).toBeNull();
      answerDeleteQuestion(button);
      expect(streamMock.scriptsByPath.get("/wt/clean")).toBeNull();
    });

    function answerDeleteQuestion(button: string): void {
      if (button === "Stop all & delete") {
        act(() => {
          callbacksFor("/wt/clean").onFailed(
            "Worktree is in use",
            BUSY_HOLDERS,
            "WORKTREE_BUSY",
          );
        });
      } else {
        refuseInside([INNER], NOTHING_BEGUN);
      }
      fireEvent.click(screen.getByRole("button", { name: button }));
      expect(streamMock.commandCount).toBe(2);
    }

    it.each([
      "Delete both",
      "Delete both and always allow",
      "Stop all & delete",
    ])("%s keeps scripts edited in the review window", async (button) => {
      vi.useFakeTimers();
      renderDefault();
      const row = screen
        .getByText("feat-clean")
        .closest('[data-testid="worktree-row"]');
      if (!(row instanceof HTMLElement)) throw new Error("Missing clean row");
      fireEvent.click(
        within(row).getByRole("button", { name: "Manage script" }),
      );
      const dialog = within(
        screen.getByTestId("worktree-script-review-dialog"),
      );
      fireEvent.change(dialog.getByLabelText("Teardown script (Default)"), {
        target: { value: "bun run cleanup:reviewed" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(650);
      });
      confirmDelete("feat-clean");
      const reviewed = streamMock.scriptsByPath.get("/wt/clean");
      expect(reviewed?.teardown.default).toBe("bun run cleanup:reviewed");
      answerDeleteQuestion(button);
      expect(streamMock.scriptsByPath.get("/wt/clean")).toEqual(reviewed);
    });

    it("names each worktree inside and what would be lost with it", () => {
      deleteClean();
      refuseInside(
        [
          INNER,
          LOSSY,
          { ...INNER, path: "/wt/clean/gone", knownToGit: false },
          { ...INNER, path: "/wt/clean/uncounted", uncommittedFiles: null },
        ],
        NOTHING_BEGUN,
      );

      const question = screen.getByRole("dialog", {
        name: "Delete worktree feat-clean and the 4 inside it?",
      });
      expect(
        within(question)
          .getAllByRole("listitem")
          .map((item) => Array.from(item.children, (line) => line.textContent)),
      ).toEqual([
        [INNER.path, "No uncommitted files. Its branch stays."],
        [
          LOSSY.path,
          "2 uncommitted files will be lost.",
          "Commits that exist only here will be lost.",
          "It is locked.",
        ],
        [
          "/wt/clean/gone",
          "Git no longer knows this worktree. All its files will be lost.",
        ],
        [
          "/wt/clean/uncounted",
          "Its uncommitted files couldn't be counted. They will be lost.",
        ],
      ]);
      within(question).getByRole("button", { name: "Delete all 5" });
      expect(screen.queryByTestId("worktree-delete-error")).toBeNull();
    });

    it.each([
      { press: "Cancel", sent: [], commands: 1, stops: false },
      {
        press: "Delete both",
        sent: [{ path: INNER.path, mayLose: false }],
        commands: 2,
        stops: false,
      },
      {
        press: "Delete both and always allow",
        sent: [{ path: INNER.path, mayLose: true }],
        commands: 2,
        stops: true,
      },
    ])(
      "$press sends what it says, and turns the question off: $stops",
      ({ press, sent, commands, stops }) => {
        deleteClean();
        refuseInside([INNER], NOTHING_BEGUN);

        fireEvent.click(screen.getByRole("button", { name: press }));

        expect(streamMock.commandCount).toBe(commands);
        expect(sentAllowInside()).toEqual(sent);
        expect(botConfirmSkipped("viewer", "inner-worktrees")).toBe(stops);
        expect(screen.queryByRole("dialog", { name: QUESTION })).toBeNull();
      },
    );

    it("keeps the yes to stopping agents on the resend after the second question", () => {
      deleteClean();
      act(() => {
        callbacksFor("/wt/clean").onFailed(
          "Worktree is in use",
          BUSY_HOLDERS,
          "WORKTREE_BUSY",
        );
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Stop all & delete" }),
      );
      refuseInside([INNER], NOTHING_BEGUN);
      fireEvent.click(screen.getByRole("button", { name: "Delete both" }));

      expect(streamMock.commandCount).toBe(3);
      expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(true);
      expect(sentAllowInside()).toEqual([{ path: INNER.path, mayLose: false }]);
    });

    it.each([
      {
        stopped: false,
        ran: true,
        said: "Another worktree is inside this one, so it is deleted too. Its teardown script has already run.",
      },
      {
        stopped: true,
        ran: false,
        said: "Another worktree is inside this one, so it is deleted too. What was working in this worktree was stopped.",
      },
    ])(
      "says what was already done: agents stopped $stopped, script ran $ran",
      ({ stopped, ran, said }) => {
        deleteClean();

        refuseInside([INNER], { agentsStopped: stopped, teardownRan: ran });

        screen.getByText(said);
      },
    );

    it("resends by itself once per press when always allowed, also when work would be lost", () => {
      setBotConfirmSkipped("viewer", "inner-worktrees", true);
      deleteClean();

      refuseInside([INNER, LOSSY], NOTHING_BEGUN);

      expect(screen.queryByRole("dialog", { name: /inside it/ })).toBeNull();
      expect(streamMock.commandCount).toBe(2);
      expect(sentAllowInside()).toEqual([
        { path: INNER.path, mayLose: true },
        { path: LOSSY.path, mayLose: true },
      ]);

      refuseInside([{ ...INNER, path: "/wt/clean/new" }], {
        agentsStopped: true,
        teardownRan: true,
      });

      expect(streamMock.commandCount).toBe(2);
      expect(screen.queryByRole("dialog", { name: /inside it/ })).toBeNull();
      expect(screen.getByTestId("worktree-delete-error").textContent).toBe(
        "Nothing was deleted, because a new worktree appeared inside this one. What was working in this worktree was stopped. Its teardown script has already run. Delete it again to remove them all.",
      );
    });

    it("still asks about working agents first when always allowed", () => {
      setBotConfirmSkipped("viewer", "inner-worktrees", true);
      deleteClean();
      act(() => {
        callbacksFor("/wt/clean").onFailed(
          "Worktree is in use",
          BUSY_HOLDERS,
          "WORKTREE_BUSY",
        );
      });
      screen.getByRole("dialog", { name: "Delete worktree feat-clean?" });
      expect(streamMock.commandCount).toBe(1);

      fireEvent.click(
        screen.getByRole("button", { name: "Stop all & delete" }),
      );
      refuseInside([INNER], NOTHING_BEGUN);

      expect(streamMock.commandCount).toBe(3);
      expect(streamMock.stopOwnersByPath.get("/wt/clean")).toBe(true);
      expect(sentAllowInside()).toEqual([{ path: INNER.path, mayLose: true }]);
    });

    it.each([
      {
        choice: "another person turned it off",
        arrange: () => {
          setBotConfirmSkipped("someone-else", "inner-worktrees", true);
        },
      },
      {
        choice: "the person turned it on again",
        arrange: () => {
          setBotConfirmSkipped("viewer", "inner-worktrees", true);
          setBotConfirmSkipped("viewer", "inner-worktrees", false);
        },
      },
      {
        choice: "nobody is signed in",
        arrange: () => {
          setBotConfirmSkipped("viewer", "inner-worktrees", true);
          useAuthStore.setState({ contextMetadata: null });
        },
      },
    ])("asks when $choice", ({ arrange }) => {
      arrange();
      deleteClean();

      refuseInside([INNER], NOTHING_BEGUN);

      screen.getByRole("dialog", { name: QUESTION });
      expect(streamMock.commandCount).toBe(1);
    });

    describe("after the sign-in of the press ended", () => {
      let signIn: RealSignInBinding | null = null;

      afterEach(() => {
        runtimeMock.binding = null;
        signIn?.dispose();
        signIn = null;
        vi.unstubAllGlobals();
      });

      it.each([
        { then: "the person signs out", alwaysAllow: ["user-a"] },
        { then: "another person signs in", alwaysAllow: [] },
        {
          then: "someone who always allows signs in",
          alwaysAllow: ["user-b"],
        },
      ])(
        "resends and asks nothing when $then",
        async ({ then, alwaysAllow }) => {
          signIn = await createRealSignInBinding();
          runtimeMock.binding = signIn.binding;
          for (const user of alwaysAllow) {
            setBotConfirmSkipped(user, "inner-worktrees", true);
          }
          deleteClean();

          const current = signIn;
          await act(async () => {
            if (then === "the person signs out") await current.auth.signOut();
            else await current.switchTo("user-b");
          });
          refuseInside([INNER], NOTHING_BEGUN);

          expect(streamMock.commandCount).toBe(1);
          expect(
            screen.queryByRole("dialog", { name: /inside it/ }),
          ).toBeNull();
          expect(screen.getByTestId("worktree-delete-error").textContent).toBe(
            "Nothing was deleted, because you signed out before this delete finished.",
          );
        },
      );
    });

    it.each([
      {
        inside: [INNER],
        press: "Delete both",
        said: "feat-clean and the worktree inside it were removed:",
      },
      {
        inside: [INNER, LOSSY, { ...INNER, path: "/wt/clean/third" }],
        press: "Delete all 4",
        said: "feat-clean and the 3 worktrees inside it were removed:",
      },
    ])("lists what went along once done: $said", ({ inside, press, said }) => {
      deleteClean();
      refuseInside(inside, NOTHING_BEGUN);
      fireEvent.click(screen.getByRole("button", { name: press }));

      act(() => callbacksFor("/wt/clean").onComplete(true));

      screen.getByText("Worktrees deleted");
      screen.getByText(said);
      for (const { path } of inside) screen.getByText(path);
    });

    it("names what went along in the line of a delete run in the background", () => {
      deleteClean();
      refuseInside([INNER], NOTHING_BEGUN);
      fireEvent.click(screen.getByRole("button", { name: "Delete both" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Run in background" }),
      );

      act(() => callbacksFor("/wt/clean").onComplete(true));

      screen.getByText("1/1 deleted, plus the one inside: fix-tax");
    });
  });
});

describe("WorktreesList confirm-time re-check", () => {
  afterEach(() => {
    cleanup();
    __resetWorktreeDeleteRunForTests();
    streamMock.paths = [];
    streamMock.callbacksByPath.clear();
    toastMock.messages = [];
  });

  function merged(path: string, branch: string): WorktreeHostEntryV16 {
    return entry({
      worktreePath: path,
      branch,
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
  }

  function renderWith(
    queryClient: QueryClient,
    worktrees: readonly WorktreeHostEntryV16[],
  ) {
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={worktrees}
            enrichedByPath={fullyEnriched(worktrees)}
            erroredPaths={new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  it("drops a swept row that disappeared from the freshest snapshot, updates the dialog, and names the drop", () => {
    const queryClient = new QueryClient();
    const clean = [
      merged("/wt/a", "feat-a"),
      merged("/wt/b", "feat-b"),
      merged("/wt/c", "feat-c"),
    ];
    const rendered = render(renderWith(queryClient, clean));

    // Global select-all picks all three (all selectable) rows.
    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    screen.getByText("Delete 3 worktrees?");

    // A background refresh finds /wt/c already removed while the dialog is
    // open, so it drops out of the confirmation.
    rendered.rerender(
      renderWith(queryClient, [
        merged("/wt/a", "feat-a"),
        merged("/wt/b", "feat-b"),
      ]),
    );

    // The dialog copy re-resolves to the freshest snapshot: only 2 remain.
    screen.getByText("Delete 2 worktrees?");

    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(streamMock.paths).toEqual(["/wt/a", "/wt/b"]);
    expect(toastMock.messages.join("\n")).toContain("became ineligible");
  });

  it("filter → Landed then select-all picks only the Landed rows (fast path)", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/merged", "feat-merged"),
        entry({
          worktreePath: "/wt/unref",
          branch: "feat-unref",
          branchStatus: null,
        }),
      ]),
    );

    // Both rows visible initially; select-all would take both.
    screen.getByRole("button", { name: "Delete worktree feat-unref" });
    // Narrow to the Landed tier via the standard status filter.
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-unref" }),
    ).toBeNull();

    // Standard select-all now acts only on the visible (Landed) row.
    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    expect(screen.getByText("1 selected")).not.toBeNull();
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/merged"]);
  });

  it("inactivity filter shows only old enough rows, and select-all deletes just those", () => {
    const daysAgo = (days: number): number =>
      Date.now() - days * 24 * 60 * 60 * 1_000;
    render(
      renderWith(new QueryClient(), [
        { ...merged("/wt/old", "feat-old"), lastActivityAt: daysAgo(40) },
        { ...merged("/wt/recent", "feat-recent"), lastActivityAt: daysAgo(2) },
        merged("/wt/unknown", "feat-unknown"),
      ]),
    );
    const visible = (): string[] =>
      ["feat-old", "feat-recent", "feat-unknown"].filter(
        (branch) =>
          screen.queryByRole("button", {
            name: `Delete worktree ${branch}`,
          }) !== null,
      );
    const chooseThirtyDays = (): void => {
      fireEvent.click(
        within(screen.getByTestId("worktrees-inactive-popover")).getByRole(
          "button",
          { name: "30 days" },
        ),
      );
    };

    const customDays = (): HTMLElement =>
      screen.getByRole("textbox", { name: "Custom inactivity days" });
    const refuseNumber = (): void => {
      fireEvent.change(customDays(), { target: { value: "400" } });
      fireEvent.blur(customDays());
      expect(customDays().getAttribute("aria-invalid")).toBe("true");
    };
    const expectEmptyField = (): void => {
      expect(customDays().getAttribute("aria-invalid")).toBe("false");
      expect(customDays().getAttribute("value")).toBe("");
    };

    fireEvent.click(screen.getByTestId("worktrees-inactive-trigger"));
    // Clearing drops a refused number, with a threshold set or without one.
    refuseNumber();
    fireEvent.click(screen.getByTestId("worktrees-inactive-clear"));
    expectEmptyField();

    chooseThirtyDays();
    expect(visible()).toEqual(["feat-old"]);

    refuseNumber();
    fireEvent.click(screen.getByTestId("worktrees-inactive-clear"));
    expect(visible()).toEqual(["feat-old", "feat-recent", "feat-unknown"]);
    expectEmptyField();

    chooseThirtyDays();
    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/old"]);
  });

  function atBase(path: string, branch: string): WorktreeHostEntryV16 {
    return entry({ worktreePath: path, branch, atBaseCommit: true });
  }

  it("status filter is multi-select: Landed + At base commit shows their union", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/merged", "feat-merged"),
        atBase("/wt/base", "feat-base"),
        entry({
          worktreePath: "/wt/review",
          branch: "feat-review",
          branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
        }),
      ]),
    );

    // All three visible initially.
    screen.getByRole("button", { name: "Delete worktree feat-review" });

    // Select two tiers together - the menu stays open across toggles.
    fireEvent.click(screen.getByTestId("worktrees-filter-trigger"));
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    fireEvent.click(screen.getByTestId("worktrees-filter-at-base-commit"));

    // Union of Landed + At base commit: the review row is filtered out, the two
    // green rows remain.
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-review" }),
    ).toBeNull();
    screen.getByRole("button", { name: "Delete worktree feat-merged" });
    screen.getByRole("button", { name: "Delete worktree feat-base" });

    // "All" clears every tier selection and restores the full list.
    fireEvent.click(screen.getByTestId("worktrees-filter-all"));
    screen.getByRole("button", { name: "Delete worktree feat-review" });
  });

  it("toggling a tier off restores it (multi-select membership)", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/merged", "feat-merged"),
        entry({
          worktreePath: "/wt/review",
          branch: "feat-review",
          branchStatus: null,
        }),
      ]),
    );

    fireEvent.click(screen.getByTestId("worktrees-filter-trigger"));
    // On: only merged rows.
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-review" }),
    ).toBeNull();
    // Off again: empty set means no filter, both rows return.
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    screen.getByRole("button", { name: "Delete worktree feat-review" });
  });

  it("keeps a selected tier strict when its last matching row vanishes", () => {
    const queryClient = new QueryClient();
    const reviewRow = entry({
      worktreePath: "/wt/review",
      branch: "feat-review",
      branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
    });
    const rendered = render(
      renderWith(queryClient, [merged("/wt/merged", "feat-merged"), reviewRow]),
    );

    // Filter to Landed only - the review row hides and the toolbar reads Landed.
    fireEvent.click(screen.getByTestId("worktrees-filter-trigger"));
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-review" }),
    ).toBeNull();
    screen.getByRole("button", { name: "Filter: Landed" });

    // The last Landed row is deleted out from under the filter (only review left).
    rendered.rerender(renderWith(queryClient, [reviewRow]));

    // The selection remains explicit and strict: it never silently broadens to
    // All just because the selected tier currently has zero matches.
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-review" }),
    ).toBeNull();
    screen.getByText("No worktrees match the selected tier filters.");
    screen.getByRole("button", { name: "Filter: Landed" });
  });

  it("bulk-delete copy buckets an orphaned+dirty row as orphaned, matching its pill (shared classifier)", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/merged", "feat-merged"),
        entry({
          worktreePath: "/wt/orphan",
          branch: "feat-orphan",
          // !gitRemovable outranks dirty in the classifier, so the pill is
          // Orphaned; the bulk copy must agree (not bucket it as "dirty").
          gitRemovable: false,
          uncommittedCount: 3,
        }),
      ]),
    );

    // Pill agrees: the orphan row carries the orphaned tier.
    const pills = screen.getAllByTestId("worktree-tier-pill");
    const tiers = pills.map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toContain("orphaned");

    // Select both and open the bulk-delete dialog.
    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));

    // The class summary buckets the row as orphaned (its tier), NOT dirty - the
    // dirty LOSS is still named separately in its own caveat line.
    screen.getByText(/1 merged, 1 orphaned/);
    screen.getByTestId("worktree-bulk-delete-dirty-loss");
  });

  it("only offers filter options for tiers present in the list", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/merged", "feat-merged"),
        entry({
          worktreePath: "/wt/review",
          branch: "feat-review",
          branchStatus: null,
        }),
      ]),
    );
    // Present tiers get options.
    screen.getByTestId("worktrees-filter-all");
    screen.getByTestId("worktrees-filter-merged");
    screen.getByTestId("worktrees-filter-review");
    // Absent tiers do not.
    expect(screen.queryByTestId("worktrees-filter-orphaned")).toBeNull();
    expect(screen.queryByTestId("worktrees-filter-in-use")).toBeNull();
  });

  it("header select-all is tri-state and covers only visible selectable rows (excludes in-use)", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/a", "feat-a"),
        merged("/wt/b", "feat-b"),
        entry({
          worktreePath: "/wt/busy",
          branch: "feat-busy",
          inUse: true,
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        }),
      ]),
    );

    const selectAll = screen.getByTestId("worktrees-select-all");
    expect(selectAll.getAttribute("aria-checked")).toBe("false");

    // One of two selectable rows -> indeterminate.
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-a" }),
    );
    expect(selectAll.getAttribute("aria-checked")).toBe("mixed");

    // Header selects all visible SELECTABLE rows; the in-use row is excluded.
    fireEvent.click(selectAll);
    expect(screen.getByText("2 selected")).not.toBeNull();
    expect(selectAll.getAttribute("aria-checked")).toBe("true");
    const busy = screen.getByRole("checkbox", {
      name: "Select worktree feat-busy",
    });
    expect(busy.getAttribute("aria-disabled")).toBe("false");
    expect(busy.getAttribute("aria-checked")).toBe("false");

    // Header again clears the selection (action bar disappears).
    fireEvent.click(selectAll);
    expect(screen.queryByTestId("worktrees-selection-action-bar")).toBeNull();
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
  });

  it("does not mark select-all checked when only an in-use row is selected", () => {
    render(
      renderWith(new QueryClient(), [
        merged("/wt/a", "feat-a"),
        entry({
          worktreePath: "/wt/busy",
          branch: "feat-busy",
          inUse: true,
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        }),
      ]),
    );

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select worktree feat-busy" }),
    );
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-a" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen.getByTestId("worktrees-select-all").getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("prunes a dropped row from the selection bookkeeping after confirm", () => {
    const queryClient = new QueryClient();
    const rendered = render(
      renderWith(queryClient, [
        merged("/wt/a", "feat-a"),
        merged("/wt/b", "feat-b"),
        merged("/wt/c", "feat-c"),
      ]),
    );

    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    screen.getByText("Delete 3 worktrees?");

    // /wt/c disappears, so it is dropped at confirm while /wt/a and /wt/b run.
    rendered.rerender(
      renderWith(queryClient, [
        merged("/wt/a", "feat-a"),
        merged("/wt/b", "feat-b"),
      ]),
    );
    screen.getByText("Delete 2 worktrees?");
    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(streamMock.paths).toEqual(["/wt/a", "/wt/b"]);

    // On a later refresh /wt/c reappears. If the dropped path had
    // lingered in the selection it would show selected; the prune keeps it
    // unselected, so it reads as a fresh pick.
    rendered.rerender(renderWith(queryClient, [merged("/wt/c", "feat-c")]));
    const cCheckbox = screen.getByRole("checkbox", {
      name: "Select worktree feat-c",
    });
    expect(cCheckbox.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(cCheckbox);
    screen.getByText("1 selected");
  });

  it("names local-only commits in the per-row confirm for a clean, ahead worktree", () => {
    render(
      renderWith(new QueryClient(), [
        entry({
          worktreePath: "/wt/ahead",
          branch: "feat-ahead",
          branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
        }),
      ]),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-ahead" }),
    );
    screen.getByText("Delete worktree with 2 unpushed commits?");
    screen.getByText(/2 commits not on the default branch/i);
  });

  it("skips the unpushed-commits warning when the branch's PR is proven merged, even if local ancestry can't see it (squash merge)", () => {
    render(
      renderWith(new QueryClient(), [
        entry({
          worktreePath: "/wt/squash-merged",
          branch: "feat-squash-merged",
          // A squash merge creates a new default-branch commit that isn't a
          // literal ancestor of these commits, so mergedIntoDefault stays
          // false and ahead stays >0 — but the GitHub-proven merge fact
          // (prState/mergedHeadShaMatches) means the work already landed.
          branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
          prState: "merged",
          mergedHeadShaMatches: true,
        }),
      ]),
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Delete worktree feat-squash-merged",
      }),
    );
    screen.getByText("Delete worktree?");
    expect(
      screen.queryByText("Delete worktree with 2 unpushed commits?"),
    ).toBeNull();
  });

  it("warns about never-pushed local-only commits in the per-row confirm", () => {
    render(
      renderWith(new QueryClient(), [
        entry({
          worktreePath: "/wt/never-pushed",
          branch: "feat-never-pushed",
          // No upstream (ahead null) and not contained in the default branch:
          // honest per-row warning rather than the generic "Delete worktree?".
          branchStatus: { ahead: null, behind: null, mergedIntoDefault: false },
        }),
      ]),
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Delete worktree feat-never-pushed",
      }),
    );
    screen.getByText("Delete worktree with unpushed local commits?");
    screen.getByText(/local-only commits not on the default branch/i);
  });
});

describe("WorktreesList v1.2 signals", () => {
  afterEach(() => {
    cleanup();
    __resetWorktreeDeleteRunForTests();
    routerMock.navigate.mockClear();
    tabNavigationMock.navigateToTabIntent.mockClear();
    tabNavigationMock.openOrFocusEpicIntent.mockClear();
  });

  it("renders a Task chip per owning epic, resolving titles from the cache", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/owned",
          branch: "feat-owned",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 10,
            },
            {
              epicId: "epic-1",
              ownerKind: "terminal-agent",
              ownerId: "agent-1",
              updatedAt: 20,
            },
            {
              epicId: "epic-2",
              ownerKind: "chat",
              ownerId: "chat-2",
              updatedAt: 30,
            },
          ],
          prState: "merged",
          prNumber: 10,
          prUrl: "https://github.com/acme/app/pull/10",
          mergedHeadShaMatches: true,
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Ship the audit"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    // Two epics stay in the repo group. The resolved epic renders on the row,
    // and the rollup beside that title still leads with "Task" because this
    // epic has no Task-group header. The duplicate epic-1 owner collapses.
    const header = screen.getByRole("button", { name: "Collapse acme/app" });
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    const row = worktreeRow("feat-owned");
    const openTask = within(row).getByRole("button", {
      name: "Open Task Ship the audit",
    });
    expect(within(openTask).getByText("Ship the audit").className).toContain(
      "wrap-anywhere",
    );
    // epic-2 has no cached title -> demoted muted "Owner unresolved" text, not a
    // prominent chip.
    within(row).getByText("Owner unresolved");
    expect(within(row).getByTestId("task-merge-rollup").textContent).toBe(
      "Task Merged",
    );
  });

  it("opens the owning Task epic when a resolved Task chip is clicked", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/owned",
          branch: "feat-owned",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 10,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Ship the audit"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const header = repoHeader("acme/app");
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    expect(
      within(header).queryByRole("button", {
        name: "Open Task Ship the audit",
      }),
    ).toBeNull();
    const row = worktreeRow("feat-owned");
    const openTask = within(row).getByRole("button", {
      name: "Open Task Ship the audit",
    });
    expect(openTask.className).toContain("whitespace-normal");
    expect(openTask.className).not.toContain("truncate");
    expect(within(openTask).getByText("Ship the audit").className).toContain(
      "wrap-anywhere",
    );
    fireEvent.click(openTask);

    expect(tabNavigationMock.openOrFocusEpicIntent).toHaveBeenCalledTimes(1);
    expect(tabNavigationMock.openOrFocusEpicIntent).toHaveBeenCalledWith({
      epicId: "epic-1",
      focus: undefined,
    });
    expect(tabNavigationMock.navigateToTabIntent).toHaveBeenCalledTimes(1);
    expect(tabNavigationMock.navigateToTabIntent).toHaveBeenCalledWith(
      routerMock.navigate,
      {
        kind: "epic",
        epicId: "epic-1",
        tabId: "tab-epic-1",
        focus: undefined,
      },
      undefined,
    );
  });

  it("keeps unresolved owners non-interactive", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/owned",
          branch: "feat-owned",
          owners: [
            {
              epicId: "epic-unknown",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 10,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: new Map(),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const header = repoHeader("acme/app");
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    expect(
      within(header).queryByRole("button", { name: /Open Task/i }),
    ).toBeNull();
    expect(within(header).queryByText("Owner unresolved")).toBeNull();
    const row = worktreeRow("feat-owned");
    within(row).getByText("Owner unresolved");
    expect(
      within(row).queryByRole("button", { name: /Open Task/i }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Open Task/i })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Collapse acme/app, owner unresolved",
      }),
    ).toBeNull();
  });

  it("renders every displayable PR on the settings row and keeps the unmerged chip inline", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/prs",
          branch: "feat-prs",
          prState: "merged",
          prNumber: 10,
          prUrl: "https://github.com/acme/app/pull/10",
          mergedHeadShaMatches: true,
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "open-sub" },
              branch: "feat-prs",
              prState: "open",
              prNumber: 11,
              prUrl: "https://github.com/acme/open-sub/pull/11",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "closed-sub" },
              branch: "feat-prs",
              prState: "closed",
              prNumber: 12,
              prUrl: "https://github.com/acme/closed-sub/pull/12",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "merged-sub" },
              branch: "feat-prs",
              prState: "merged",
              prNumber: 13,
              prUrl: "https://github.com/acme/merged-sub/pull/13",
              mergedHeadShaMatches: true,
              mergedIntoDefault: true,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "none-sub" },
              branch: "feat-prs",
              prState: "none",
              prNumber: 14,
              prUrl: "https://github.com/acme/none-sub/pull/14",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "cold-sub" },
              branch: "feat-prs",
              prState: null,
              prNumber: 15,
              prUrl: "https://github.com/acme/cold-sub/pull/15",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const row = worktreeRow("feat-prs");
    const pills = within(row).getAllByTestId("worktree-context-pr-pill");
    expect(pills).toHaveLength(4);
    for (const pill of pills) {
      expect(pill.className).toContain("max-w-[min(60vw,16rem)]");
    }
    expect(
      within(row).queryByTestId("worktree-pr-overflow-trigger"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Show \d+ more pull request/ }),
    ).toBeNull();
    const expectedLinks = [
      ["Open PR #10 Merged", "https://github.com/acme/app/pull/10"],
      ["Open open-sub PR #11 Open", "https://github.com/acme/open-sub/pull/11"],
      [
        "Open closed-sub PR #12 Closed",
        "https://github.com/acme/closed-sub/pull/12",
      ],
      [
        "Open merged-sub PR #13 Merged",
        "https://github.com/acme/merged-sub/pull/13",
      ],
    ] as const;
    for (const [name, destination] of expectedLinks) {
      expect(within(row).getByRole("link", { name }).getAttribute("href")).toBe(
        destination,
      );
    }
    expect(
      screen.queryByRole("link", { name: "Open none-sub PR #14" }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Open cold-sub PR #15" }),
    ).toBeNull();
    const unmerged = within(row).getByText("none-sub · unmerged commits");
    expect(unmerged.closest("[data-slot='popover-content']")).toBeNull();
    expect(within(row).getByTestId("worktree-pr-chip").textContent).toContain(
      "none-sub · unmerged commits",
    );
  });

  it("shows all seven valid PRs on the settings row with no overflow", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/dense-prs",
          branch: "feat-dense-prs",
          prState: "open",
          prNumber: 100,
          prUrl: "https://github.com/acme/app/pull/100",
          mergedHeadShaMatches: false,
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "sub-one" },
              branch: "feat-dense-prs",
              prState: "open",
              prNumber: 101,
              prUrl: "https://github.com/acme/sub-one/pull/101",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "sub-two" },
              branch: "feat-dense-prs",
              prState: "closed",
              prNumber: 102,
              prUrl: "https://github.com/acme/sub-two/pull/102",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "sub-three" },
              branch: "feat-dense-prs",
              prState: "merged",
              prNumber: 103,
              prUrl: "https://github.com/acme/sub-three/pull/103",
              mergedHeadShaMatches: true,
              mergedIntoDefault: true,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "sub-four" },
              branch: "feat-dense-prs",
              prState: "open",
              prNumber: 104,
              prUrl: "https://github.com/acme/sub-four/pull/104",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "sub-five" },
              branch: "feat-dense-prs",
              prState: "closed",
              prNumber: 105,
              prUrl: "https://github.com/acme/sub-five/pull/105",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
            {
              repoIdentifier: { owner: "acme", repo: "sub-six" },
              branch: "feat-dense-prs",
              prState: "merged",
              prNumber: 106,
              prUrl: "https://github.com/acme/sub-six/pull/106",
              mergedHeadShaMatches: true,
              mergedIntoDefault: true,
              atPinnedCommit: false,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const row = worktreeRow("feat-dense-prs");
    const pills = within(row).getAllByTestId("worktree-context-pr-pill");
    expect(pills).toHaveLength(7);
    for (const pill of pills) {
      expect(pill.className).toContain("max-w-[min(60vw,16rem)]");
    }
    expect(
      within(row).queryByTestId("worktree-pr-overflow-trigger"),
    ).toBeNull();
    expect(screen.queryByTestId("worktree-pr-overflow-content")).toBeNull();

    const expectedLinks = [
      {
        name: "Open PR #100 Open",
        destination: "https://github.com/acme/app/pull/100",
      },
      {
        name: "Open sub-one PR #101 Open",
        destination: "https://github.com/acme/sub-one/pull/101",
      },
      {
        name: "Open sub-two PR #102 Closed",
        destination: "https://github.com/acme/sub-two/pull/102",
      },
      {
        name: "Open sub-three PR #103 Merged",
        destination: "https://github.com/acme/sub-three/pull/103",
      },
      {
        name: "Open sub-four PR #104 Open",
        destination: "https://github.com/acme/sub-four/pull/104",
      },
      {
        name: "Open sub-five PR #105 Closed",
        destination: "https://github.com/acme/sub-five/pull/105",
      },
      {
        name: "Open sub-six PR #106 Merged",
        destination: "https://github.com/acme/sub-six/pull/106",
      },
    ];
    for (const expectedLink of expectedLinks) {
      expect(
        within(row)
          .getByRole("link", { name: expectedLink.name })
          .getAttribute("href"),
      ).toBe(expectedLink.destination);
    }
  });

  it("explains unmerged submodule commits with a count and newest subjects", async () => {
    const submodule: WorktreeSubmoduleMergeFactV12 = {
      repoIdentifier: { owner: "acme", repo: "traycer" },
      branch: "traycer/feature",
      prState: "none",
      prNumber: null,
      prUrl: null,
      mergedHeadShaMatches: false,
      mergedIntoDefault: false,
      atPinnedCommit: false,
      unmergedCommitCount: 7,
      unmergedCommitSubjects: [
        "Newest change",
        "Fourth change",
        "Third change",
        "Second change",
        "First change",
      ],
    };
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/unmerged",
          branch: "feat-unmerged",
          submodules: [submodule],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const chip = screen.getByTestId("worktree-pr-chip");
    screen.getByText("traycer · 7 unmerged commits");
    fireEvent.pointerMove(chip);
    expect(
      (
        await screen.findAllByText(
          "This submodule branch has commits that never landed on traycer's main branch. Deleting the worktree deletes the branch and these commits with it:",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("Newest change").length).toBeGreaterThan(0);
    expect(screen.getAllByText("First change").length).toBeGreaterThan(0);
    expect(screen.getAllByText("…and 2 more").length).toBeGreaterThan(0);
  });

  it("lists every Review reason once activity enrichment is available", async () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/review-reasons",
          branch: "feat-review",
          uncommittedCount: 2,
          branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "lib" },
              branch: "traycer/lib",
              prState: "none",
              prNumber: null,
              prUrl: null,
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
              unmergedCommitCount: 3,
              unmergedCommitSubjects: ["Newest"],
            },
          ],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    fireEvent.pointerMove(screen.getByTestId("worktree-tier-pill"));
    expect(
      (await screen.findAllByText("2 uncommitted changes")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText("acme/lib (traycer/lib): 3 unmerged commits").length,
    ).toBeGreaterThan(0);
  });

  it("keeps the generic Review tooltip before activity enrichment", async () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/review-fallback",
          branch: "feat-review",
          uncommittedCount: 1,
          branchStatus: null,
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    fireEvent.pointerMove(screen.getByTestId("worktree-tier-pill"));
    expect(
      (
        await screen.findAllByText(
          "Not proven safe to remove: it has uncommitted changes, unmerged or unpushed commits, an unmerged submodule branch, a detached HEAD, or unknown branch status. Review before deleting.",
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it("hides PR facts from the row facts line now that chips carry the links", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/submodule-open",
          branch: "feat-submodule-open",
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "sub" },
              branch: "feat-submodule-open",
              prState: "open",
              prNumber: 22,
              prUrl: "https://github.com/acme/sub/pull/22",
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: false,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    expect(screen.queryByText("submodule acme/sub PR #22 open")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Open sub PR #22 Open" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/sub/pull/22");
  });

  it("does not render an unmerged chip for a submodule proven at its pinned gitlink", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/submodule-at-pin",
          branch: "feat-submodule-at-pin",
          atBaseCommit: true,
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "sub" },
              branch: "feat-submodule-at-pin",
              prState: "none",
              prNumber: null,
              prUrl: null,
              mergedHeadShaMatches: false,
              mergedIntoDefault: false,
              atPinnedCommit: true,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: undefined,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    expect(screen.queryByText("sub · unmerged")).toBeNull();
  });

  it("labels a worktree with no owners as not used by any Task", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [entry({ worktreePath: "/wt/free", branch: "feat-free" })],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    const row = worktreeRow("feat-free");
    within(row).getByText("Not used by any Task");
    const header = screen.getByRole("button", { name: "Collapse acme/app" });
    expect(header.getAttribute("data-testid")).toBe("worktree-repo-header");
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    const label = within(header).getByText("acme/app");
    expect(label.className).toContain("wrap-anywhere");
    expect(label.className).toContain("whitespace-normal");
    expect(label.className).not.toContain("truncate");
  });

  it("leads landed rows with a green Landed pill and shows ahead/behind facts", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/merged",
          branch: "feat-merged",
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        }),
        entry({
          worktreePath: "/wt/diverged",
          branch: "feat-diverged",
          branchStatus: { ahead: 2, behind: 3, mergedIntoDefault: false },
          lastActivityAt: Date.now() - 5 * 60 * 1000,
        }),
      ],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    // The merged row carries the proven-green "Landed" tier pill; the ahead/
    // unmerged row is amber Review, with the counts in its facts line.
    const tiers = screen
      .getAllByTestId("worktree-tier-pill")
      .map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toContain("merged");
    expect(tiers).toContain("review");
    expect(
      screen
        .getAllByTestId("worktree-tier-pill")
        .some((pill) => pill.textContent === "Landed"),
    ).toBe(true);
    const facts = screen.getByText("2 ahead · 3 behind");
    expect(facts.className).toContain("wrap-anywhere");
    expect(facts.className).toContain("whitespace-normal");
    const lastActive = screen.getByText(/^Last active /);
    expect(lastActive.textContent).toMatch(/^Last active \d+m ago$/);
    expect(facts.contains(lastActive)).toBe(false);
    expect(facts.parentElement?.contains(lastActive)).toBe(false);
    expect(facts.parentElement?.nextElementSibling).toBe(lastActive);
    const divergedText = worktreeRow("feat-diverged").textContent;
    expect(divergedText.includes("· Last active")).toBe(false);
    expect(divergedText.includes("·Last active")).toBe(false);
    for (const branch of ["feat-merged", "feat-diverged"]) {
      const name = screen.getByText(branch);
      expect(name.className).toContain("wrap-anywhere");
      expect(name.className).toContain("whitespace-normal");
      expect(name.className).not.toContain("truncate");
    }
  });

  it("shows a pending tier pill for a row not yet enriched (empty overlay)", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/merged",
          branch: "feat-merged",
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        }),
      ],
      // No path enriched yet: the base row paints but its tier isn't known.
      enrichedByPath: new Map(),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    // The base row is painted immediately (branch name visible), but the tier is
    // not classified yet - the pill reads "Checking…" (data-tier="pending"),
    // never a base-only tier that would flip once the probes land.
    screen.getByText("feat-merged");
    const tiers = screen
      .getAllByTestId("worktree-tier-pill")
      .map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toEqual(["pending"]);
    screen.getByText("Checking…");
  });

  it("filters rows by branch, path, repo label, and resolved Task title", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          repoLabel: "acme/app",
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
        }),
        entry({
          repoLabel: "acme/app",
          worktreePath: "/wt/beta",
          branch: "feat-beta",
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const search = screen.getByRole("searchbox", { name: "Search worktrees" });

    // Match on the resolved Task title -> only the alpha row survives.
    fireEvent.change(search, { target: { value: "payments" } });
    screen.getByRole("button", { name: "Delete worktree feat-alpha" });
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-beta" }),
    ).toBeNull();

    // Match on the branch name -> only the beta row survives.
    fireEvent.change(search, { target: { value: "feat-beta" } });
    screen.getByRole("button", { name: "Delete worktree feat-beta" });
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-alpha" }),
    ).toBeNull();

    // A query that matches nothing shows the empty-search message.
    fireEvent.change(search, { target: { value: "no-such-thing" } });
    screen.getByText("No worktrees match your search.");
  });

  it("Task chip shows partial 'Merged 1/2' when a submodule merged but the superproject PR is still open", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
          // Superproject gitlink-bump PR still open; owned submodule PR merged.
          prState: "open",
          prNumber: 10,
          mergedHeadShaMatches: false,
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "sub" },
              branch: "feat-alpha",
              prState: "merged",
              prNumber: 11,
              prUrl: null,
              mergedHeadShaMatches: true,
              mergedIntoDefault: true,
              atPinnedCommit: false,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });
    const header = repoHeader("acme/app");
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    const row = worktreeRow("feat-alpha");
    within(row).getByRole("button", { name: "Open Task Payments revamp" });
    const rollup = within(row).getByTestId("task-merge-rollup");
    expect(rollup.getAttribute("data-rollup-status")).toBe("partial");
    expect(rollup.textContent).toBe("Task Merged 1/2");
    within(row).getByTestId("worktree-tier-pill");
  });

  it("Task chip shows 'Merged' when the superproject and every owned submodule have merged PRs", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
          prState: "merged",
          prNumber: 20,
          prUrl: "https://github.com/acme/app/pull/20",
          mergedHeadShaMatches: true,
          submodules: [
            {
              repoIdentifier: { owner: "acme", repo: "sub" },
              branch: "feat-alpha",
              prState: "merged",
              prNumber: 21,
              prUrl: "https://github.com/acme/sub/pull/21",
              mergedHeadShaMatches: true,
              mergedIntoDefault: true,
              atPinnedCommit: false,
            },
          ],
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });
    const header = repoHeader("acme/app");
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    const row = worktreeRow("feat-alpha");
    within(row).getByRole("button", { name: "Open Task Payments revamp" });
    const rollup = within(row).getByTestId("task-merge-rollup");
    expect(rollup.getAttribute("data-rollup-status")).toBe("merged");
    expect(rollup.textContent).toBe("Task Merged");
    expect(within(row).getByTestId("worktree-tier-pill").textContent).toBe(
      "Landed",
    );
    expect(within(row).getAllByTestId("worktree-context-pr-pill")).toHaveLength(
      2,
    );
    expect(
      within(row).queryByTestId("worktree-pr-overflow-trigger"),
    ).toBeNull();
    expect(
      within(row)
        .getByRole("link", { name: "Open PR #20 Merged" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/app/pull/20");
    expect(
      within(row)
        .getByRole("link", { name: "Open sub PR #21 Merged" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/sub/pull/21");
  });

  it("Task chip shows no merge rollup when there is no PR anywhere (pre-M4 / gh absent degrade)", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
          // No PR facts, no submodules - the honest "nothing to claim" case.
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });
    const header = repoHeader("acme/app");
    expect(
      within(header).queryByRole("button", {
        name: "Open Task Payments revamp",
      }),
    ).toBeNull();
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    const row = worktreeRow("feat-alpha");
    within(row).getByRole("button", { name: "Open Task Payments revamp" });
    expect(within(row).queryByTestId("task-merge-rollup")).toBeNull();
    expect(screen.queryByTestId("task-merge-rollup")).toBeNull();
  });

  it("orders by createdAt: Newest by default, Oldest reverses; null createdAt last", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/old",
          branch: "feat-old",
          createdAt: 1_000,
        }),
        entry({
          worktreePath: "/wt/new",
          branch: "feat-new",
          createdAt: 2_000,
        }),
        // A null createdAt sorts last in both directions.
        entry({
          worktreePath: "/wt/unknown",
          branch: "feat-unknown",
          createdAt: null,
        }),
      ],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const deleteLabel = (element: Element): string | null =>
      element.getAttribute("aria-label");
    const order = (): (string | null)[] =>
      screen
        .getAllByRole("button", { name: /^Delete worktree/ })
        .map(deleteLabel);

    // Default "Newest": most recently created first, null last.
    expect(order()).toEqual([
      "Delete worktree feat-new",
      "Delete worktree feat-old",
      "Delete worktree feat-unknown",
    ]);

    fireEvent.click(screen.getByTestId("worktrees-sort-oldest"));

    // "Oldest": reverses the dated rows, null still last.
    expect(order()).toEqual([
      "Delete worktree feat-old",
      "Delete worktree feat-new",
      "Delete worktree feat-unknown",
    ]);
  });

  it("restores search, tier filters, and sort order after the panel remounts", () => {
    const worktrees = [
      entry({
        worktreePath: "/wt/merged",
        branch: "feat-merged",
        createdAt: 2_000,
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      }),
      entry({
        worktreePath: "/wt/review",
        branch: "feat-review",
        createdAt: 1_000,
        branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
      }),
    ];
    const rendered = renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search worktrees" }),
      { target: { value: "feat-merged" } },
    );
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    fireEvent.click(screen.getByTestId("worktrees-sort-oldest"));

    rendered.unmount();
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees,
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const restoredSearch = screen.getByRole("searchbox", {
      name: "Search worktrees",
    });
    if (!(restoredSearch instanceof HTMLInputElement)) {
      throw new Error("expected the worktree search control to be an input");
    }
    expect(restoredSearch.value).toBe("feat-merged");
    screen.getByRole("button", { name: "Filter: Landed" });
    screen.getByRole("button", { name: "Sort: Oldest" });
  });

  it("keeps distinct labels for all three green tiers: Landed, At base commit, Unreferenced", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/merged",
          branch: "feat-merged",
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
        }),
        entry({
          worktreePath: "/wt/at-base",
          branch: "feat-at-base",
          atBaseCommit: true,
        }),
        entry({
          worktreePath: "/wt/unreferenced",
          branch: "feat-unreferenced",
          branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: false },
        }),
      ],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
    const pills = screen.getAllByTestId("worktree-tier-pill");
    const tiers = pills.map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toEqual(
      expect.arrayContaining(["merged", "at-base-commit", "unreferenced"]),
    );
    // Three proven-green tiers never collapse into one generic "Safe" label.
    // Scoped to the pills themselves - the (always-open, per test mock) tier
    // filter menu also lists these same three labels as menu items.
    const labels = pills.map((pill) => pill.textContent);
    expect(labels).toContain("Landed");
    expect(labels).toContain("At base commit");
    expect(labels).toContain("Unreferenced");
  });

  it("keeps risk-bearing facts visible without hover for Review, Unknown, Orphaned, and dirty/unpushed rows", () => {
    const reviewRow = entry({
      worktreePath: "/wt/review",
      branch: "feat-review",
      uncommittedCount: 2,
      branchStatus: { ahead: 3, behind: 0, mergedIntoDefault: false },
    });
    const orphanRow = entry({
      worktreePath: "/wt/orphan",
      branch: "feat-orphan",
      gitRemovable: false,
    });
    const unknownRow = entry({
      worktreePath: "/wt/unknown",
      branch: "feat-unknown-risk",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [reviewRow, orphanRow, unknownRow],
      // Review + Orphaned are enriched (ready); Unknown is left out of the
      // overlay and named in `erroredPaths`, so it settles to a static Unknown
      // pill rather than an infinite Checking spinner.
      enrichedByPath: new Map([
        [reviewRow.worktreePath, reviewRow],
        [orphanRow.worktreePath, orphanRow],
      ]),
      erroredPaths: new Set([unknownRow.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    // Every risk fact below is asserted directly against the rendered DOM -
    // no hover, focus, or expansion interaction fires before these queries.
    screen.getByText("3 ahead · 2 uncommitted changes");
    screen.getByText("git can't remove");
    screen.getByText("branch status unknown");

    const tiers = screen
      .getAllByTestId("worktree-tier-pill")
      .map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toEqual(
      expect.arrayContaining(["review", "orphaned", "unknown"]),
    );
  });

  it("renders Checking and Unknown pills with distinct, non-green styling", () => {
    const readyRow = entry({
      worktreePath: "/wt/ready",
      branch: "feat-ready",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const pendingRow = entry({
      worktreePath: "/wt/pending",
      branch: "feat-pending",
    });
    const unknownRow = entry({
      worktreePath: "/wt/unknown",
      branch: "feat-unknown",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [readyRow, pendingRow, unknownRow],
      // `pendingRow` is left out of the overlay entirely (still Checking);
      // `unknownRow` is out of the overlay AND settled to an error (Unknown).
      enrichedByPath: new Map([[readyRow.worktreePath, readyRow]]),
      erroredPaths: new Set([unknownRow.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const pills = screen.getAllByTestId("worktree-tier-pill");
    const mergedPill = pills.find(
      (pill) => pill.getAttribute("data-tier") === "merged",
    );
    const pendingPill = pills.find(
      (pill) => pill.getAttribute("data-tier") === "pending",
    );
    const unknownPill = pills.find(
      (pill) => pill.getAttribute("data-tier") === "unknown",
    );
    if (
      mergedPill === undefined ||
      pendingPill === undefined ||
      unknownPill === undefined
    ) {
      throw new Error("expected merged, pending, and unknown pills");
    }

    // Neither pending nor unknown ever claims the proven-green treatment.
    expect(mergedPill.className).toContain("emerald");
    expect(pendingPill.className).not.toContain("emerald");
    expect(unknownPill.className).not.toContain("emerald");

    // Both read as visibly unresolved (dashed border), distinct from every
    // resolved tier pill's solid border - and each still carries its own
    // accessible text label, never color alone.
    expect(pendingPill.className).toContain("border-dashed");
    expect(unknownPill.className).toContain("border-dashed");
    expect(mergedPill.className).not.toContain("border-dashed");
    screen.getByText("Checking…");
    screen.getByText("Unknown");
  });

  it("demotes the Task merge rollup to quiet text, distinct from the row's own tier pill", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
          prState: "merged",
          prNumber: 20,
          mergedHeadShaMatches: true,
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const header = repoHeader("acme/app");
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    const row = worktreeRow("feat-alpha");
    const tierPill = within(row).getByTestId("worktree-tier-pill");
    const rollup = within(row).getByTestId("task-merge-rollup");

    // The rollup carries no icon and no Badge chrome (border/background) - it
    // cannot be mistaken for the row's own loud worktree-tier signal, which
    // keeps its icon and colored border. A single owner still gets the caption.
    expect(rollup.querySelector("svg")).toBeNull();
    expect(rollup.className).not.toContain("border");
    expect(rollup.className).not.toContain("bg-emerald");
    expect(rollup.className).not.toContain("bg-amber");
    expect(tierPill.querySelector("svg")).not.toBeNull();

    expect(rollup.textContent).toBe("Task Merged");
    expect(tierPill.textContent).toBe("Landed");
    within(row).getByRole("button", { name: "Open Task Payments revamp" });
  });

  it("groups every worktree of one repository together and leaves each row its Task, tier, and PR", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/landed",
          branch: "feat-landed",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-1",
              updatedAt: 1,
            },
          ],
          prState: "merged",
          prNumber: 30,
          prUrl: "https://github.com/acme/app/pull/30",
          mergedHeadShaMatches: true,
        }),
        entry({
          worktreePath: "/wt/open",
          branch: "feat-open",
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-2",
              updatedAt: 2,
            },
          ],
          prState: "open",
          prNumber: 31,
          prUrl: "https://github.com/acme/app/pull/31",
          mergedHeadShaMatches: false,
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const header = repoHeader("acme/app");
    expect(screen.getAllByTestId("worktree-repo-header")).toHaveLength(1);
    expect(header.className).toContain("bg-background");
    expect(header.getAttribute("data-task-epic-id")).toBeNull();
    expect(
      within(header).queryByRole("button", { name: /Open Task/ }),
    ).toBeNull();
    expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Collapse acme/app, Payments revamp",
      }),
    ).toBeNull();

    const landed = worktreeRow("feat-landed");
    expect(within(landed).getByTestId("worktree-tier-pill").textContent).toBe(
      "Landed",
    );
    expect(
      within(landed)
        .getByRole("link", { name: "Open PR #30 Merged" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/app/pull/30");
    within(landed).getByRole("button", { name: "Open Task Payments revamp" });
    expect(within(landed).getByTestId("task-merge-rollup").textContent).toBe(
      "Task Merged 1/2",
    );

    const open = worktreeRow("feat-open");
    within(open).getByTestId("worktree-tier-pill");
    expect(
      within(open)
        .getByRole("link", { name: "Open PR #31 Open" })
        .getAttribute("href"),
    ).toBe("https://github.com/acme/app/pull/31");
    within(open).getByRole("button", { name: "Open Task Payments revamp" });
    expect(within(open).getByTestId("task-merge-rollup").textContent).toBe(
      "Task Merged 1/2",
    );
  });

  it("groups a Task that spans repositories under each repository and repeats the caption on each row", () => {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({
          worktreePath: "/wt/zeta",
          branch: "feat-zeta",
          repoLabel: "acme/zeta",
          repoIdentifier: { owner: "acme", repo: "zeta" },
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-zeta",
              updatedAt: 1,
            },
          ],
          prState: "merged",
          prNumber: 40,
          mergedHeadShaMatches: true,
        }),
        entry({
          worktreePath: "/wt/alpha",
          branch: "feat-alpha",
          repoLabel: "acme/alpha",
          repoIdentifier: { owner: "acme", repo: "alpha" },
          owners: [
            {
              epicId: "epic-1",
              ownerKind: "chat",
              ownerId: "chat-alpha",
              updatedAt: 2,
            },
          ],
          prState: "open",
          prNumber: 41,
          mergedHeadShaMatches: false,
        }),
      ],
      taskTitlesByEpicId: new Map([["epic-1", "Payments revamp"]]),
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
    });

    const headers = screen.getAllByTestId("worktree-repo-header");
    expect(headers).toHaveLength(2);
    const firstHeader = headers[0];
    const secondHeader = headers[1];
    for (const header of headers) {
      expect(header.getAttribute("data-task-epic-id")).toBeNull();
      expect(header.className).toContain("bg-background");
      expect(header.parentElement?.className).toContain("bg-background");
      expect(
        within(header).queryByRole("button", { name: /Open Task/ }),
      ).toBeNull();
      expect(within(header).queryByTestId("task-merge-rollup")).toBeNull();
    }
    expect(within(firstHeader).getByText("acme/zeta")).toBeTruthy();
    expect(within(secondHeader).getByText("acme/alpha")).toBeTruthy();

    const zeta = worktreeRow("feat-zeta");
    const alpha = worktreeRow("feat-alpha");
    for (const row of [zeta, alpha]) {
      within(row).getByRole("button", { name: "Open Task Payments revamp" });
      expect(within(row).getByTestId("task-merge-rollup").textContent).toBe(
        "Task Merged 1/2",
      );
    }
    expect(screen.getAllByTestId("task-merge-rollup")).toHaveLength(2);
  });
});

describe("WorktreesList virtualization + per-viewport enrichment", () => {
  afterEach(() => {
    cleanup();
    __resetWorktreeDeleteRunForTests();
  });

  function listElement(args: {
    readonly worktrees: readonly WorktreeHostEntryV16[];
    readonly enrichedByPath: ReadonlyMap<string, WorktreeHostEntryV16>;
    readonly erroredPaths: ReadonlySet<string> | undefined;
    readonly onVisiblePathsChange:
      | ((paths: readonly string[]) => void)
      | undefined;
  }): ReactNode {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={args.worktrees}
            enrichedByPath={args.enrichedByPath}
            erroredPaths={args.erroredPaths ?? new Set()}
            seededPaths={new Set()}
            onVisiblePathsChange={args.onVisiblePathsChange ?? vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  function manyWorktrees(count: number): WorktreeHostEntryV16[] {
    return Array.from({ length: count }, (_unused, index) =>
      entry({
        worktreePath: `/wt/w${index}`,
        branch: `feat-${index}`,
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      }),
    );
  }

  it("renders only a windowed subset of a large list, not every row", () => {
    // A short viewport forces a real window: far fewer rows mount than exist.
    virtualViewportHeight = 3 * WORKTREE_TEST_VIRTUAL_ITEM_HEIGHT;
    const worktrees = manyWorktrees(60);
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees,
      enrichedByPath: fullyEnriched(worktrees),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const renderedRows = screen.getAllByTestId("worktree-row");
    // Windowed: only a viewport-bounded handful mount, never all 60.
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(worktrees.length);
    expect(renderedRows.length).toBeLessThanOrEqual(20);
  });

  it("reports only the on-screen worktree paths (drives the per-visible query)", () => {
    virtualViewportHeight = 3 * WORKTREE_TEST_VIRTUAL_ITEM_HEIGHT;
    const worktrees = manyWorktrees(60);
    const onVisiblePathsChange = vi.fn<(paths: readonly string[]) => void>();
    render(
      listElement({
        worktrees,
        enrichedByPath: fullyEnriched(worktrees),
        onVisiblePathsChange,
        erroredPaths: undefined,
      }),
    );

    expect(onVisiblePathsChange).toHaveBeenCalled();
    const lastCall = onVisiblePathsChange.mock.lastCall;
    const reported = lastCall === undefined ? [] : lastCall[0];
    // Only the on-screen paths are reported - a viewport-bounded subset, never
    // the whole list - and every one is a real worktree path.
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.length).toBeLessThan(worktrees.length);
    const allPaths = new Set(
      worktrees.map((worktree) => worktree.worktreePath),
    );
    for (const path of reported) expect(allPaths.has(path)).toBe(true);
  });

  it("paints the base list with zero enrichment: rows show, tiers read Checking…", () => {
    const worktrees = [
      entry({
        worktreePath: "/wt/a",
        branch: "feat-a",
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      }),
      entry({
        worktreePath: "/wt/b",
        branch: "feat-b",
        branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
      }),
    ];
    // Empty overlay: nothing enriched yet.
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees,
      enrichedByPath: new Map(),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    // Base fields paint immediately (branch names, delete affordances) - the
    // delete affordance is present but disabled while the row is Checking.
    screen.getByText("feat-a");
    screen.getByText("feat-b");
    expect(
      screen.getAllByRole("button", {
        name: "Delete worktree (status is still being checked)",
      }),
    ).toHaveLength(2);
    // Every tier pill is the neutral pending state - NOT a base-only tier that
    // would flip once the probes land. A base-only classify would call /wt/b
    // "Review"; it must not, while pending.
    const tiers = screen
      .getAllByTestId("worktree-tier-pill")
      .map((pill) => pill.getAttribute("data-tier"));
    expect(tiers).toEqual(["pending", "pending"]);
    expect(tiers).not.toContain("review");
    expect(screen.getAllByText("Checking…")).toHaveLength(2);
  });

  it("fills a row's tier by path once its enrichment lands (merge by path)", () => {
    const merged = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const { rerender } = render(
      listElement({
        worktrees: [merged],
        enrichedByPath: new Map(),
        erroredPaths: undefined,
        onVisiblePathsChange: undefined,
      }),
    );

    // Pending first: the pill is "Checking…".
    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("pending");

    // The overlay gains this path (merge is by worktreePath, not index) - the row
    // resolves to its enriched entry and the tier fills in.
    rerender(
      listElement({
        worktrees: [merged],
        enrichedByPath: new Map([[merged.worktreePath, merged]]),
        erroredPaths: undefined,
        onVisiblePathsChange: undefined,
      }),
    );
    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("merged");
    expect(screen.queryByText("Checking…")).toBeNull();
  });

  it("keeps a never-classified row outside an active tier filter", () => {
    const mergedRow = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const pendingRow = entry({
      worktreePath: "/wt/pending",
      branch: "feat-pending",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    render(
      listElement({
        worktrees: [mergedRow, pendingRow],
        // Only the merged row is enriched; the other stays pending.
        enrichedByPath: new Map([[mergedRow.worktreePath, mergedRow]]),
        erroredPaths: undefined,
        onVisiblePathsChange: undefined,
      }),
    );

    // Landed is the only known tier, so it is the only filter option offered.
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));

    // The enriched Landed row stays. The pending row is accounted for outside
    // the strict result set and can appear later only if its classification matches.
    screen.getByRole("button", { name: "Delete worktree feat-merged" });
    expect(
      screen.queryByRole("button", {
        name: "Delete worktree (status is still being checked)",
      }),
    ).toBeNull();
    expect(
      screen.getByTestId("worktrees-filter-resolution-status").textContent,
    ).toContain("Checking 1 worktree…");
  });

  it("uses a stale last-known tier while a refreshed base row revalidates", () => {
    const oldLanded = entry({
      worktreePath: "/wt/landed",
      branch: "feat-landed",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const oldReview = entry({
      worktreePath: "/wt/review",
      branch: "feat-review",
      branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
      resolvedAt: 10,
    });
    const refreshedBase = [
      entry({
        ...oldLanded,
        branch: "feat-landed",
        branchStatus: null,
        resolvedAt: 20,
      }),
      entry({
        ...oldReview,
        branch: "feat-review",
        branchStatus: null,
        resolvedAt: 20,
      }),
    ];
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: refreshedBase,
      enrichedByPath: new Map([
        [oldLanded.worktreePath, oldLanded],
        [oldReview.worktreePath, oldReview],
      ]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));

    screen.getByRole("button", { name: "Worktree actions for feat-landed" });
    screen.getByRole("button", {
      name: "Delete worktree (status is still being checked)",
    });
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-review" }),
    ).toBeNull();
    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("merged");
  });

  it("keeps the last-known tier when the refreshed base is unresolved", () => {
    const lastKnown = entry({
      worktreePath: "/wt/cold-base",
      branch: "feat-cold-base",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const unresolvedBase: WorktreeHostEntryV16 = {
      ...lastKnown,
      branch: null,
      gitRemovable: false,
      owners: [],
      branchStatus: null,
      resolvedAt: null,
    };
    render(
      listElement({
        worktrees: [unresolvedBase],
        enrichedByPath: new Map([[lastKnown.worktreePath, lastKnown]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Landed" }));

    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("merged");
  });

  it("combines retained activity with authoritative refreshed base facts", () => {
    const landed = entry({
      worktreePath: "/wt/landed",
      branch: "feat-landed",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 20,
    });
    const oldIdle = entry({
      worktreePath: "/wt/now-in-use",
      branch: "feat-now-in-use",
      inUse: false,
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const refreshedInUseBase = entry({
      ...oldIdle,
      branch: "feat-now-in-use",
      inUse: true,
      branchStatus: null,
      resolvedAt: 20,
    });
    render(
      listElement({
        worktrees: [landed, refreshedInUseBase],
        enrichedByPath: new Map([
          [landed.worktreePath, landed],
          [oldIdle.worktreePath, oldIdle],
        ]),
        erroredPaths: new Set([oldIdle.worktreePath]),
        onVisiblePathsChange: undefined,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Landed" }));

    screen.getByText("feat-landed");
    expect(screen.queryByText("feat-now-in-use")).toBeNull();
  });

  it("excludes a still-pending row's unknown tier from the filter options", () => {
    const mergedRow = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const pendingReview = entry({
      worktreePath: "/wt/review",
      branch: "feat-review",
      branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
    });
    render(
      listElement({
        worktrees: [mergedRow, pendingReview],
        enrichedByPath: new Map([[mergedRow.worktreePath, mergedRow]]),
        erroredPaths: undefined,
        onVisiblePathsChange: undefined,
      }),
    );

    // Only the enriched row contributes a tier option; the pending row's would-be
    // "Review" tier is not offered until it enriches.
    screen.getByTestId("worktrees-filter-merged");
    expect(screen.queryByTestId("worktrees-filter-review")).toBeNull();
  });

  it("renders a settled-error row as a non-spinner Unknown, not an infinite spinner", () => {
    const erroredRow = entry({
      worktreePath: "/wt/errored",
      branch: "feat-errored",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    render(
      listElement({
        worktrees: [erroredRow],
        // Not enriched, but its per-path query SETTLED to an error.
        enrichedByPath: new Map(),
        erroredPaths: new Set([erroredRow.worktreePath]),
        onVisiblePathsChange: undefined,
      }),
    );

    // Base info still paints; the pill reads a static "Unknown" (data-tier=unknown)
    // with NO "Checking…" spinner.
    screen.getByText("feat-errored");
    const pill = screen.getByTestId("worktree-tier-pill");
    expect(pill.getAttribute("data-tier")).toBe("unknown");
    screen.getByText("Unknown");
    expect(screen.queryByText("Checking…")).toBeNull();
    expect(
      screen.queryByTestId("worktree-tier-pill-pending-spinner"),
    ).toBeNull();
  });

  it("keeps a never-classified errored row outside a strict tier filter", () => {
    const mergedRow = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const erroredRow = entry({
      worktreePath: "/wt/errored",
      branch: "feat-errored",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    render(
      listElement({
        worktrees: [mergedRow, erroredRow],
        enrichedByPath: new Map([[mergedRow.worktreePath, mergedRow]]),
        erroredPaths: new Set([erroredRow.worktreePath]),
        onVisiblePathsChange: undefined,
      }),
    );

    // The errored row's tier is unknown, so it contributes no filter option and
    // cannot enter a strict Landed result set.
    expect(screen.queryByTestId("worktrees-filter-errored")).toBeNull();
    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    screen.getByRole("button", { name: "Delete worktree feat-merged" });
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-errored" }),
    ).toBeNull();
    expect(
      screen.getByTestId("worktrees-filter-resolution-status").textContent,
    ).toContain("Status unavailable for 1 worktree.");
  });

  it("reports a failed stale refresh when its retained tier is filtered out", () => {
    const landed = entry({
      worktreePath: "/wt/landed",
      branch: "feat-landed",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 20,
    });
    const lastKnownReview = entry({
      worktreePath: "/wt/review",
      branch: "feat-review",
      branchStatus: { ahead: 2, behind: 0, mergedIntoDefault: false },
      resolvedAt: 10,
    });
    const refreshedReviewBase = entry({
      ...lastKnownReview,
      branch: "feat-review",
      branchStatus: null,
      resolvedAt: 20,
    });
    render(
      listElement({
        worktrees: [landed, refreshedReviewBase],
        enrichedByPath: new Map([
          [landed.worktreePath, landed],
          [lastKnownReview.worktreePath, lastKnownReview],
        ]),
        erroredPaths: new Set([lastKnownReview.worktreePath]),
        onVisiblePathsChange: undefined,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Landed" }));

    screen.getByRole("button", { name: "Delete worktree feat-landed" });
    expect(screen.queryByText("feat-review")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Status unavailable for 1 worktree.",
    );
  });

  it("discards retained activity after the worktree branch identity changes", () => {
    const landed = entry({
      worktreePath: "/wt/landed",
      branch: "feat-landed",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 20,
    });
    const oldActivity = entry({
      worktreePath: "/wt/reused",
      branch: "old-branch",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      prState: "merged",
      prNumber: 123,
      resolvedAt: 10,
    });
    const reusedPath = entry({
      ...oldActivity,
      branch: "new-branch",
      branchStatus: null,
      prState: null,
      prNumber: null,
      resolvedAt: 20,
    });
    render(
      listElement({
        worktrees: [landed, reusedPath],
        enrichedByPath: new Map([
          [landed.worktreePath, landed],
          [oldActivity.worktreePath, oldActivity],
        ]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Landed" }));

    screen.getByRole("button", { name: "Delete worktree feat-landed" });
    expect(screen.queryByText("new-branch")).toBeNull();
    expect(screen.queryByText("#123")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Checking 1 worktree…",
    );
  });

  it("uses a reliable branch mismatch even while the refreshed base is unresolved", () => {
    const oldActivity = entry({
      worktreePath: "/wt/reused",
      branch: "old-branch",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const unresolvedNewBranch = entry({
      ...oldActivity,
      branch: "new-branch",
      branchStatus: null,
      resolvedAt: null,
    });
    render(
      listElement({
        worktrees: [unresolvedNewBranch],
        enrichedByPath: new Map([[oldActivity.worktreePath, oldActivity]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    expect(screen.getByText("new-branch")).not.toBeNull();
    expect(screen.getByText("Checking…")).not.toBeNull();
    expect(screen.queryByText("Landed")).toBeNull();
  });

  it("discards retained activity for a recreated directory at the same path", () => {
    const oldActivity = entry({
      worktreePath: "/wt/recreated",
      branch: "same-branch",
      createdAt: 10,
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const recreated = entry({
      ...oldActivity,
      branch: "same-branch",
      createdAt: 20,
      branchStatus: null,
      resolvedAt: null,
    });
    render(
      listElement({
        worktrees: [recreated],
        enrichedByPath: new Map([[oldActivity.worktreePath, oldActivity]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    expect(screen.getByText("same-branch")).not.toBeNull();
    expect(screen.getByText("Checking…")).not.toBeNull();
    expect(screen.queryByText("Landed")).toBeNull();
  });

  it("requires an exact nullable branch identity once the base is resolved", () => {
    const oldActivity = entry({
      worktreePath: "/wt/detached",
      branch: "old-branch",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const detached: WorktreeHostEntryV16 = {
      ...oldActivity,
      branch: null,
      branchStatus: null,
      resolvedAt: 20,
    };
    render(
      listElement({
        worktrees: [detached],
        enrichedByPath: new Map([[oldActivity.worktreePath, oldActivity]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    expect(screen.getAllByText("detached HEAD").length).toBeGreaterThan(0);
    expect(screen.getByText("Checking…")).not.toBeNull();
  });

  it("requires an exact nullable repository identity once the base is resolved", () => {
    const oldActivity = entry({
      worktreePath: "/wt/unidentified",
      branch: "same-branch",
      repoIdentifier: { owner: "acme", repo: "app" },
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      resolvedAt: 10,
    });
    const unidentified = entry({
      ...oldActivity,
      branch: "same-branch",
      repoIdentifier: null,
      branchStatus: null,
      resolvedAt: 20,
    });
    render(
      listElement({
        worktrees: [unidentified],
        enrichedByPath: new Map([[oldActivity.worktreePath, oldActivity]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );

    expect(screen.getByText("same-branch")).not.toBeNull();
    expect(screen.getByText("Checking…")).not.toBeNull();
  });

  it("upgrades an errored row in place once a later refetch succeeds", () => {
    const merged = entry({
      worktreePath: "/wt/errored",
      branch: "feat-errored",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const { rerender } = render(
      listElement({
        worktrees: [merged],
        enrichedByPath: new Map(),
        erroredPaths: new Set([merged.worktreePath]),
        onVisiblePathsChange: undefined,
      }),
    );

    // First: settled error → Unknown pill.
    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("unknown");

    // A refresh / scroll-back retry succeeds: the path moves from errored to
    // enriched and the row upgrades in place to its real tier.
    rerender(
      listElement({
        worktrees: [merged],
        enrichedByPath: new Map([[merged.worktreePath, merged]]),
        erroredPaths: new Set(),
        onVisiblePathsChange: undefined,
      }),
    );
    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("merged");
    expect(screen.queryByText("Unknown")).toBeNull();
  });
});

describe("WorktreesList status-aware delete safety", () => {
  afterEach(() => {
    cleanup();
    __resetWorktreeDeleteRunForTests();
    streamMock.paths = [];
    streamMock.callbacksByPath.clear();
    toastMock.messages = [];
  });

  // Returns the tree directly (no intermediate wrapper component, unlike
  // `renderList`'s locally-scoped `Wrapper`) so a later `.rerender(...)` call
  // with this same helper keeps the SAME root element type across renders -
  // required for React to preserve component state (selection,
  // `pendingDeleteTargets`) instead of remounting the whole subtree.
  function statusAwareElement(args: {
    readonly queryClient: QueryClient;
    readonly worktrees: readonly WorktreeHostEntryV16[];
    readonly enrichedByPath: ReadonlyMap<string, WorktreeHostEntryV16>;
    readonly erroredPaths: ReadonlySet<string>;
  }): ReactNode {
    return (
      <QueryClientProvider client={args.queryClient}>
        <TooltipProvider>
          <WorktreesList
            openStreamTransport={() => () => stubOpenStreamTransport()}
            hostId="host-a"
            worktrees={args.worktrees}
            enrichedByPath={args.enrichedByPath}
            erroredPaths={args.erroredPaths}
            seededPaths={new Set()}
            onVisiblePathsChange={vi.fn()}
            taskTitlesByEpicId={new Map()}
            toolbarProps={testToolbarProps()}
          />
        </TooltipProvider>
      </QueryClientProvider>
    );
  }

  it("disables the row delete button while Checking and blocks the confirmation", () => {
    const pendingRow = entry({
      worktreePath: "/wt/pending",
      branch: "feat-pending",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [pendingRow],
      // Never enriched - the row stays "Checking…" for the whole test.
      enrichedByPath: new Map(),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    const deleteButton = screen.getByRole("button", {
      name: "Delete worktree (status is still being checked)",
    });
    expect(deleteButton.hasAttribute("disabled")).toBe(true);

    fireEvent.click(deleteButton);
    expect(screen.queryByText("Delete worktree?")).toBeNull();
    expect(screen.queryByTestId("confirm-action")).toBeNull();
  });

  it("disables bulk delete and names how many selected rows are still Checking", () => {
    const mergedRow = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const pendingRow = entry({
      worktreePath: "/wt/pending",
      branch: "feat-pending",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [mergedRow, pendingRow],
      enrichedByPath: new Map([[mergedRow.worktreePath, mergedRow]]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-merged", "feat-pending"]);

    const deleteSelected = screen.getByTestId("worktrees-list-delete-selected");
    expect(deleteSelected.hasAttribute("disabled")).toBe(true);
    screen.getByText("1 selected worktree is still checking status");

    fireEvent.click(deleteSelected);
    expect(screen.queryByText(/^Delete \d+ worktrees\?$/)).toBeNull();
  });

  it("opens an unknown-risk confirmation for a settled-error row instead of the generic one", () => {
    const erroredRow = entry({
      worktreePath: "/wt/errored",
      branch: "feat-errored",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [erroredRow],
      enrichedByPath: new Map(),
      erroredPaths: new Set([erroredRow.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-errored" }),
    );
    screen.getByText("Delete worktree with unknown status?");
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete anyway",
    );

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/errored"]);
  });

  it("classifies a resolved gitUnreadable row as Review with unknown-risk delete", () => {
    const unreadable = {
      ...entry({
        worktreePath: "/wt/unreadable",
        branch: "feat-unreadable",
        gitRemovable: false,
      }),
      branch: null,
      gitUnreadable: true,
    };
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unreadable],
      enrichedByPath: new Map([[unreadable.worktreePath, unreadable]]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    expect(
      screen.getByTestId("worktree-tier-pill").getAttribute("data-tier"),
    ).toBe("review");
    screen.getByText("unreadable");
    screen.getByText("Git can't read this worktree or one of its submodules");
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree unreadable" }),
    );
    screen.getByText("Delete worktree with unknown status?");
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete anyway",
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/unreadable"]);
  });

  describe("a worktree whose repository can't be found", () => {
    // What the host reports when the repository is away, and when `.git` is lost.
    const away = {
      ...entry({ worktreePath: "/wt/away", branch: "x", gitRemovable: false }),
      branch: null,
      gitUnreadable: true,
    };
    const lost = {
      ...entry({ worktreePath: "/wt/lost", branch: "x", gitRemovable: false }),
      branch: null,
    };
    const unchecked = {
      ...lost,
      worktreePath: "/wt/unchecked",
      resolvedAt: null,
    };
    const clean = entry({
      worktreePath: "/wt/clean",
      branch: "feat-clean",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const dirty = entry({
      worktreePath: "/wt/dirty",
      branch: "feat-dirty",
      uncommittedCount: 3,
    });
    const show = (...rows: readonly WorktreeHostEntryV16[]): void => {
      renderList({
        hostId: "host-a",
        queryClient: new QueryClient(),
        worktrees: rows,
        enrichedByPath: new Map(
          rows
            .filter((row) => row.resolvedAt !== null)
            .map((row) => [row.worktreePath, row]),
        ),
        erroredPaths: new Set(
          rows
            .filter((row) => row.resolvedAt === null)
            .map((row) => row.worktreePath),
        ),
        seededPaths: undefined,
        onVisiblePathsChange: undefined,
        taskTitlesByEpicId: undefined,
      });
    };
    const askForAll = (): void => {
      fireEvent.click(screen.getByTestId("worktrees-select-all"));
      fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    };

    it.each([
      { case: "its repository is away", row: away, label: "unreadable" },
      { case: "its .git is lost", row: lost, label: "detached HEAD" },
      {
        case: "it lies on a Windows computer",
        row: { ...lost, worktreePath: String.raw`C:\work\my trees\lost` },
        label: "detached HEAD",
      },
    ])("says so before one is deleted: $case", ({ row, label }) => {
      show(row);
      fireEvent.click(
        screen.getByRole("button", { name: `Delete worktree ${label}` }),
      );
      screen.getByText("Delete worktree with unknown status?");
      const description = screen.getByText(
        "Traycer can't find this worktree's repository, so it can't tell whether it is locked or has unsaved files.",
      );
      expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBe(
        description.id,
      );
      expect(
        Array.from(description.children, (part) => part.textContent),
      ).toEqual([
        "Everything in the folder will be deleted.",
        row.worktreePath,
      ]);
      expect(screen.getByTestId("confirm-action").textContent).toContain(
        "Delete anyway",
      );
      fireEvent.click(screen.getByTestId("confirm-action"));
      expect(streamMock.paths).toEqual([row.worktreePath]);
    });

    it.each([
      {
        rows: [away, clean],
        summary:
          "Deleting 1 merged, 1 unreadable (git can't read the worktree). Traycer runs the teardown script of each repo it finds, then removes the worktrees.",
        caveat: [
          "Traycer can't find the repository of 1 worktree, so it can't tell whether it is locked or has unsaved files.",
          "Everything in its folder will be deleted.",
        ],
      },
      {
        rows: [away, { ...away, worktreePath: "/wt/away-too" }],
        summary: "Deleting 2 unreadable (git can't read the worktree).",
        caveat: [
          "Traycer can't find the repository of 2 worktrees, so it can't tell whether they are locked or have unsaved files.",
          "Everything in their folders will be deleted.",
        ],
      },
    ])(
      "says so before several are deleted: $summary",
      ({ rows, summary, caveat }) => {
        show(...rows);
        askForAll();
        const dialog = screen.getByTestId("worktree-bulk-delete-dialog");
        expectScrollableDialogLayout(dialog);
        within(dialog).getByText(summary);
        expect(
          Array.from(
            screen.getByTestId("worktree-bulk-delete-not-found-caveat")
              .children,
            (part) => part.textContent,
          ),
        ).toEqual(caveat);
        expect(
          screen.queryByTestId("worktree-bulk-delete-unknown-caveat"),
        ).toBeNull();
        expect(
          within(dialog)
            .getAllByRole("listitem")
            .map((item) => item.textContent)
            .toSorted(),
        ).toEqual(rows.map((row) => row.worktreePath).toSorted());
      },
    );

    it("leaves the window for several as it was when every repository is there", () => {
      show(unchecked, dirty, clean);
      askForAll();
      const dialog = screen.getByTestId("worktree-bulk-delete-dialog");
      const header = dialog.children[0];
      const [body, list] = dialog.children[1].children;
      expect(
        Array.from(header.children[1].children, (part) => part.textContent),
      ).toEqual([
        "Delete 3 worktrees?",
        "Deleting 1 merged, 1 orphaned, 1 dirty. Traycer runs each repo's teardown script, then removes the worktree.",
      ]);
      expect(Array.from(body.children, (part) => part.textContent)).toEqual([
        "Uncommitted changes in 1 worktree (3 changes) will be permanently lost.",
        "Activity status for 1 worktree could not be checked. Traycer cannot confirm those are safe to remove or free of unpushed work. Commit, stash, or push anything you want to keep first.",
      ]);
      const parts = [header, body, list, list.children[0]];
      expect(parts.map((part) => part.className)).toEqual([
        "flex min-w-0 shrink-0 items-start gap-3 p-5",
        "space-y-2 px-5 pb-4",
        "max-h-[min(30vh,12rem)] overflow-y-auto border-t border-border/60 px-5 py-2",
        "truncate py-0.5 text-ui-xs text-muted-foreground",
      ]);
    });
  });

  it("names a gitUnreadable row as unreadable in the bulk summary, never as a detached HEAD", () => {
    // The host reports `branch: null` / `uncommittedCount: 0` for a worktree it
    // could not read, so handing the row to the loss sub-classifier would make
    // the confirmation claim "1 detached HEAD" - a git state nobody observed.
    const unreadable = {
      ...entry({
        worktreePath: "/wt/unreadable",
        branch: "feat-unreadable",
        gitRemovable: false,
      }),
      branch: null,
      gitUnreadable: true,
    };
    const clean = entry({
      worktreePath: "/wt/clean",
      branch: "feat-clean",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unreadable, clean],
      enrichedByPath: new Map([
        [unreadable.worktreePath, unreadable],
        [clean.worktreePath, clean],
      ]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-select-all"));
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));

    screen.getByText(/1 unreadable \(git can't read the worktree\)/u);
    expect(screen.queryByText(/detached HEAD/u)).toBeNull();
  });

  it("gives a mid-delete row no select description, never an in-use claim", () => {
    // A backgrounded delete makes the row unselectable with NO disabled reason
    // (it is neither in-use nor checking). A default would announce "In use by
    // an active agent" to assistive tech for a row nobody is using.
    renderDefault();
    confirmDelete("feat-dirty");
    act(() => {
      streamMock.callbacks?.onStarted(true);
      streamMock.callbacks?.onPhase("teardown");
    });
    fireEvent.click(screen.getByTestId("worktree-delete-close-button"));

    const deleting = screen.getByRole("checkbox", {
      name: "Select worktree feat-dirty",
    });
    expect(deleting.getAttribute("aria-disabled")).toBe("true");
    expect(deleting.getAttribute("aria-description")).toBeNull();
    // In-use is selectable-deliberately now, so it has no disabled description.
    expect(
      screen
        .getByRole("checkbox", { name: "Select worktree feat-busy" })
        .getAttribute("aria-disabled"),
    ).toBe("false");
  });

  it("keeps a gitUnreadable row in the Review filter and out of Orphaned", () => {
    const unreadable = {
      ...entry({
        worktreePath: "/wt/unreadable",
        branch: "feat-unreadable",
        gitRemovable: false,
      }),
      branch: null,
      gitUnreadable: true,
    };
    const orphan = entry({
      worktreePath: "/wt/orphan",
      branch: "feat-orphan",
      gitRemovable: false,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [unreadable, orphan],
      enrichedByPath: undefined,
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-filter-review"));
    screen.getByRole("button", { name: "Delete worktree unreadable" });
    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-orphan" }),
    ).toBeNull();

    fireEvent.click(screen.getByTestId("worktrees-filter-all"));
    fireEvent.click(screen.getByTestId("worktrees-filter-orphaned"));
    screen.getByRole("button", { name: "Delete worktree feat-orphan" });
    expect(
      screen.queryByRole("button", { name: "Delete worktree unreadable" }),
    ).toBeNull();
  });

  it("includes an unknown-risk caveat in the bulk summary when selected rows include an Unknown row", () => {
    const mergedRow = entry({
      worktreePath: "/wt/merged",
      branch: "feat-merged",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    const erroredRow = entry({
      worktreePath: "/wt/errored",
      branch: "feat-errored",
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [mergedRow, erroredRow],
      enrichedByPath: new Map([[mergedRow.worktreePath, mergedRow]]),
      erroredPaths: new Set([erroredRow.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    selectRows(["feat-merged", "feat-errored"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));

    screen.getByText("Delete 2 worktrees?");
    screen.getByTestId("worktree-bulk-delete-unknown-caveat");

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect([...streamMock.paths].sort()).toEqual(["/wt/errored", "/wt/merged"]);
  });

  it("keeps a single confirmation open but blocked during a status check, then uses the fresh warning", () => {
    const ready = entry({ worktreePath: "/wt/ready", branch: "feat-ready" });
    const queryClient = new QueryClient();
    const rendered = render(
      statusAwareElement({
        queryClient,
        worktrees: [ready],
        enrichedByPath: new Map([[ready.worktreePath, ready]]),
        erroredPaths: new Set(),
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Delete worktree feat-ready" }),
    );
    screen.getByText("Delete worktree?");
    rendered.rerender(
      statusAwareElement({
        queryClient,
        worktrees: [ready],
        enrichedByPath: new Map(),
        erroredPaths: new Set(),
      }),
    );
    screen.getByText("Delete worktree?");
    screen.getByText(
      "Checking worktree status. You can delete once the check finishes.",
    );
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual([]);

    const fresh = { ...ready, uncommittedCount: 4 };
    rendered.rerender(
      statusAwareElement({
        queryClient,
        worktrees: [fresh],
        enrichedByPath: new Map([[fresh.worktreePath, fresh]]),
        erroredPaths: new Set(),
      }),
    );
    screen.getByText("Discard 4 uncommitted changes?");
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      false,
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/ready"]);
  });

  it("allows cancelling a checking bulk confirmation without reopening it when status settles", () => {
    const a = entry({ worktreePath: "/wt/a", branch: "feat-a" });
    const b = entry({ worktreePath: "/wt/b", branch: "feat-b" });
    const queryClient = new QueryClient();
    const readyProps = {
      queryClient,
      worktrees: [a, b],
      enrichedByPath: new Map([
        [a.worktreePath, a],
        [b.worktreePath, b],
      ]),
      erroredPaths: new Set<string>(),
    };
    const rendered = render(statusAwareElement(readyProps));
    selectRows(["feat-a", "feat-b"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    rendered.rerender(
      statusAwareElement({ ...readyProps, enrichedByPath: new Map() }),
    );
    screen.getByText("Delete 2 worktrees?");
    screen.getByText(
      "Checking worktree status. You can delete once the check finishes.",
    );
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual([]);
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    rendered.rerender(statusAwareElement(readyProps));
    expect(screen.queryByTestId("worktree-bulk-delete-dialog")).toBeNull();
    expect(streamMock.paths).toEqual([]);
  });

  it("holds the whole reviewed batch when one target needs a fresh status check", () => {
    const a = entry({ worktreePath: "/wt/a", branch: "feat-a" });
    const b = entry({ worktreePath: "/wt/b", branch: "feat-b" });
    const queryClient = new QueryClient();
    const readyProps = {
      queryClient,
      worktrees: [a, b],
      enrichedByPath: new Map([
        [a.worktreePath, a],
        [b.worktreePath, b],
      ]),
      erroredPaths: new Set<string>(),
    };
    const rendered = render(statusAwareElement(readyProps));
    selectRows(["feat-a", "feat-b"]);
    fireEvent.click(screen.getByTestId("worktrees-list-delete-selected"));
    rendered.rerender(
      statusAwareElement({
        ...readyProps,
        enrichedByPath: new Map([[a.worktreePath, a]]),
      }),
    );
    screen.getByText("Delete 2 worktrees?");
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual([]);
    rendered.rerender(statusAwareElement(readyProps));
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      false,
    );
    fireEvent.click(screen.getByTestId("confirm-action"));
    expect([...streamMock.paths].sort()).toEqual(["/wt/a", "/wt/b"]);
  });

  it("names permanent dirty loss and unknown risk for an Unknown row with uncommitted changes", () => {
    const dirtyErroredRow = entry({
      worktreePath: "/wt/errored-dirty",
      branch: "feat-errored-dirty",
      uncommittedCount: 5,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [dirtyErroredRow],
      // Never enriched, but settled to an error - Unknown, not Checking. The
      // uncommitted count is still known: it is a cheap base-listing field.
      enrichedByPath: new Map(),
      erroredPaths: new Set([dirtyErroredRow.worktreePath]),
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Delete worktree feat-errored-dirty",
      }),
    );

    // Leads with the known, stronger dirty-loss warning...
    screen.getByText("Discard 5 uncommitted changes?");
    screen.getByText(/will be permanently lost/i);
    expect(screen.getByTestId("confirm-action").textContent).toContain(
      "Delete and discard",
    );
    // ...and still names the unverified branch/activity risk, rather than
    // silently dropping it because a stronger warning already fired.
    screen.getByText(/could not be verified/i);

    fireEvent.click(screen.getByTestId("confirm-action"));
    expect(streamMock.paths).toEqual(["/wt/errored-dirty"]);
  });
});

describe("WorktreesList PR-number search", () => {
  afterEach(() => {
    cleanup();
  });

  // The BASE listing exactly as the host serves it: `prNumber` pinned to null on
  // every row (see `worktree-setup-orchestrator`'s base shape). PR facts do not
  // exist here - they only arrive on the enrichment overlay below. Building the
  // fixture this way is what makes the un-enriched cases honest.
  const PR_BASE: readonly WorktreeHostEntryV16[] = [
    entry({ worktreePath: "/wt/super-pr", branch: "feat-super-pr" }),
    entry({ worktreePath: "/wt/sub-pr", branch: "feat-sub-pr" }),
    entry({ worktreePath: "/wt/no-pr", branch: "feat-no-pr" }),
  ];

  // What those rows resolve to once probed: a superproject PR, a submodule-only
  // PR, and a row that genuinely has none.
  const PR_ENRICHED: readonly WorktreeHostEntryV16[] = [
    entry({
      worktreePath: "/wt/super-pr",
      branch: "feat-super-pr",
      prState: "merged",
      prNumber: 4360,
      prUrl: "https://github.com/acme/app/pull/4360",
    }),
    entry({
      worktreePath: "/wt/sub-pr",
      branch: "feat-sub-pr",
      submodules: [
        {
          repoIdentifier: { owner: "acme", repo: "sub" },
          branch: "feat-sub-pr",
          prState: "open",
          prNumber: 256,
          prUrl: "https://github.com/acme/sub/pull/256",
          mergedHeadShaMatches: false,
          mergedIntoDefault: false,
          atPinnedCommit: false,
        },
      ],
    }),
    entry({ worktreePath: "/wt/no-pr", branch: "feat-no-pr" }),
  ];

  // The overlay with the named paths held back - i.e. still awaiting their probe.
  function enrichedExcept(
    unprobedPaths: readonly string[],
  ): ReadonlyMap<string, WorktreeHostEntryV16> {
    return new Map(
      PR_ENRICHED.filter(
        (worktree) => !unprobedPaths.includes(worktree.worktreePath),
      ).map((worktree) => [worktree.worktreePath, worktree]),
    );
  }

  function search(value: string): void {
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search worktrees" }),
      { target: { value } },
    );
  }

  function renderPrList(args: {
    readonly enrichedByPath: ReadonlyMap<string, WorktreeHostEntryV16>;
    readonly erroredPaths: ReadonlySet<string> | undefined;
  }): void {
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: PR_BASE,
      enrichedByPath: args.enrichedByPath,
      erroredPaths: args.erroredPaths,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });
  }

  function visibleBranches(): readonly string[] {
    return PR_BASE.map((worktree) => worktree.branch).filter(
      (branch): branch is string =>
        branch !== null &&
        screen.queryByRole("button", { name: `Delete worktree ${branch}` }) !==
          null,
    );
  }

  it.each([
    ["4360", "feat-super-pr"],
    ["#4360", "feat-super-pr"],
    // The submodule leg is indexed too - the row wears a `#256` pill, so the
    // number on that pill has to find it.
    ["256", "feat-sub-pr"],
    ["#256", "feat-sub-pr"],
  ])("narrows to the row owning PR %s", (query, expectedBranch) => {
    renderPrList({
      enrichedByPath: enrichedExcept([]),
      erroredPaths: undefined,
    });
    search(query);
    expect(visibleBranches()).toEqual([expectedBranch]);
  });

  it("still matches repo, branch, path, and Task after the PR leg is added", () => {
    renderPrList({
      enrichedByPath: enrichedExcept([]),
      erroredPaths: undefined,
    });
    // The PR index is a UNION with the text haystack, never a replacement: a
    // non-PR query must keep behaving exactly as it did before.
    search("feat-no-pr");
    expect(visibleBranches()).toEqual(["feat-no-pr"]);
    search("acme/app");
    expect(visibleBranches()).toEqual([
      "feat-super-pr",
      "feat-sub-pr",
      "feat-no-pr",
    ]);
  });

  it("reads 'still checking' - not 'no matches' - while the PR row is un-enriched", () => {
    // `/wt/super-pr` is held back from the overlay, so its base row still carries
    // `prNumber: null`. It genuinely cannot match `4360` yet - but claiming "no
    // matches" would be a lie, because the worktree being looked for is right
    // there, one probe away.
    renderPrList({
      enrichedByPath: enrichedExcept(["/wt/super-pr"]),
      erroredPaths: undefined,
    });
    search("4360");

    expect(visibleBranches()).toEqual([]);
    screen.getByText("No matches yet - still checking 1 worktree.");
    expect(screen.queryByText("No worktrees match your search.")).toBeNull();
  });

  it("settles an alphabetic no-match without waiting for unrelated pending rows", () => {
    renderPrList({
      enrichedByPath: enrichedExcept(["/wt/super-pr"]),
      erroredPaths: undefined,
    });
    fireEvent.click(screen.getByRole("button", { name: "Filter: All" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Review" }));
    search("definitely-not-a-repo-branch-path-or-task");

    expect(visibleBranches()).toEqual([]);
    screen.getByText("No worktrees match your search.");
    expect(screen.queryByText(/No matches yet - still checking/)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "Checking 1 worktree…",
    );
  });

  it("settles to 'no matches' once every probe has landed", () => {
    renderPrList({
      enrichedByPath: enrichedExcept([]),
      erroredPaths: undefined,
    });
    search("9999");

    expect(visibleBranches()).toEqual([]);
    screen.getByText("No worktrees match your search.");
  });

  it("names the active tier filters when a settled strict filter has no matches", () => {
    const landed = entry({
      worktreePath: "/wt/landed",
      branch: "feat-landed",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
    });
    useWorktreesSettingsViewStore.setState({ tierFilters: ["review"] });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [landed],
      enrichedByPath: new Map([[landed.worktreePath, landed]]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    expect(visibleBranches()).toEqual([]);
    screen.getByText("No worktrees match the selected tier filters.");
    expect(screen.queryByText("No worktrees match your search.")).toBeNull();
  });

  it.each([
    {
      searchText: "",
      tierFilters: ["review"],
      inactiveDays: null,
      button: "Clear filters",
    },
    // A row whose last activity is unknown is hidden while this filter is on.
    {
      searchText: "",
      tierFilters: [],
      inactiveDays: 30,
      button: "Clear filters",
    },
    {
      searchText: "zzz",
      tierFilters: [],
      inactiveDays: null,
      button: "Clear search",
    },
    {
      searchText: "zzz",
      tierFilters: ["review"],
      inactiveDays: 30,
      button: "Clear search and filters",
    },
  ] as const)(
    "brings the rows back with $button for tiers $tierFilters and inactive days $inactiveDays",
    ({ searchText, tierFilters, inactiveDays, button }) => {
      const landed = entry({
        worktreePath: "/wt/landed",
        branch: "feat-landed",
        branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      });
      useWorktreesSettingsViewStore.setState({
        searchText,
        tierFilters,
        inactiveDays,
      });
      renderList({
        hostId: "host-a",
        queryClient: new QueryClient(),
        worktrees: [landed],
        enrichedByPath: undefined,
        erroredPaths: undefined,
        seededPaths: undefined,
        onVisiblePathsChange: undefined,
        taskTitlesByEpicId: undefined,
      });
      expect(visibleBranches()).toEqual([]);
      const clear = screen.getByTestId("worktrees-clear-narrowing");
      expect(clear.textContent).toBe(button);

      fireEvent.click(clear);

      expect(screen.getByText("feat-landed")).toBeTruthy();
      expect(screen.queryByTestId("worktrees-clear-narrowing")).toBeNull();
      // Cleared in the remembered view too, so the next visit is not empty.
      expect(useWorktreesSettingsViewStore.getState()).toMatchObject({
        searchText: "",
        tierFilters: [],
        inactiveDays: null,
      });
    },
  );

  it("does not hold the 'still checking' notice open for an errored row", () => {
    // An errored row is un-enriched too, but its probe SETTLED - it will never
    // learn its PR number. Counting it would pin the spinner on forever, so the
    // empty state has to fall through to the plain no-match copy.
    renderPrList({
      enrichedByPath: enrichedExcept(["/wt/super-pr"]),
      erroredPaths: new Set(["/wt/super-pr"]),
    });
    search("4360");

    expect(visibleBranches()).toEqual([]);
    screen.getByText("No worktrees match your search.");
    expect(screen.queryByText(/still checking/)).toBeNull();
  });

  it("accounts for still-pending rows while a tier filter is active", () => {
    const atBase = entry({
      worktreePath: "/wt/atbase",
      branch: "feat-atbase",
      atBaseCommit: true,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [
        entry({ worktreePath: "/wt/super-pr", branch: "feat-super-pr" }),
        entry({
          worktreePath: "/wt/other-pending",
          branch: "feat-other-pending",
        }),
        atBase,
      ],
      enrichedByPath: new Map([[atBase.worktreePath, atBase]]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-filter-at-base-commit"));
    search("4360");

    expect(
      screen.queryByRole("button", { name: "Delete worktree feat-super-pr" }),
    ).toBeNull();
    screen.getByText("No matches yet - still checking 2 worktrees.");
    expect(
      screen.getByTestId("worktrees-filter-resolution-status").textContent,
    ).toContain("Checking 2 worktrees…");
  });

  it("keeps a known PR searchable while its tier-filtered row revalidates", () => {
    const lastKnown = entry({
      worktreePath: "/wt/pr-refresh",
      branch: "feat-pr-refresh",
      branchStatus: { ahead: 0, behind: 0, mergedIntoDefault: true },
      prState: "merged",
      prNumber: 731,
      prUrl: "https://github.com/acme/app/pull/731",
      resolvedAt: 10,
    });
    const refreshedBase = entry({
      ...lastKnown,
      branch: "feat-pr-refresh",
      branchStatus: null,
      prState: null,
      prNumber: null,
      prUrl: null,
      resolvedAt: 20,
    });
    renderList({
      hostId: "host-a",
      queryClient: new QueryClient(),
      worktrees: [refreshedBase],
      enrichedByPath: new Map([[lastKnown.worktreePath, lastKnown]]),
      erroredPaths: undefined,
      seededPaths: undefined,
      onVisiblePathsChange: undefined,
      taskTitlesByEpicId: undefined,
    });

    fireEvent.click(screen.getByTestId("worktrees-filter-merged"));
    search("#731");

    screen.getByRole("button", {
      name: "Worktree actions for feat-pr-refresh",
    });
    screen.getByRole("link", { name: /#731/ });
    expect(screen.queryByText("No worktrees match your search.")).toBeNull();
  });
});
