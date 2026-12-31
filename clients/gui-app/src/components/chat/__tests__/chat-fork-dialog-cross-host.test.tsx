import { ChatOpencodeLineContext } from "@/hooks/harnesses/chat-opencode-line-context";
import {
  opencodeProviderRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { useSyncExternalStore } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { WorktreeStagingKey } from "@/stores/worktree/worktree-intent-staging-store";
import type { SideConversation } from "@/lib/bots-in-tasks/start-thread";

/**
 * Cross-host fork dialog: the reported bug was that picking a host called
 * `directory.selectById` (app-wide rebind) while submit hardcoded `tabHostId`.
 */

const TAB_HOST_ID = "tab-host-id";
const OTHER_HOST_ID = "other-host-id";
const UNKNOWN_HOST_ID = "unknown-host-id";
const OLD_HOST_ID = "old-host-id";
const ABSENT_HOST_ID = "absent-host-id";

type ChatForkCreateSource =
  | {
      readonly boundary: "assistantMessage";
      readonly sourceChatId: string;
      readonly assistantMessageId: string;
      readonly sourceOwnerUserId: string | null;
    }
  | {
      readonly boundary: "latest";
      readonly sourceChatId: string;
      readonly sourceOwnerUserId: string | null;
    };

interface ChatForkCreateInput {
  readonly hostId: string;
  readonly title: string;
  readonly settings: ChatRunSettings;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly forkSource: ChatForkCreateSource;
  readonly parentId: string | null;
  readonly thread:
    | {
        readonly botChatId: string;
        readonly anchorMessageId: null;
        readonly anchorAt: null;
      }
    | undefined;
}

interface CreateVariables {
  readonly hostId: string;
  readonly forkSource:
    | {
        readonly boundary: "assistantMessage";
        readonly sourceChatId: string;
        readonly assistantMessageId: string;
      }
    | {
        readonly boundary: "latest";
        readonly sourceChatId: string;
      }
    | null;
}

interface ChatForkMutationOptions {
  readonly onSuccess: (result: { readonly chatId: string }) => void;
}

interface CapturedWorkspaceProps {
  readonly layout: "inline" | "stacked";
  readonly workspaceSeed: LandingDraftWorkspaceSnapshot | null;
  readonly seedIntent: WorktreeIntent | null;
  readonly stagingKey: WorktreeStagingKey;
  readonly hostScope: HostWorkspaceControlsHostScope;
}

interface PublicationStateResponse {
  readonly published: boolean;
  readonly boundaryCovered: boolean | null;
  readonly publishedThroughTs: number | null;
}

const openCodeDownload = {
  data: {
    providers: [
      opencodeProviderRow({ status: "downloading", percent: null }, {}),
    ],
    native: null,
  },
};
const installedPi = {
  data: {
    providers: [providerRow("pi", { status: "installed" })],
    native: null,
  },
};
const installingProvider = {
  data: {
    providers: [
      {
        ...providerRow("pi", { status: "downloading", percent: null }),
        availabilityPending: true,
      },
    ],
    native: null,
  },
};
const dialogMocks = vi.hoisted(() => ({
  installingPi: false,
  agent: "claude" as "claude" | "pi" | "opencode",
  createMutate:
    vi.fn<
      (input: ChatForkCreateInput, options: ChatForkMutationOptions) => void
    >(),
  lastCreateClient: null as object | null,
  createPending: false,
  createError: null as { readonly code: string } | null,
  createVariables: null as CreateVariables | null,
  createReset: vi.fn(() => {
    dialogMocks.createError = null;
    dialogMocks.createVariables = null;
  }),
  /**
   * Which hosts have a live capability probe this render.
   *
   * A set rather than a single boolean, because the dialog mounts one probe per
   * non-supported candidate: "is SOME probe on" cannot distinguish the row that
   * healed from the ones still refused, and would read `true` for the wrong
   * reason after an upgrade.
   */
  capabilityProbeHostIds: new Set<string>(),
  /** True models a catalog read that FAILED: no data, and an error. */
  modelsFailed: false,
  /** False models the window after a retarget, before the catalog answers. */
  modelsLoaded: true,
  /** The one row the loaded catalog lists (`SETTINGS_SEED.model` by default),
   *  or `null` for a catalog that loads EMPTY. */
  catalogSlug: "claude-opus-4-7" as string | null,
  publicationQuery: { data: undefined as PublicationStateResponse | undefined },
  publicationQueryEnabled: false,
  publicationQueryIsError: false,
  publicationQueryIsFetching: false,
  /** Last `boundaryMessageId` the mocked `epic.chatPublicationState` read was
   *  issued with; `undefined` until a read has fired. */
  publicationQueryLastBoundaryMessageId: undefined as string | null | undefined,
  /** What the mocked query's subscribers hear, as a real query's observers
   *  do: a change to the result re-renders the dialog on its own. */
  publicationQueryVersion: 0,
  publicationQueryListeners: new Set<() => void>(),
  selectById: vi.fn<(hostId: string) => void>(),
  clientsByHostId: new Map<string, unknown>(),
  directoryHosts: [] as HostDirectoryEntry[],
  lastWorkspace: null as CapturedWorkspaceProps | null,
  cloneOwnerCalls: [] as readonly unknown[],
  /** What `useCloneSourceOwnerUserId` resolves to for this render. */
  cloneOwnerReturn: null as string | null,
  /** Where a fork of the source goes, as `sideConversationOf` answers it. */
  sideConversation:
    vi.fn<
      (epicId: string, chatId: string, hostId: string) => SideConversation
    >(),
  openForkedThread: vi.fn<(input: { readonly chatId: string }) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("@/lib/bots-in-tasks/start-thread", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bots-in-tasks/start-thread")>()),
  forkDestinationOf: dialogMocks.sideConversation,
  openForkedThread: dialogMocks.openForkedThread,
}));
vi.mock("sonner", () => ({ toast: { error: dialogMocks.toastError } }));

// The cloud's Traycer catalog, read only for a Traycer pick sent to a sandbox.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: (client: object | null) => {
    dialogMocks.lastCreateClient = client;
    return {
      mutate: (
        input: ChatForkCreateInput,
        options: ChatForkMutationOptions,
      ) => {
        dialogMocks.createVariables = {
          hostId: input.hostId,
          forkSource:
            input.forkSource.boundary === "assistantMessage"
              ? {
                  boundary: "assistantMessage",
                  sourceChatId: input.forkSource.sourceChatId,
                  assistantMessageId: input.forkSource.assistantMessageId,
                }
              : {
                  boundary: "latest",
                  sourceChatId: input.forkSource.sourceChatId,
                },
        };
        dialogMocks.createMutate(input, options);
      },
      isPending: dialogMocks.createPending,
      error: dialogMocks.createError,
      variables: dialogMocks.createVariables,
      reset: dialogMocks.createReset,
      data: null,
      isError: false,
      isSuccess: false,
      status: "idle",
    };
  },
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return dialogMocks.clientsByHostId.get(hostId) ?? null;
  },
}));

function subscribePublicationQuery(listener: () => void): () => void {
  dialogMocks.publicationQueryListeners.add(listener);
  return () => {
    dialogMocks.publicationQueryListeners.delete(listener);
  };
}

function getPublicationVersion(): number {
  return dialogMocks.publicationQueryVersion;
}

/** Changes the mocked query's result and re-renders its subscribers. */
function changePublicationQuery(update: () => void): void {
  act(() => {
    update();
    dialogMocks.publicationQueryVersion += 1;
    for (const listener of [...dialogMocks.publicationQueryListeners]) {
      listener();
    }
  });
}

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => dialogMocks.clientsByHostId.get(TAB_HOST_ID) ?? null,
    useHostBinding: () => ({
      directory: { selectById: dialogMocks.selectById },
    }),
  };
});

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: dialogMocks.directoryHosts }),
}));

vi.mock("@/hooks/chats/use-clone-source-owner", () => ({
  useCloneSourceOwnerUserId: (args: unknown) => {
    dialogMocks.cloneOwnerCalls = [...dialogMocks.cloneOwnerCalls, args];
    return dialogMocks.cloneOwnerReturn;
  },
}));

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => TAB_HOST_ID,
}));

// The attachment before a fork onto a team's host: passed straight through,
// so every fork here goes on to `epic.createChat` as it did before.
vi.mock(
  "@/hooks/epic/use-epic-attach-environment-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-attach-environment-mutation")
    >()),
    isAttachEnvironmentUnsupported: () => false,
    toastAttachEnvironmentNeedsOwnHost: () => undefined,
    useEpicAttachEnvironment: () => ({
      isPending: false,
      mutate: (
        _input: unknown,
        options: { readonly onSuccess: () => void },
      ) => {
        options.onSuccess();
      },
    }),
  }),
);

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly method?: string;
    readonly client?: unknown;
    readonly options?: { readonly enabled?: boolean } | null;
    readonly params:
      | { readonly boundaryMessageId: string | null | undefined }
      | undefined;
  }) => {
    // Every call subscribes, so a change to the publication result re-renders
    // the dialog as a real query's observer does.
    useSyncExternalStore(subscribePublicationQuery, getPublicationVersion);
    if (args.method === "host.status") {
      const enabled = args.options?.enabled ?? false;
      // Reverse the client back to its host so the set says WHICH rows are
      // being re-asked about, not merely that something is.
      for (const [hostId, client] of dialogMocks.clientsByHostId) {
        if (client !== args.client) continue;
        if (enabled) dialogMocks.capabilityProbeHostIds.add(hostId);
        else dialogMocks.capabilityProbeHostIds.delete(hostId);
      }
      return { data: undefined };
    }
    if (args.method === "providers.list") {
      if (dialogMocks.installingPi) return installingProvider;
      if (dialogMocks.agent === "opencode") return openCodeDownload;
      if (dialogMocks.agent === "pi") return installedPi;
      return {
        data: {
          providers: [
            {
              providerId: "claude-code",
              enabled: true,
              disabledBy: null,
              selected: { kind: "bundled" },
              candidates: [],
              auth: {
                status: "authenticated",
                badgeText: null,
                label: null,
                detail: null,
              },
              authPending: false,
              checkedAt: null,
              apiKey: { supported: false, configured: false, source: null },
              terminalAgentArgs: "",
              envOverrides: [],
              loginCapability: null,
              availabilityPending: false,
              nativeCapabilities: {
                supportedTabs: ["general", "env", "usage"],
                mcp: null,
                plugins: null,
                skills: null,
                modelProviders: null,
              },
              managedInstallState: null,
              versionVisibility: null,
              advisory: null,
              profiles: [
                {
                  profileId: "ambient",
                  kind: "ambient",
                  authType: "oauth",
                  label: "Terminal account",
                  auth: {
                    status: "authenticated",
                    badgeText: null,
                    label: null,
                    detail: null,
                  },
                  identity: null,
                  usageUpdatedAt: null,
                  rateLimitStatus: "unknown",
                  rateLimitLimitedScopes: null,
                  duplicateOfProfileId: null,
                  accentColor: null,
                  ambientDriftNotice: null,
                },
              ],
            },
          ],
        },
      };
    }
    if (args.method === "epic.chatPublicationState") {
      const enabled = args.options?.enabled ?? false;
      dialogMocks.publicationQueryEnabled = enabled;
      dialogMocks.publicationQueryLastBoundaryMessageId =
        args.params?.boundaryMessageId ?? null;
      // TanStack retains cached data when the observer is disabled, the
      // refetch errors, OR a stale query is refetching. The hook, not
      // the query object, must treat those as unknown — handing
      // `undefined` here would make those gates untestable.
      return {
        data: dialogMocks.publicationQuery.data,
        isError: dialogMocks.publicationQueryIsError,
        isFetching: dialogMocks.publicationQueryIsFetching,
      };
    }
    return { data: undefined };
  },
}));

vi.mock("@/components/home/pickers/harness-model-picker", () => ({
  HarnessModelPicker: () => (
    <button type="button" aria-label="Harness picker">
      Claude Opus
    </button>
  ),
}));

vi.mock("@/components/home/pickers/agent-mode-toggle", () => ({
  AgentModeToggle: () => (
    <button type="button" aria-label="Agent mode">
      Regular
    </button>
  ),
}));

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: (props: CapturedWorkspaceProps) => {
      dialogMocks.lastWorkspace = props;
      const refusals =
        props.hostScope.kind === "selected"
          ? props.hostScope.refusalByHostId
          : new Map<string, string>();
      const unselectableExceptHostId =
        props.hostScope.kind === "selected"
          ? props.hostScope.unselectableExceptHostId
          : null;
      const hosts = dialogMocks.directoryHosts;
      return (
        <div data-testid="fork-workspace-controls">
          {hosts.map((entry) => {
            const refusal = refusals.get(entry.hostId) ?? null;
            const inert =
              unselectableExceptHostId !== null &&
              entry.hostId !== unselectableExceptHostId;
            const disabled = refusal !== null || inert;
            // Inert leads: a class-level silence and a per-host word
            // cannot both be true of one row.
            const showRefusal = refusal !== null && !inert;
            return (
              <button
                key={entry.hostId}
                type="button"
                data-testid={`fork-host-${entry.hostId}`}
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  // If the dialog regresses to `kind: "active"`, a pick must
                  // hit the directory spy — that is the reported bug.
                  if (props.hostScope.kind === "selected") {
                    props.hostScope.onSelect(entry.hostId);
                    return;
                  }
                  if (props.hostScope.kind === "active") {
                    dialogMocks.selectById(entry.hostId);
                  }
                }}
              >
                {entry.label}
                {showRefusal ? (
                  <span data-testid={`fork-host-refusal-${entry.hostId}`}>
                    {refusal}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      );
    },
  }),
);

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: {
      harnesses: [
        {
          id: dialogMocks.agent,
          label: "Claude Code",
          available: true,
          error: null,
          modes: ["gui", "tui"],
          requiresApiKey: false,
          supportedPermissionModes: ["supervised"],
        },
      ],
    },
    isPending: false,
  }),
  useGuiHarnessModelsQueryForClient: () => ({
    // `undefined` is how the toolbar store learns the catalog is still LOADING
    // (`modelsLoaded = modelsQuery.data !== undefined`), which is the state a
    // retarget lands in before the new host's models arrive.
    data: dialogMocks.modelsLoaded
      ? {
          models:
            dialogMocks.catalogSlug === null
              ? []
              : [
                  {
                    harnessId: dialogMocks.agent,
                    slug: dialogMocks.catalogSlug,
                    label: "Claude Opus",
                    description: null,
                    contextWindow: null,
                    maxOutputTokens: null,
                    defaultReasoningEffort: null,
                    supportedReasoningEfforts: [],
                    defaultServiceTier: null,
                    supportedServiceTiers: [],
                    metadata: {},
                  },
                ],
        }
      : undefined,
    isError: dialogMocks.modelsFailed,
    isPending: !dialogMocks.modelsLoaded && !dialogMocks.modelsFailed,
  }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: { providers: [] },
    isFetching: false,
    isError: false,
  }),
}));

// A fork that stages no sandbox never asks the staged sign-in check anything.
vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

import { useAuthStore } from "@/stores/auth/auth-store";
import { ChatForkDialog, type ChatForkDialogTarget } from "../chat-fork-dialog";
import {
  pendingForkChatStagingKey,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

function buildHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = directoryEntry(hostId, hostId);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
    findHostById: (id) => (id === hostId ? entry : null),
  });
  // `bind()` died with the active slot (D17): address via a requester.
  return spine.createRequester(entry);
}

function directoryEntry(hostId: string, label: string): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "local",
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable",
  };
}

const TAB_HOST_CLIENT = buildHostClient(TAB_HOST_ID);
const OTHER_HOST_CLIENT = buildHostClient(OTHER_HOST_ID);
const UNKNOWN_HOST_CLIENT = buildHostClient(UNKNOWN_HOST_ID);
const OLD_HOST_CLIENT = buildHostClient(OLD_HOST_ID);
const ABSENT_HOST_CLIENT = buildHostClient(ABSENT_HOST_ID);

const SETTINGS_SEED: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const SOURCE_FOLDER = {
  path: "/repo/source",
  name: "source",
  repoIdentifier: null,
  hostId: null,
};

function forkTarget(
  overrides: Partial<ChatForkDialogTarget>,
): ChatForkDialogTarget {
  return {
    sourceChatId: "source-chat",
    sourceChatTitle: "Source chat",
    assistantMessageId: "assistant-message-1",
    parentId: null,
    settingsSeed: SETTINGS_SEED,
    workspaceSeed: {
      workspace: {
        folders: [SOURCE_FOLDER.path],
        folderInfoByPath: { [SOURCE_FOLDER.path]: SOURCE_FOLDER },
        primaryPath: SOURCE_FOLDER.path,
      },
      intent: {
        entries: [
          {
            kind: "local",
            workspacePath: SOURCE_FOLDER.path,
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    },
    initialHostId: null,
    onlyHostIds: null,
    stagedSandbox: null,
    carriesComposerDraft: false,
    ...overrides,
  };
}

function ignoreOpenChange(open: boolean): void {
  void open;
}

function renderDialog(
  target: ChatForkDialogTarget,
  onOpenChange: (open: boolean) => void,
): RenderResult {
  return render(
    <ChatForkDialog
      open
      target={target}
      epicId="epic-test"
      tabId="tab-test"
      onOpenChange={onOpenChange}
    />,
    { wrapper: WithTestQueryClient },
  );
}

function dialogProps(
  target: ChatForkDialogTarget,
  onOpenChange: (open: boolean) => void,
  open: boolean,
): {
  readonly open: boolean;
  readonly target: ChatForkDialogTarget;
  readonly epicId: string;
  readonly tabId: string;
  readonly onOpenChange: (open: boolean) => void;
} {
  return {
    open,
    target,
    epicId: "epic-test",
    tabId: "tab-test",
    onOpenChange,
  };
}

// Every call site here builds a target with an explicit assistantMessageId -
// `E_FORK_BOUNDARY_NOT_PUBLISHED` is scoped to the "assistantMessage" arm in
// production (`boundaryNotPublished` checks `boundary === "assistantMessage"`
// before anything else), so a null (latest-boundary) target has no equivalent
// to build here. The runtime check below is what lets this stay typed against
// the full `ChatForkDialogTarget` while still narrowing to the non-null
// `assistantMessageId` the "assistantMessage" variant requires.
function failedForkVariables(
  hostId: string,
  target: ChatForkDialogTarget,
): CreateVariables {
  const assistantMessageId = target.assistantMessageId;
  if (assistantMessageId === null) {
    throw new Error(
      "failedForkVariables is for an explicit-message target only",
    );
  }
  return {
    hostId,
    forkSource: {
      boundary: "assistantMessage",
      sourceChatId: target.sourceChatId,
      assistantMessageId,
    },
  };
}

function fillTitle(): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Fork agent title" }), {
    target: { value: "Sibling fork" },
  });
}

function forkButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Fork" });
}

async function submitFork(): Promise<ChatForkCreateInput> {
  fillTitle();
  fireEvent.click(forkButton());
  await waitFor(() => {
    expect(dialogMocks.createMutate).toHaveBeenCalled();
  });
  return dialogMocks.createMutate.mock.calls[0][0];
}

function selectedUnselectableExceptHostId(): string | null | undefined {
  const scope = dialogMocks.lastWorkspace?.hostScope;
  return scope?.kind === "selected"
    ? scope.unselectableExceptHostId
    : undefined;
}

function selectedRefusalWord(hostId: string): string | undefined {
  const scope = dialogMocks.lastWorkspace?.hostScope;
  return scope?.kind === "selected"
    ? scope.refusalByHostId.get(hostId)
    : undefined;
}

function selectedHostScopeHostId(): string | null {
  const scope = dialogMocks.lastWorkspace?.hostScope;
  return scope?.kind === "selected" ? scope.hostId : null;
}

function mayPickAtDispatch(hostId: string): boolean | undefined {
  const scope = dialogMocks.lastWorkspace?.hostScope;
  return scope?.kind === "selected"
    ? scope.canPickAtDispatch?.(hostId)
    : undefined;
}

/** The computers list, whose `hostId` row reports `version` once told to. */
function listReporting(
  hostId: string,
  version: string,
): { readonly report: () => void } {
  let reported = false;
  const listeners = new Set<() => void>();
  installHostConnectionRegistrySource({
    directory: {
      findById: (id) => {
        const entry = dialogMocks.directoryHosts.find(
          (host) => host.hostId === id,
        );
        if (entry === undefined) return null;
        return reported && id === hostId ? { ...entry, version } : entry;
      },
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    leases: null,
  });
  return {
    report: () => {
      reported = true;
      for (const listener of listeners) listener();
    },
  };
}

function advertiseSourcePublication(): void {
  recordNegotiatedHostManifest(TAB_HOST_ID, {
    "epic.createChat": { major: 1, minor: 1 },
    "epic.chatPublicationState": { major: 1, minor: 0 },
  });
}

function advertiseSourceWithoutPublication(): void {
  recordNegotiatedHostManifest(TAB_HOST_ID, {
    "epic.createChat": { major: 1, minor: 1 },
  });
}

function seedHostSlot(hostId: string, path: string): void {
  const stagingKey = pendingForkChatStagingKey(hostId, "epic-test");
  const folder = {
    path,
    name: path.split("/").pop() ?? path,
    repoIdentifier: null,
    hostId: null,
  };
  useSeededWorkspaceSnapshotStore.getState().setSnapshot(stagingKey, {
    folders: [folder.path],
    folderInfoByPath: { [folder.path]: folder },
    primaryPath: folder.path,
  });
  useWorktreeIntentStagingStore.getState().setIntent(stagingKey, {
    entries: [
      {
        kind: "local",
        workspacePath: folder.path,
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  });
}

describe("ChatForkDialog cross-host routing", () => {
  beforeEach(() => {
    useSurfaceHostSelectionStore.setState({ selections: {} });
    dialogMocks.createMutate.mockReset();
    dialogMocks.sideConversation.mockReset();
    dialogMocks.sideConversation.mockReturnValue({ kind: "fork" });
    dialogMocks.openForkedThread.mockReset();
    dialogMocks.toastError.mockReset();
    dialogMocks.selectById.mockReset();
    dialogMocks.lastCreateClient = null;
    dialogMocks.createPending = false;
    dialogMocks.createError = null;
    dialogMocks.createVariables = null;
    dialogMocks.createReset.mockReset();
    dialogMocks.createReset.mockImplementation(() => {
      dialogMocks.createError = null;
      dialogMocks.createVariables = null;
    });
    dialogMocks.capabilityProbeHostIds.clear();
    dialogMocks.modelsLoaded = true;
    dialogMocks.modelsFailed = false;
    dialogMocks.agent = "claude";
    dialogMocks.catalogSlug = SETTINGS_SEED.model;
    dialogMocks.publicationQuery = { data: undefined };
    dialogMocks.publicationQueryEnabled = false;
    dialogMocks.publicationQueryIsError = false;
    dialogMocks.publicationQueryIsFetching = false;
    dialogMocks.publicationQueryLastBoundaryMessageId = undefined;
    dialogMocks.publicationQueryListeners.clear();
    dialogMocks.lastWorkspace = null;
    dialogMocks.cloneOwnerCalls = [];
    dialogMocks.cloneOwnerReturn = null;
    dialogMocks.clientsByHostId.clear();
    dialogMocks.clientsByHostId.set(TAB_HOST_ID, TAB_HOST_CLIENT);
    dialogMocks.clientsByHostId.set(OTHER_HOST_ID, OTHER_HOST_CLIENT);
    dialogMocks.clientsByHostId.set(UNKNOWN_HOST_ID, UNKNOWN_HOST_CLIENT);
    dialogMocks.clientsByHostId.set(OLD_HOST_ID, OLD_HOST_CLIENT);
    dialogMocks.clientsByHostId.set(ABSENT_HOST_ID, ABSENT_HOST_CLIENT);
    dialogMocks.directoryHosts = [
      directoryEntry(TAB_HOST_ID, "Tab host"),
      directoryEntry(OTHER_HOST_ID, "Other host"),
      directoryEntry(UNKNOWN_HOST_ID, "Unknown host"),
      directoryEntry(OLD_HOST_ID, "Old host"),
      directoryEntry(ABSENT_HOST_ID, "Absent host"),
    ];
    recordNegotiatedHostManifest(OTHER_HOST_ID, {
      "epic.createChat": { major: 1, minor: 1 },
    });
    recordNegotiatedHostManifest(OLD_HOST_ID, {
      "epic.createChat": { major: 1, minor: 0 },
    });
    recordNegotiatedHostManifest(ABSENT_HOST_ID, {
      "epic.listChats": { major: 1, minor: 0 },
    });
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSeededWorkspaceSnapshotStore.getState().resetForTests();
  });

  afterEach(() => {
    resetNegotiatedManifests();
    resetHostConnectionRegistryForTest();
    useWorktreeIntentStagingStore.getState().resetForTests();
    useSeededWorkspaceSnapshotStore.getState().resetForTests();
    useSelectionAuthorityStore.getState().reset();
    cleanup();
  });

  it("same-host default: payload hostId is the tab host and create uses the tab client", async () => {
    renderDialog(forkTarget({}), ignoreOpenChange);

    const request = await submitFork();
    expect(request.hostId).toBe(TAB_HOST_ID);
    expect(dialogMocks.lastCreateClient).toBe(TAB_HOST_CLIENT);
    expect(dialogMocks.selectById).not.toHaveBeenCalled();
    expect(request.forkSource.sourceOwnerUserId).toBeNull();
  });

  describe("a fork of a bot's or a thread's chat", () => {
    const BOT_CHAT_ID = "bot-chat-1";

    it("on the bot's host is a thread of the bot, parented to it, beside the fork source, and opens as a thread", async () => {
      dialogMocks.sideConversation.mockReturnValue({
        kind: "thread",
        botChatId: BOT_CHAT_ID,
      });
      const onOpenChange = vi.fn();
      renderDialog(forkTarget({}), onOpenChange);

      const request = await submitFork();

      expect(dialogMocks.sideConversation).toHaveBeenCalledWith(
        "epic-test",
        "source-chat",
        TAB_HOST_ID,
      );
      expect(request.parentId).toBe(BOT_CHAT_ID);
      expect(request.thread).toEqual({
        botChatId: BOT_CHAT_ID,
        anchorMessageId: null,
        anchorAt: null,
      });
      expect(request.forkSource.sourceChatId).toBe("source-chat");

      act(() => {
        dialogMocks.createMutate.mock.calls[0][1].onSuccess({
          chatId: "forked-thread-1",
        });
      });
      expect(dialogMocks.openForkedThread).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "epic-test",
          chatId: "forked-thread-1",
          hostId: TAB_HOST_ID,
          name: "Sibling fork",
        }),
      );
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it.each([
      { side: { kind: "fork" } as const, pinAfter: undefined },
      {
        side: { kind: "thread", botChatId: "bot-chat-1" } as const,
        pinAfter: OTHER_HOST_ID,
      },
    ])(
      "an accepted $side.kind leaves the task's pin as $pinAfter",
      async ({ side, pinAfter }) => {
        dialogMocks.sideConversation.mockReturnValue(side);
        const pinKey = newBotSurfaceKey("epic-test");
        useSurfaceHostSelectionStore.setState({
          selections: { [pinKey]: OTHER_HOST_ID },
        });
        renderDialog(forkTarget({}), ignoreOpenChange);
        await submitFork();
        expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
          OTHER_HOST_ID,
        );

        act(() => {
          dialogMocks.createMutate.mock.calls[0][1].onSuccess({
            chatId: "forked-1",
          });
        });

        expect(useSurfaceHostSelectionStore.getState().selections[pinKey]).toBe(
          pinAfter,
        );
      },
    );

    it("on another host asks where the fork goes for that host, and sends no thread when it is a plain fork", async () => {
      renderDialog(forkTarget({}), ignoreOpenChange);
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

      const request = await submitFork();

      expect(dialogMocks.sideConversation).toHaveBeenLastCalledWith(
        "epic-test",
        "source-chat",
        OTHER_HOST_ID,
      );
      expect(request.thread).toBeUndefined();
      expect(request.parentId).toBeNull();
    });

    it("refused shows the notice and creates nothing", () => {
      dialogMocks.sideConversation.mockReturnValue({
        kind: "refused",
        message: "You can't write to this bot right now.",
      });
      renderDialog(forkTarget({}), ignoreOpenChange);

      fillTitle();
      fireEvent.click(forkButton());

      expect(dialogMocks.toastError).toHaveBeenCalledWith(
        "You can't write to this bot right now.",
      );
      expect(dialogMocks.createMutate).not.toHaveBeenCalled();
    });
  });

  it("picking another host never calls directory.selectById and submits on that host's client", async () => {
    renderDialog(forkTarget({}), ignoreOpenChange);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

    expect(dialogMocks.selectById).not.toHaveBeenCalled();
    expect(dialogMocks.lastWorkspace?.hostScope.kind).toBe("selected");

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
    expect(dialogMocks.lastCreateClient).toBe(OTHER_HOST_CLIENT);
    expect(dialogMocks.selectById).not.toHaveBeenCalled();
  });

  it("checks the destination default pack even inside a line 1 chat", () => {
    dialogMocks.agent = "opencode";
    const target = forkTarget({
      settingsSeed: { ...SETTINGS_SEED, harnessId: "opencode" },
    });
    render(
      <ChatOpencodeLineContext value={1}>
        <ChatForkDialog {...dialogProps(target, ignoreOpenChange, true)} />
      </ChatOpencodeLineContext>,
      { wrapper: WithTestQueryClient },
    );
    fillTitle();
    expect(forkButton().disabled).toBe(true);
  });
  it("keeps the cross-host fallback for an installed Pi missing the source model", async () => {
    dialogMocks.agent = "pi";
    dialogMocks.catalogSlug = "other-model";
    renderDialog(
      forkTarget({ settingsSeed: { ...SETTINGS_SEED, harnessId: "pi" } }),
      ignoreOpenChange,
    );
    fillTitle();
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(forkButton().disabled).toBe(false);
    const request = await submitFork();
    expect(request.settings.model).toBe("other-model");
  });
  it("holds the saved model for a same-host fork while its pack is waiting for discovery", () => {
    dialogMocks.installingPi = true;
    try {
      renderDialog(
        forkTarget({
          settingsSeed: {
            ...SETTINGS_SEED,
            harnessId: "pi",
            model: "saved-model",
          },
        }),
        ignoreOpenChange,
      );
      fillTitle();
      expect(forkButton().disabled).toBe(true);
    } finally {
      dialogMocks.installingPi = false;
    }
  });
  it("an unknown handshake does not render needs-update and leaves the row selectable", async () => {
    renderDialog(forkTarget({}), ignoreOpenChange);

    const unknownRow = screen.getByTestId(`fork-host-${UNKNOWN_HOST_ID}`);
    expect(unknownRow instanceof HTMLButtonElement && unknownRow.disabled).toBe(
      false,
    );
    expect(
      screen.queryByTestId(`fork-host-refusal-${UNKNOWN_HOST_ID}`),
    ).toBeNull();
    expect(unknownRow.textContent).not.toContain("needs update");

    fireEvent.click(unknownRow);
    fillTitle();
    expect(forkButton().disabled).toBe(false);
    const request = await submitFork();
    expect(request.hostId).toBe(UNKNOWN_HOST_ID);
  });

  it("a 1.0 host and a negotiated-absent host are disabled with needs update", () => {
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    const oldRow = screen.getByTestId(`fork-host-${OLD_HOST_ID}`);
    const absentRow = screen.getByTestId(`fork-host-${ABSENT_HOST_ID}`);
    expect(oldRow instanceof HTMLButtonElement && oldRow.disabled).toBe(true);
    expect(absentRow instanceof HTMLButtonElement && absentRow.disabled).toBe(
      true,
    );
    expect(
      screen.getByTestId(`fork-host-refusal-${OLD_HOST_ID}`).textContent,
    ).toContain("needs update");
    expect(
      screen.getByTestId(`fork-host-refusal-${ABSENT_HOST_ID}`).textContent,
    ).toContain("needs update");
    expect(forkButton().disabled).toBe(false);
    // hostRefused is per-row: the remote CLASS stays selectable. Folding
    // this into unselectableExceptHostId would disable every remote for one
    // old host.
    expect(selectedUnselectableExceptHostId()).toBeNull();
  });

  it.each([
    ["another computer", UNKNOWN_HOST_ID, "Unknown host"],
    ["the chat's own computer", TAB_HOST_ID, "Tab host"],
  ])(
    "refuses %s, already chosen, once it is known to need an update",
    (_which, hostId, label) => {
      const list = listReporting(hostId, "1.5.4");
      renderDialog(forkTarget({}), ignoreOpenChange);
      fireEvent.click(screen.getByTestId(`fork-host-${hostId}`));
      fillTitle();
      expect(forkButton().disabled).toBe(false);
      expect(mayPickAtDispatch(hostId)).toBe(true);

      act(() => {
        list.report();
      });

      expect(selectedHostScopeHostId()).toBe(hostId);
      expect(selectedRefusalWord(hostId)).toBe("needs update");
      expect(mayPickAtDispatch(hostId)).toBe(false);
      expect(forkButton().disabled).toBe(true);
      expect(
        screen.getByText(
          `${label} runs an older Traycer. Update Traycer there to use it from here.`,
        ),
      ).toBeTruthy();
    },
  );

  it("folders staged against host A never reach a submit against host B", async () => {
    seedHostSlot(TAB_HOST_ID, "/repo/on-tab");
    seedHostSlot(OTHER_HOST_ID, "/repo/on-other");
    renderDialog(forkTarget({}), ignoreOpenChange);

    const sameHost = await submitFork();
    expect(sameHost.hostId).toBe(TAB_HOST_ID);
    expect(sameHost.worktreeIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/on-tab",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });

    dialogMocks.createMutate.mockReset();
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    const crossHost = await submitFork();
    expect(crossHost.hostId).toBe(OTHER_HOST_ID);
    expect(crossHost.worktreeIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/on-other",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });
  });

  it("closing the dialog clears every host slot it staged into", () => {
    renderDialog(forkTarget({}), ignoreOpenChange);
    seedHostSlot(TAB_HOST_ID, "/repo/on-tab");
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    seedHostSlot(OTHER_HOST_ID, "/repo/on-other");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(useWorktreeIntentStagingStore.getState().intentByKey).toEqual({});
    expect(useSeededWorkspaceSnapshotStore.getState().snapshotByKey).toEqual(
      {},
    );
  });

  it("cross-host resets the workspace to an empty seed and explains folder and provider-session locality", async () => {
    renderDialog(forkTarget({}), ignoreOpenChange);

    const secondChat = screen.getByText(
      "Creates a second bot there. This one stays where it is.",
    );
    expect(secondChat.tagName).toBe("P");
    expect(secondChat.nextElementSibling).toBe(
      screen.getByTestId("fork-workspace-controls"),
    );
    expect(dialogMocks.lastWorkspace?.layout).toBe("stacked");
    expect(screen.queryByLabelText("Run location")).toBeNull();
    expect(screen.queryByText(/provider session stays/)).toBeNull();
    expect(dialogMocks.lastWorkspace?.workspaceSeed).toEqual(
      expect.objectContaining({
        folders: [SOURCE_FOLDER.path],
      }),
    );
    expect(dialogMocks.lastWorkspace?.workspaceSeed).not.toBeNull();
    fillTitle();

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

    expect(dialogMocks.lastWorkspace?.workspaceSeed).toEqual(
      emptyLandingDraftWorkspaceSnapshot(),
    );
    expect(dialogMocks.lastWorkspace?.workspaceSeed).not.toBeNull();
    expect(dialogMocks.lastWorkspace?.seedIntent).toBeNull();
    const folder = screen.getByTestId("chat-fork-folder-notice");
    const session = screen.getByTestId("chat-fork-provider-session");
    expect(folder.tagName).toBe("P");
    expect(session.tagName).toBe("P");
    expect(folder.textContent).toBe(
      "Folder paths don't travel between computers - pick this host's folder for the fork.",
    );
    expect(session.textContent).toBe(
      "The fork copies the transcript; the provider session stays on the source computer.",
    );
    expect(folder.contains(session)).toBe(false);
    expect(forkButton().disabled).toBe(false);

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
  });

  it("B → C → B restores B's retained folders, not a fresh empty seed", async () => {
    seedHostSlot(OTHER_HOST_ID, "/repo/on-b");
    renderDialog(forkTarget({}), ignoreOpenChange);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(dialogMocks.lastWorkspace?.workspaceSeed?.folders).toEqual([
      "/repo/on-b",
    ]);

    fireEvent.click(screen.getByTestId(`fork-host-${UNKNOWN_HOST_ID}`));
    expect(dialogMocks.lastWorkspace?.workspaceSeed).toEqual(
      emptyLandingDraftWorkspaceSnapshot(),
    );

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    // Ablation: a manufactured-per-visit empty seed would pass "some seed
    // exists" and fail this — B's folder must still be the seed.
    expect(dialogMocks.lastWorkspace?.workspaceSeed?.folders).toEqual([
      "/repo/on-b",
    ]);

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
    expect(request.worktreeIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/on-b",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });
  });

  it("A → B → A restores the source host's retained folders, not the chat seed", async () => {
    // A folder the source chat never had. Re-deriving from
    // `target.workspaceSeed` on the way back would restore `/repo/source`
    // and this would fail.
    seedHostSlot(TAB_HOST_ID, "/repo/added-on-a");
    renderDialog(forkTarget({}), ignoreOpenChange);

    expect(dialogMocks.lastWorkspace?.workspaceSeed?.folders).toEqual([
      "/repo/added-on-a",
    ]);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    fireEvent.click(screen.getByTestId(`fork-host-${TAB_HOST_ID}`));

    expect(dialogMocks.lastWorkspace?.workspaceSeed?.folders).toEqual([
      "/repo/added-on-a",
    ]);
    expect(dialogMocks.lastWorkspace?.workspaceSeed?.folders).not.toEqual([
      SOURCE_FOLDER.path,
    ]);

    const request = await submitFork();
    expect(request.hostId).toBe(TAB_HOST_ID);
    expect(request.worktreeIntent).toEqual({
      entries: [
        {
          kind: "local",
          workspacePath: "/repo/added-on-a",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    });
  });

  it("a loading catalog blocks a CROSS-HOST fork but not a same-host one", () => {
    // The retarget window: the toolbar store still carries the source host's
    // slug while the newly-selected host's models are in flight. Submitting
    // there sends a model the target may not provide.
    dialogMocks.modelsLoaded = false;
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    // Same-host is unaffected - the slug came from THIS host's memory, and the
    // memory write gate is catalog confirmation itself, so it was confirmed when
    // it was recorded. Requiring confirmation again here would disable a fork
    // whenever the models query merely detaches, with no way back.
    expect(forkButton().disabled).toBe(false);

    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind).toBe("selected");
    if (scope?.kind === "selected") {
      act(() => {
        scope.onSelect(OTHER_HOST_ID);
      });
    }

    expect(forkButton().disabled).toBe(true);
  });

  it("a catalog read that FAILED blocks a CROSS-HOST fork but not a same-host one", () => {
    dialogMocks.modelsLoaded = false;
    dialogMocks.modelsFailed = true;
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    expect(forkButton().disabled).toBe(false);

    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind).toBe("selected");
    if (scope?.kind === "selected") {
      act(() => {
        scope.onSelect(OTHER_HOST_ID);
      });
    }

    expect(forkButton().disabled).toBe(true);
  });

  it("a loaded catalog that lacks the source model does not block a CROSS-HOST fork, and the fork sends the row the picker shows", async () => {
    // The target host answered with a catalog that never lists the source
    // chat's model. The picker presents the catalog's first row in its place
    // without persisting it, and Fork goes by that row: the fork is created
    // with the model on screen rather than held shut on the delisted one.
    dialogMocks.catalogSlug = "claude-sonnet-5";
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind).toBe("selected");
    if (scope?.kind === "selected") {
      act(() => {
        scope.onSelect(OTHER_HOST_ID);
      });
    }

    expect(forkButton().disabled).toBe(false);
    const input = await submitFork();
    expect(input.hostId).toBe(OTHER_HOST_ID);
    expect(input.settings.model).toBe("claude-sonnet-5");
  });

  it.each([true, false])(
    "the fork carries the source chat's saved Ultracode request (%s) into the created chat's settings",
    async (saved) => {
      renderDialog(
        forkTarget({ settingsSeed: { ...SETTINGS_SEED, ultracode: saved } }),
        ignoreOpenChange,
      );

      const input = await submitFork();

      expect(input.settings.model).toBe(SETTINGS_SEED.model);
      expect(input.settings.ultracode).toBe(saved);
    },
  );

  it("a catalog that loads EMPTY still blocks a CROSS-HOST fork", () => {
    // No first row to present: the slug resolves to "", which the store also
    // reports as a substitution, and `chatRunSettingsSchema` refuses an empty
    // model. The gate has to hold on the slug, not only on the catalog answer.
    dialogMocks.catalogSlug = null;
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind).toBe("selected");
    if (scope?.kind === "selected") {
      act(() => {
        scope.onSelect(OTHER_HOST_ID);
      });
    }

    expect(forkButton().disabled).toBe(true);
  });

  it("a 1.0 refusal flips to selectable after the host is recorded at 1.1, with no interaction", () => {
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    // Live from the moment the dialog opens, against a row nobody selected.
    //
    // This is the whole fix: a refused row is `aria-disabled`, so it can NEVER
    // become `selectedHostId` - a probe gated on the selected host's refusal
    // could only ever re-ask about the source host, and the target wearing the
    // "needs update" word would keep it forever, because the reads that would
    // re-handshake are the ones its own refusal turned off. The previous
    // spelling of this test had to reach past the UI and call `onSelect`
    // directly to see the probe at all, which was the defect stated as a
    // workaround.
    expect(dialogMocks.capabilityProbeHostIds.has(OLD_HOST_ID)).toBe(true);
    // The 1.1 host is not re-asked about - only the ones with something to
    // learn - so this is a bounded refresh rather than a read per row.
    expect(dialogMocks.capabilityProbeHostIds.has(OTHER_HOST_ID)).toBe(false);

    const oldRow = screen.getByTestId(`fork-host-${OLD_HOST_ID}`);
    expect(oldRow instanceof HTMLButtonElement && oldRow.disabled).toBe(true);
    expect(
      screen.getByTestId(`fork-host-refusal-${OLD_HOST_ID}`).textContent,
    ).toContain("needs update");

    // Cleared so the next render's probes repopulate it, and the assertions
    // below describe what is live AFTER the upgrade rather than ever having
    // been live. Unmounting cannot retract an entry on its own: a probe that
    // stops rendering simply stops calling the mocked hook.
    dialogMocks.capabilityProbeHostIds.clear();
    act(() => {
      recordNegotiatedHostManifest(OLD_HOST_ID, {
        "epic.createChat": { major: 1, minor: 1 },
      });
    });

    const upgraded = screen.getByTestId(`fork-host-${OLD_HOST_ID}`);
    expect(upgraded instanceof HTMLButtonElement && upgraded.disabled).toBe(
      false,
    );
    expect(screen.queryByTestId(`fork-host-refusal-${OLD_HOST_ID}`)).toBeNull();
    expect(forkButton().disabled).toBe(false);
    // The healed row stops being re-asked about; the still-refused one does not.
    // A single "is any probe live" flag could not tell these apart, and would
    // read as `true` here for the wrong reason.
    expect(dialogMocks.capabilityProbeHostIds.has(OLD_HOST_ID)).toBe(false);
    expect(dialogMocks.capabilityProbeHostIds.has(ABSENT_HOST_ID)).toBe(true);
  });

  it("keeps the dialog open on E_FORK_BOUNDARY_NOT_PUBLISHED and scopes the notice to that host", () => {
    const target = forkTarget({});
    const onOpenChange = vi.fn();
    const view = renderDialog(target, onOpenChange);
    dialogMocks.createError = { code: "E_FORK_BOUNDARY_NOT_PUBLISHED" };
    dialogMocks.createVariables = failedForkVariables(OTHER_HOST_ID, target);
    view.rerender(
      <ChatForkDialog {...dialogProps(target, onOpenChange, true)} />,
    );

    // Default selection is the tab host. The refusal was earned against the
    // other host, so the notice must not appear here — a same-host fork is
    // served from the local store and no publication is involved.
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    const notice = screen.getByTestId("chat-fork-boundary-not-published");
    expect(notice.textContent).toContain(
      "Still syncing this turn to the cloud — retry shortly.",
    );
    expect(
      screen.queryByRole("textbox", { name: "Fork agent title" }),
    ).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId(`fork-host-${TAB_HOST_ID}`));
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(
      screen.queryByTestId("chat-fork-boundary-not-published"),
    ).not.toBeNull();
  });

  it("does not show the boundary notice for any other error code", () => {
    const target = forkTarget({});
    const view = renderDialog(target, ignoreOpenChange);
    dialogMocks.createError = { code: "RPC_ERROR" };
    dialogMocks.createVariables = failedForkVariables(OTHER_HOST_ID, target);
    view.rerender(
      <ChatForkDialog {...dialogProps(target, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();
  });

  it("drops M1's boundary notice when the dialog reopens on M2 at the same host", () => {
    const first = forkTarget({ assistantMessageId: "assistant-m1" });
    const second = forkTarget({ assistantMessageId: "assistant-m2" });
    const view = renderDialog(first, ignoreOpenChange);
    dialogMocks.createError = { code: "E_FORK_BOUNDARY_NOT_PUBLISHED" };
    dialogMocks.createVariables = failedForkVariables(OTHER_HOST_ID, first);
    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(
      screen.queryByTestId("chat-fork-boundary-not-published"),
    ).not.toBeNull();

    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, false)} />,
    );
    expect(dialogMocks.createReset).toHaveBeenCalled();

    view.rerender(
      <ChatForkDialog {...dialogProps(second, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();
  });

  it("hides M1's notice on M2 from the boundary clause even when reset does not clear", () => {
    // Ablation: reset is a no-op. If the notice is gone, only the
    // sourceChatId/assistantMessageId match can be responsible.
    dialogMocks.createReset.mockImplementation(() => undefined);

    const first = forkTarget({ assistantMessageId: "assistant-m1" });
    const second = forkTarget({ assistantMessageId: "assistant-m2" });
    const view = renderDialog(first, ignoreOpenChange);
    dialogMocks.createError = { code: "E_FORK_BOUNDARY_NOT_PUBLISHED" };
    dialogMocks.createVariables = failedForkVariables(OTHER_HOST_ID, first);
    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(
      screen.queryByTestId("chat-fork-boundary-not-published"),
    ).not.toBeNull();

    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, false)} />,
    );
    view.rerender(
      <ChatForkDialog {...dialogProps(second, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

    expect(dialogMocks.createError).toEqual({
      code: "E_FORK_BOUNDARY_NOT_PUBLISHED",
    });
    expect(dialogMocks.createVariables).toEqual(
      failedForkVariables(OTHER_HOST_ID, first),
    );
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();
  });

  it("clears a same-target reopen because reset dropped the previous evidence", () => {
    const first = forkTarget({ assistantMessageId: "assistant-m1" });
    const view = renderDialog(first, ignoreOpenChange);
    dialogMocks.createError = { code: "E_FORK_BOUNDARY_NOT_PUBLISHED" };
    dialogMocks.createVariables = failedForkVariables(OTHER_HOST_ID, first);
    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(
      screen.queryByTestId("chat-fork-boundary-not-published"),
    ).not.toBeNull();

    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, false)} />,
    );
    expect(dialogMocks.createReset).toHaveBeenCalled();
    expect(dialogMocks.createError).toBeNull();
    expect(dialogMocks.createVariables).toBeNull();

    view.rerender(
      <ChatForkDialog {...dialogProps(first, ignoreOpenChange, true)} />,
    );
    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    expect(screen.queryByTestId("chat-fork-boundary-not-published")).toBeNull();
  });

  it("unpublished chat: one dialog notice, silent remote rows, class inert, inert click is a no-op", () => {
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    const notices = screen.getAllByTestId("chat-fork-publication-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toContain(
      "This agent hasn't been backed up yet, so another computer can't read its history.",
    );

    // Ablation: the class-level inertness is NOT a per-row refusal. If the
    // notice were stamped onto each host, this would fail.
    expect(selectedRefusalWord(OTHER_HOST_ID)).toBeUndefined();
    expect(selectedRefusalWord(UNKNOWN_HOST_ID)).toBeUndefined();
    expect(
      screen.queryByTestId(`fork-host-refusal-${OTHER_HOST_ID}`),
    ).toBeNull();
    expect(
      screen.queryByTestId(`fork-host-refusal-${UNKNOWN_HOST_ID}`),
    ).toBeNull();
    expect(selectedUnselectableExceptHostId()).toBe(TAB_HOST_ID);

    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    const unknownRow = screen.getByTestId(`fork-host-${UNKNOWN_HOST_ID}`);
    const tabRow = screen.getByTestId(`fork-host-${TAB_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      true,
    );
    expect(unknownRow instanceof HTMLButtonElement && unknownRow.disabled).toBe(
      true,
    );
    expect(tabRow instanceof HTMLButtonElement && tabRow.disabled).toBe(false);
    // Selection is still the tab host. A local fork is served from the store
    // tier, so Fork stays enabled — blocking it would be a cloud fact
    // refusing a local submit.
    expect(forkButton().disabled).toBe(false);

    // An inert remote cannot become the target. fireEvent still delivers
    // the click; the mock must refuse it the way a real row would.
    fireEvent.click(otherRow);
    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind === "selected" ? scope.hostId : null).toBe(TAB_HOST_ID);
    expect(dialogMocks.createMutate).not.toHaveBeenCalled();
  });

  it("boundarySyncing: notice speaks, rows stay selectable, submit is blocked", () => {
    // Clicking OTHER_HOST_ID makes this a CROSS-HOST fork, and
    // `chatForkTargetVerdict` only reaches the `boundaryUncovered` arm (→
    // `boundarySyncing`) when `isCrossHost` is true — a same-host fork
    // short-circuits to `allowed` before this check ever runs (see the
    // sibling first-paint test below, which stays same-host). `boundarySyncing`
    // is no longer exempt from `verdictAllowsSubmit`: the host's coverage
    // check is presence-only, so an uncovered boundary can be ACCEPTED and
    // seed a truncated turn, and submit must block on it like every other
    // refusal now.
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: true,
        boundaryCovered: false,
        publishedThroughTs: 1_700_000_000_000,
      },
    };
    renderDialog(forkTarget({}), ignoreOpenChange);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    fillTitle();

    const notice = screen.getByTestId("chat-fork-publication-notice");
    expect(notice.textContent).toContain(
      "Still syncing this turn to the cloud — forking to another computer unlocks as soon as it lands.",
    );
    expect(selectedUnselectableExceptHostId()).toBeNull();
    expect(selectedRefusalWord(OTHER_HOST_ID)).toBeUndefined();

    // The distinction this state carries is over the ROW, not the button:
    // the row stays selectable because nothing is wrong with the host and
    // the wait is seconds long, so killing the row would throw away the
    // configuration the user is about to be allowed to submit.
    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      false,
    );
    expect(forkButton().disabled).toBe(true);

    fireEvent.click(forkButton());
    expect(dialogMocks.createMutate).not.toHaveBeenCalled();
  });

  it("boundarySyncing sentence is on first paint with no host selected", () => {
    // Sibling of the unpublished first-paint case. The class resolver
    // (`chatForkRemoteClassState`) returns `syncing` with no `isCrossHost`
    // input, so the sentence must not wait for a highlight.
    //
    // No host is selected here, so the highlighted target is the tab's own
    // host and this is a SAME-HOST fork. `chatForkTargetVerdict` short-
    // circuits `!isCrossHost` to `{ kind: "allowed" }` before it ever looks
    // at `publication` (chat-fork-target.ts:403), so the submit gate never
    // sees `boundarySyncing` here and the button stays enabled — unlike the
    // sibling test above, which selects OTHER_HOST_ID, makes the fork
    // cross-host, and gets blocked. The two are not contradicting each
    // other: this pair is what pins the same-host exemption.
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: true,
        boundaryCovered: false,
        publishedThroughTs: 1_700_000_000_000,
      },
    };
    renderDialog(forkTarget({}), ignoreOpenChange);
    fillTitle();

    const notice = screen.getByTestId("chat-fork-publication-notice");
    expect(notice.textContent).toContain(
      "Still syncing this turn to the cloud — forking to another computer unlocks as soon as it lands.",
    );
    expect(selectedUnselectableExceptHostId()).toBeNull();
    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      false,
    );
    expect(forkButton().disabled).toBe(false);
  });

  it("a source host that does not advertise the method issues no request and stays post-A4", async () => {
    // Ablation: the mock is primed with unpublished. If a request were
    // issued, remotes would go inert and this submit would fail. Passing
    // therefore credits the capability gate, not "data happened to be unknown".
    advertiseSourceWithoutPublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    renderDialog(forkTarget({}), ignoreOpenChange);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    fillTitle();

    expect(dialogMocks.publicationQueryEnabled).toBe(false);
    expect(screen.queryByTestId("chat-fork-publication-notice")).toBeNull();
    expect(selectedUnselectableExceptHostId()).toBeNull();

    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      false,
    );
    expect(forkButton().disabled).toBe(false);

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
  });

  it("unpublished is known on first paint with no remote host selected", () => {
    // Ablation: the old gate keyed `enabled` on `isCrossHost`, so this
    // moment — default selection is the tab host — would have
    // `publicationQueryEnabled === false` and no notice. Passing here
    // credits `hasRemoteHostOption`, not a later click.
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    renderDialog(forkTarget({}), ignoreOpenChange);

    expect(dialogMocks.publicationQueryEnabled).toBe(true);
    const notices = screen.getAllByTestId("chat-fork-publication-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].textContent).toContain(
      "This agent hasn't been backed up yet, so another computer can't read its history.",
    );
    expect(selectedUnselectableExceptHostId()).toBe(TAB_HOST_ID);
    expect(selectedRefusalWord(OTHER_HOST_ID)).toBeUndefined();
    expect(
      screen.queryByTestId(`fork-host-refusal-${OTHER_HOST_ID}`),
    ).toBeNull();
    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      true,
    );
    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind === "selected" ? scope.hostId : null).toBe(TAB_HOST_ID);

    // A 1.0 / negotiated-absent row is still in the directory. Inert
    // leads, so those rows must not also carry "needs update".
    const oldRow = screen.getByTestId(`fork-host-${OLD_HOST_ID}`);
    const absentRow = screen.getByTestId(`fork-host-${ABSENT_HOST_ID}`);
    expect(oldRow instanceof HTMLButtonElement && oldRow.disabled).toBe(true);
    expect(absentRow instanceof HTMLButtonElement && absentRow.disabled).toBe(
      true,
    );
    expect(screen.queryByTestId(`fork-host-refusal-${OLD_HOST_ID}`)).toBeNull();
    expect(
      screen.queryByTestId(`fork-host-refusal-${ABSENT_HOST_ID}`),
    ).toBeNull();
  });

  it("a single-host account does not ask publication and does not inert anything", () => {
    // Ablation: primed unpublished. If `enabled` were only
    // `activeWorkspaceTarget !== null`, the query would fire and this
    // would still look quiet only because the same-host verdict
    // short-circuits — `publicationQueryEnabled === false` is the
    // half that pins the RPC staying off.
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    dialogMocks.directoryHosts = [directoryEntry(TAB_HOST_ID, "Tab host")];
    renderDialog(forkTarget({}), ignoreOpenChange);

    expect(dialogMocks.publicationQueryEnabled).toBe(false);
    expect(screen.queryByTestId("chat-fork-publication-notice")).toBeNull();
    expect(selectedUnselectableExceptHostId()).toBeNull();
    const tabRow = screen.getByTestId(`fork-host-${TAB_HOST_ID}`);
    expect(tabRow instanceof HTMLButtonElement && tabRow.disabled).toBe(false);
  });

  it("a cached unpublished answer is unknown once the query is disabled or errors", () => {
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    const target = forkTarget({});
    renderDialog(target, ignoreOpenChange);
    expect(screen.getByTestId("chat-fork-publication-notice")).not.toBeNull();
    expect(selectedUnselectableExceptHostId()).toBe(TAB_HOST_ID);

    changePublicationQuery(() => {
      dialogMocks.publicationQueryIsError = true;
    });

    expect(dialogMocks.publicationQuery.data?.published).toBe(false);
    expect(screen.queryByTestId("chat-fork-publication-notice")).toBeNull();
    expect(selectedUnselectableExceptHostId()).toBeNull();
    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      false,
    );
  });

  it("selecting a remote then learning unpublished disables Fork", () => {
    advertiseSourcePublication();
    const target = forkTarget({});
    renderDialog(target, ignoreOpenChange);

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
    fillTitle();
    expect(forkButton().disabled).toBe(false);

    changePublicationQuery(() => {
      dialogMocks.publicationQuery = {
        data: {
          published: false,
          boundaryCovered: null,
          publishedThroughTs: null,
        },
      };
    });

    expect(forkButton().disabled).toBe(true);
    const scope = dialogMocks.lastWorkspace?.hostScope;
    expect(scope?.kind === "selected" ? scope.hostId : null).toBe(
      OTHER_HOST_ID,
    );
  });

  it("a cached unpublished answer is unknown while the query is fetching", () => {
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: false,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    dialogMocks.publicationQueryIsFetching = true;
    renderDialog(forkTarget({}), ignoreOpenChange);

    expect(dialogMocks.publicationQueryEnabled).toBe(true);
    expect(dialogMocks.publicationQuery.data?.published).toBe(false);
    expect(screen.queryByTestId("chat-fork-publication-notice")).toBeNull();
    expect(selectedUnselectableExceptHostId()).toBeNull();
    const otherRow = screen.getByTestId(`fork-host-${OTHER_HOST_ID}`);
    expect(otherRow instanceof HTMLButtonElement && otherRow.disabled).toBe(
      false,
    );
  });

  it('untitled source: empty input, "New bot" placeholder, submit enabled, sends title ""', async () => {
    renderDialog(forkTarget({ sourceChatTitle: "" }), ignoreOpenChange);

    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Fork agent title",
    });
    expect(input.value).toBe("");
    expect(input.getAttribute("placeholder")).toBe("New bot");
    // No fillTitle() here on purpose: an untitled source must not need one.
    expect(forkButton().disabled).toBe(false);

    fireEvent.click(forkButton());
    await waitFor(() => {
      expect(dialogMocks.createMutate).toHaveBeenCalled();
    });
    const request = dialogMocks.createMutate.mock.calls[0][0];
    expect(request.title).toBe("");
  });

  it("waits for a separate Enter after confirming a title character", () => {
    renderDialog(forkTarget({ sourceChatTitle: "" }), ignoreOpenChange);
    const input = screen.getByRole("textbox", { name: "Fork agent title" });
    fireEvent.change(input, { target: { value: "下" } });
    expect(forkButton().disabled).toBe(false);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(dialogMocks.createMutate).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "下書き" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(dialogMocks.createMutate.mock.calls[0][0].title).toBe("下書き");
  });

  it("untitled source with a user-typed title still sends the typed title", async () => {
    renderDialog(forkTarget({ sourceChatTitle: "" }), ignoreOpenChange);

    fireEvent.change(
      screen.getByRole("textbox", { name: "Fork agent title" }),
      { target: { value: "My chosen name" } },
    );
    expect(forkButton().disabled).toBe(false);

    fireEvent.click(forkButton());
    await waitFor(() => {
      expect(dialogMocks.createMutate).toHaveBeenCalled();
    });
    const request = dialogMocks.createMutate.mock.calls[0][0];
    expect(request.title).toBe("My chosen name");
  });

  it("titled source: prefills 'Fork - <title>' and clearing the field disables submit", () => {
    // The default title is only computed on an open TRANSITION (`if (open
    // !== dialogState.open)`), not on an initial mount that is already
    // `open`. Mounting closed and then flipping to open, like the
    // boundary-notice tests above, is what actually exercises the prefill.
    const target = forkTarget({ sourceChatTitle: "Source chat" });
    const view = render(
      <ChatForkDialog {...dialogProps(target, ignoreOpenChange, false)} />,
      { wrapper: WithTestQueryClient },
    );
    view.rerender(
      <ChatForkDialog {...dialogProps(target, ignoreOpenChange, true)} />,
    );

    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Fork agent title",
    });
    expect(input.value).toBe("Fork - Source chat");
    expect(input.getAttribute("placeholder")).toBe("");
    expect(forkButton().disabled).toBe(false);

    fireEvent.change(input, { target: { value: "" } });
    expect(forkButton().disabled).toBe(true);
  });

  it("a target with initialHostId set to the remote host opens the picker on that host", () => {
    // The default title is only computed on an open TRANSITION, same as the
    // prefill test above - mount closed, then flip to open, so the seeding
    // branch (`target?.initialHostId ?? tabHostId`) actually runs.
    const remoteTarget = forkTarget({ initialHostId: OTHER_HOST_ID });
    const view = render(
      <ChatForkDialog
        {...dialogProps(remoteTarget, ignoreOpenChange, false)}
      />,
      { wrapper: WithTestQueryClient },
    );
    view.rerender(
      <ChatForkDialog {...dialogProps(remoteTarget, ignoreOpenChange, true)} />,
    );

    expect(selectedHostScopeHostId()).toBe(OTHER_HOST_ID);
    expect(
      screen.getByText(
        "Folder paths don't travel between computers - pick this host's folder for the fork.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "The fork copies the transcript; the provider session stays on the source computer.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/latest saved checkpoint/)).toBeNull();
    expect(screen.queryByText(/latest usable cloud backup/)).toBeNull();
    expect(forkButton().disabled).toBe(false);
  });

  it("reopening with a target whose initialHostId is null lands back on the tab host", () => {
    const remoteTarget = forkTarget({ initialHostId: OTHER_HOST_ID });
    const view = render(
      <ChatForkDialog
        {...dialogProps(remoteTarget, ignoreOpenChange, false)}
      />,
      { wrapper: WithTestQueryClient },
    );
    view.rerender(
      <ChatForkDialog {...dialogProps(remoteTarget, ignoreOpenChange, true)} />,
    );
    expect(selectedHostScopeHostId()).toBe(OTHER_HOST_ID);

    // Close, then reopen on a DIFFERENT target with no preselection - the
    // ordinary per-message fork entry point, which must not inherit the
    // host-switch gesture's remote host.
    view.rerender(
      <ChatForkDialog
        {...dialogProps(remoteTarget, ignoreOpenChange, false)}
      />,
    );
    const plainTarget = forkTarget({ initialHostId: null });
    view.rerender(
      <ChatForkDialog {...dialogProps(plainTarget, ignoreOpenChange, true)} />,
    );

    expect(selectedHostScopeHostId()).toBe(TAB_HOST_ID);
  });

  describe("a chat on another person's computer", () => {
    // Another person's computer is in no list of this person's.
    beforeEach(() => {
      dialogMocks.directoryHosts = [directoryEntry(OTHER_HOST_ID, "Own host")];
    });

    it("starts on this window's computer and forks there", async () => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: OTHER_HOST_ID,
            kind: "local",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        localHostId: OTHER_HOST_ID,
        readyComputers: [OTHER_HOST_ID],
      });
      renderDialog(forkTarget({}), ignoreOpenChange);

      expect(selectedHostScopeHostId()).toBe(OTHER_HOST_ID);
      const request = await submitFork();
      expect(request.hostId).toBe(OTHER_HOST_ID);
      expect(dialogMocks.lastCreateClient).toBe(OTHER_HOST_CLIENT);
    });

    it("holds Fork until an own computer is picked while none serves the window", () => {
      renderDialog(forkTarget({}), ignoreOpenChange);
      fillTitle();

      expect(selectedHostScopeHostId()).toBe(TAB_HOST_ID);
      expect(forkButton().disabled).toBe(true);

      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
      expect(forkButton().disabled).toBe(false);
    });
  });

  it("a null-boundary target preselected onto a remote host submits a latest-boundary forkSource carrying the source owner", async () => {
    dialogMocks.cloneOwnerReturn = "owner-abc";
    const remoteLatestTarget = forkTarget({
      assistantMessageId: null,
      initialHostId: OTHER_HOST_ID,
      onlyHostIds: null,
    });
    // Same mount-closed-then-open pattern as the initialHostId tests above:
    // the seeding branch only runs on an open TRANSITION.
    const view = render(
      <ChatForkDialog
        {...dialogProps(remoteLatestTarget, ignoreOpenChange, false)}
      />,
      { wrapper: WithTestQueryClient },
    );
    view.rerender(
      <ChatForkDialog
        {...dialogProps(remoteLatestTarget, ignoreOpenChange, true)}
      />,
    );

    expect(selectedHostScopeHostId()).toBe(OTHER_HOST_ID);

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
    expect(request.forkSource).toEqual({
      boundary: "latest",
      sourceChatId: remoteLatestTarget.sourceChatId,
      sourceOwnerUserId: "owner-abc",
    });
  });

  it("a null-boundary target is published-checked with no specific boundary message id", () => {
    advertiseSourcePublication();
    dialogMocks.publicationQuery = {
      data: {
        published: true,
        boundaryCovered: null,
        publishedThroughTs: null,
      },
    };
    renderDialog(forkTarget({ assistantMessageId: null }), ignoreOpenChange);

    // Enabled from open (a remote host exists), and asked with NO boundary -
    // the coarser "is this chat backed up at all" question, not a specific
    // message id resolved from a null target.
    expect(dialogMocks.publicationQueryEnabled).toBe(true);
    expect(dialogMocks.publicationQueryLastBoundaryMessageId).toBeNull();
    expect(screen.queryByTestId("chat-fork-publication-notice")).toBeNull();
  });

  it("names the latest checkpoint on this computer and the cloud backup on another", () => {
    renderDialog(forkTarget({ assistantMessageId: null }), ignoreOpenChange);

    expect(
      screen.getByText(/uses the latest saved checkpoint available/),
    ).not.toBeNull();
    expect(screen.queryByText(/latest usable cloud backup/)).toBeNull();
    expect(
      screen.queryByText(/Work still in progress may not be included/),
    ).toBeNull();
    expect(screen.queryByText(/provider session stays/)).toBeNull();

    fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

    expect(
      screen.getByText(/uses the latest usable cloud backup available/),
    ).not.toBeNull();
    expect(
      screen.getByText(/Work still in progress may not be included/),
    ).not.toBeNull();
    expect(screen.queryByText(/latest saved checkpoint/)).toBeNull();
    expect(
      screen.getByText(
        "Folder paths don't travel between computers - pick this host's folder for the fork.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "The fork copies the transcript; the provider session stays on the source computer.",
      ),
    ).toBeDefined();
  });

  it("an explicit assistantMessageId retains the assistantMessage boundary cross-host", async () => {
    const explicitTarget = forkTarget({ initialHostId: OTHER_HOST_ID });
    const view = render(
      <ChatForkDialog
        {...dialogProps(explicitTarget, ignoreOpenChange, false)}
      />,
      { wrapper: WithTestQueryClient },
    );
    view.rerender(
      <ChatForkDialog
        {...dialogProps(explicitTarget, ignoreOpenChange, true)}
      />,
    );

    expect(selectedHostScopeHostId()).toBe(OTHER_HOST_ID);
    expect(screen.queryByText(/latest usable cloud backup/)).toBeNull();
    expect(screen.queryByText(/latest saved checkpoint/)).toBeNull();
    expect(
      screen.getByText(
        "Folder paths don't travel between computers - pick this host's folder for the fork.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "The fork copies the transcript; the provider session stays on the source computer.",
      ),
    ).toBeDefined();

    const request = await submitFork();
    expect(request.hostId).toBe(OTHER_HOST_ID);
    // toMatchObject, not toEqual: the "assistantMessage" arm also carries
    // interviewBlockId/carriedInterviews, which this regression isn't about.
    expect(request.forkSource).toMatchObject({
      boundary: "assistantMessage",
      sourceChatId: explicitTarget.sourceChatId,
      assistantMessageId: explicitTarget.assistantMessageId,
      sourceOwnerUserId: null,
    });
  });

  describe("carrying the source composer's refused message", () => {
    const source = { epicId: "epic-test", chatId: "source-chat" };
    const clone = { epicId: "epic-test", chatId: "clone-chat" };
    const REFUSED = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "run it" }] },
      ],
    };

    beforeEach(() => {
      const prior = useAuthStore.getState();
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "Viewer" },
      });
      onTestFinished(() => useAuthStore.setState(prior));
      useComposerDraftStore.setState({ drafts: {} });
      useComposerDraftStore.getState().replaceDraft(source, REFUSED, null);
    });

    afterEach(() => {
      useComposerDraftStore.setState({ drafts: {} });
    });

    function cloneCreated(chatId: string): void {
      act(() => {
        dialogMocks.createMutate.mock.calls[0][1].onSuccess({ chatId });
      });
    }

    it("prefills the clone without sending or changing the original draft", async () => {
      renderDialog(
        forkTarget({ assistantMessageId: null, carriesComposerDraft: true }),
        ignoreOpenChange,
      );
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

      const original = readComposerDraftSnapshot(source);
      expect(await submitFork()).toMatchObject({ initialMessage: null });
      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);

      cloneCreated("clone-chat");

      expect(readComposerDraftSnapshot(clone).content).toEqual(REFUSED);
      expect(readComposerDraftSnapshot(source)).toEqual(original);
    });

    it("keeps the pooled read-only source draft after the other-host fork succeeds", async () => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: TAB_HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
          {
            hostId: OTHER_HOST_ID,
            kind: "remote",
            teamOwned: true,
            route: "relay" as const,
          },
        ],
        readyComputers: [OTHER_HOST_ID],
      });
      renderDialog(
        forkTarget({ assistantMessageId: null, carriesComposerDraft: true }),
        ignoreOpenChange,
      );
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

      const original = readComposerDraftSnapshot(source);
      expect(await submitFork()).toMatchObject({ initialMessage: null });
      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);

      cloneCreated("clone-chat");

      expect(readComposerDraftSnapshot(clone).content).toEqual(REFUSED);
      expect(readComposerDraftSnapshot(source)).toEqual(original);
      expect(dialogMocks.createVariables).toMatchObject({
        hostId: OTHER_HOST_ID,
        forkSource: { sourceChatId: "source-chat" },
      });
    });

    it("keeps the pooled read-only source draft when the real Fork action fails", async () => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: TAB_HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay" as const,
          },
          {
            hostId: OTHER_HOST_ID,
            kind: "remote",
            teamOwned: true,
            route: "relay" as const,
          },
        ],
        readyComputers: [OTHER_HOST_ID],
      });
      const target = forkTarget({
        assistantMessageId: null,
        carriesComposerDraft: true,
      });
      const onOpenChange = vi.fn<(open: boolean) => void>();
      const view = renderDialog(target, onOpenChange);
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));

      await submitFork();
      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);

      dialogMocks.createError = { code: "RPC_ERROR" };
      view.rerender(
        <ChatForkDialog {...dialogProps(target, onOpenChange, true)} />,
      );

      expect(onOpenChange).not.toHaveBeenCalled();
      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);
      expect(
        contentIsSubmittable(readComposerDraftSnapshot(clone).content),
      ).toBe(false);
      expect(dialogMocks.createVariables).toMatchObject({
        hostId: OTHER_HOST_ID,
        forkSource: { sourceChatId: "source-chat" },
      });
    });

    it("leaves the draft where it is when the fork fails or is cancelled", async () => {
      const onOpenChange = vi.fn<(open: boolean) => void>();
      renderDialog(
        forkTarget({ assistantMessageId: null, carriesComposerDraft: true }),
        onOpenChange,
      );
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
      await submitFork();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);
      expect(
        contentIsSubmittable(readComposerDraftSnapshot(clone).content),
      ).toBe(false);
    });

    it("does not copy into a different account when the clone arrives late", async () => {
      renderDialog(
        forkTarget({ assistantMessageId: null, carriesComposerDraft: true }),
        ignoreOpenChange,
      );
      fireEvent.click(screen.getByTestId(`fork-host-${OTHER_HOST_ID}`));
      await submitFork();
      try {
        act(() => {
          useAuthStore.getState().setSignedIn(
            {
              userId: "other",
              userName: "Other",
              email: "other@example.com",
            },
            { userId: "other", username: "Other" },
            [],
          );
        });
        cloneCreated("clone-chat");
        expect(readComposerDraftSnapshot(clone).draftId).toBeNull();
      } finally {
        act(() => useAuthStore.getState().setSignedOut());
      }
    });

    it("creates no destination draft when the composer is empty", async () => {
      useComposerDraftStore.setState({ drafts: {} });
      renderDialog(
        forkTarget({ assistantMessageId: null, carriesComposerDraft: true }),
        ignoreOpenChange,
      );
      await submitFork();
      cloneCreated("clone-chat");
      expect(useComposerDraftStore.getState().drafts).toEqual({});
    });

    it("moves nothing for an ordinary fork", async () => {
      renderDialog(forkTarget({}), ignoreOpenChange);

      await submitFork();
      cloneCreated("clone-chat");

      expect(readComposerDraftSnapshot(source).content).toEqual(REFUSED);
      expect(
        contentIsSubmittable(readComposerDraftSnapshot(clone).content),
      ).toBe(false);
    });
  });
});
