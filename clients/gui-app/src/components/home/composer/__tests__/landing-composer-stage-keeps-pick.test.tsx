import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import * as prestart from "@/lib/epics/new-chat-prestart";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/index";
import { ACCOUNT_PROBE_WAIT_MS } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { Editor } from "@tiptap/core";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render as renderComponent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import userEvent from "@testing-library/user-event";
import type { QueryActivityOptions } from "@/hooks/harnesses/use-gui-harness-catalog";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type {
  LandingComposerActions,
  LandingComposerSubmitArgs,
  LandingPlacementRefusal,
  LandingStagedSandboxTaskArgs,
  LandingTaskBeginArgs,
} from "@/components/home/hooks/use-landing-composer-actions";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { authQueryKeys } from "@/lib/query-keys";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { openBoundLandingWindow } from "@/components/home/__tests__/bound-landing-window.fixture";
import { flushLandingDraftProjection } from "@/stores/home/landing-draft-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import * as landingImageStore from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { draftBlobUploadsInFlight } from "@/lib/drafts/draft-blob-transport";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { ComposerControls } from "@/lib/commands/composer-controls-registry";

/** The record hook's binding, plus what the composer reads beside it. */
interface RecordBinding extends SetupOriginBinding {
  readonly directory: SetupOriginBinding["directory"] & {
    awaitsFirstListing(): boolean;
    getLocalHostId(): string | null;
    onChange(listener: () => void): { readonly dispose: () => void };
  };
  readonly hostClient: { createRequesterForHostId(hostId: string): null };
}

type StartHarness = "codex" | "claude" | "copilot" | "traycer";
type ListAnswer =
  | "high"
  | "placeholder"
  | "pending"
  | "luna"
  | "missing"
  | "empty"
  | "failed";

// What the host can run: the person's Codex pick is not among it, so Claude
// is shown.
const host = vi.hoisted(() => ({
  delayGuestHarnesses: false,
  environment: undefined as string | undefined,
  priority: false,
  poolOnly: false,
  offersShapes: false,
  member: null as AuthenticatedUser | null,
  harnessesUpdatedAt: 0,
  harnesses: {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
      { id: "traycer", available: false },
    ],
  },
  /** Whether Claude's models have been answered by the host. */
  claudeModelsLoaded: true,
  startOnce: null as StartHarness | null,
  localModels: "luna" as ListAnswer,
  companyModels: "pending" as ListAnswer,
  toolbar: null as ComposerToolbarStore | null,
  controls: null as ComposerControls | null,
  editorSubmit: null as ComposerBodyProps["onSubmit"] | null,
  editContent: null as ComposerBodyProps["onDocumentChange"] | null,
  authored: (() => undefined) as () => void,
  editorJSON: null as JsonContent | null,
  installEditorDuringRender: false,
  installEditor: null as (() => void) | null,
  snapshot: null as (() => void) | null,
  /** The sandbox's own Traycer list: `undefined` while it loads. */
  cloudModels: undefined as ReadonlyArray<string> | undefined,
  cloudFetching: false,
  /** Whether the composer body draws the real model picker, whose chip a test reads. */
  renderPicker: false,
  /** Whether the directory has a row for the composer's host. */
  directoryNamesHost: true,
  /** A remote computer the host list shows beside the local one. */
  remoteComputer: null as "team" | "teamDirectoryOnly" | "personal" | null,
  /** The host's Traycer list, by slug and chip label. */
  traycerHostModels: [{ slug: "traycer-default", label: "traycer-default" }],
  admission: vi.fn<() => Promise<null> | null>(() => null),
  submittedHost: vi.fn<(hostId: string | null) => void>(),
  readBalance: vi.fn<() => Promise<{ data: null; isError: boolean }>>(),
  startTask: vi.fn<(args: LandingStagedSandboxTaskArgs) => null>(),
  submit:
    vi.fn<
      (args: LandingComposerSubmitArgs) => LandingPlacementRefusal | null
    >(),
  realSubmit: null as
    | ((args: LandingComposerSubmitArgs) => LandingPlacementRefusal | null)
    | null,
  /** The real press's reservation, beside `realSubmit`. */
  realBeginTask: null as ((args: LandingTaskBeginArgs) => boolean) | null,
  clearEditor: vi.fn(),
  providers: undefined as ReadonlyArray<ProviderCliState> | undefined,
  providersStatus: "success" as "pending" | "error" | "success",
  providersStale: false,
  providersFetchStatus: "idle" as "idle" | "fetching",
  /** Whether a host here can take the task, or the stage must provide one first. */
  placementAdmits: true,
  /** Set only where a setup draft's Send records its task on the origin host. */
  binding: null as RecordBinding | null,
  writePressBinding: null as HostRuntimeBinding<HostRpcRegistry> | null,
  placementHostId: null as string | null,
  placementClient: null as HostClient<HostRpcRegistry> | null,
  recordClient: null as SetupOriginClient | null,
  environments: null as ReadonlyArray<SetupOriginEnvironment> | null,
}));

const PLACEMENT_CLIENT = vi.hoisted(() => ({
  hostId: "host-test",
  onChange: () => () => undefined,
}));
const actualActionHook = vi.hoisted(() => ({
  current: null as
    | ((target: LandingPlacementTarget) => LandingComposerActions)
    | null,
}));
type ActualLandingComposerActionsHook = (
  target: LandingPlacementTarget,
) => LandingComposerActions;

interface ActualLandingComposerActionsModule {
  readonly useLandingComposerActions: ActualLandingComposerActionsHook;
}

function isActualLandingComposerActionsModule(
  value: unknown,
): value is ActualLandingComposerActionsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "useLandingComposerActions" in value &&
    typeof value.useLandingComposerActions === "function"
  );
}
const HOST_ID = "host-test";
const SURFACE = "landing:window-test";
let actionAccountHost: AccountHost | null = null;
let actionSignIn: RealSignInBinding | null = null;
let stopHeldLandingSends: (() => void) | null = null;
const actionTestDisposers = new Set<() => void>();

function modelOption(harnessId: GuiHarnessId, slug: string): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [
      { id: "low", label: "Low", description: null },
      { id: "high", label: "High", description: null },
    ],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

// Stable references: a fresh list per render would push a new catalog on
// every render.
const CLAUDE_MODELS = {
  models: [
    modelOption("claude", "sonnet-5.5"),
    modelOption("claude", "opus-4.8"),
  ],
};
const NO_MODELS = { models: [] };
function startModels(harness: StartHarness, slug: string, label: string) {
  const luna = { ...modelOption(harness, slug), label };
  return {
    slug,
    label,
    staged: {
      models: [
        {
          ...luna,
          supportedServiceTiers: [
            { id: "priority", label: "Fast", description: null },
          ],
        },
      ],
    },
    high: {
      models: [
        {
          ...luna,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: luna.supportedReasoningEfforts.filter(
            (x) => x.id === "high",
          ),
        },
      ],
    },
    luna: { models: [{ ...luna, label: "Guest Luna" }] },
    missing: { models: [modelOption(harness, harness + "-astra")] },
    empty: NO_MODELS,
  };
}
const START_MODELS = {
  codex: startModels("codex", "gpt-6-luna", "GPT-6-Luna"),
  claude: startModels("claude", "claude-luna", "Claude Luna"),
  copilot: startModels("copilot", "copilot-luna", "Copilot Luna"),
  traycer: startModels("traycer", "traycer-luna", "Traycer Luna"),
};
const CODEX_MODELS = { models: [modelOption("codex", "gpt-6-astra")] };
// Stable per answer: a fresh array per render would push a new catalog on
// every render.
let cloudCache: {
  readonly from: ReadonlyArray<string>;
  readonly options: ReadonlyArray<ModelOption>;
} | null = null;
function cloudModelOptions() {
  const slugs = host.cloudModels;
  if (host.startOnce === "traycer") return START_MODELS.traycer.staged.models;
  if (slugs === undefined) return undefined;
  if (cloudCache?.from !== slugs)
    cloudCache = {
      from: slugs,
      options: slugs.map((slug) => modelOption("traycer", slug)),
    };
  return cloudCache.options;
}

let hostListCache: {
  readonly from: typeof host.traycerHostModels;
  readonly list: {
    readonly models: ReadonlyArray<ModelOption>;
  };
} | null = null;
const traycerHostList = () => {
  if (hostListCache?.from !== host.traycerHostModels)
    hostListCache = {
      from: host.traycerHostModels,
      list: {
        models: host.traycerHostModels.map((m) => ({
          ...modelOption("traycer", m.slug),
          label: m.label,
        })),
      },
    };
  return hostListCache.list;
};

vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessesQueryForClient: () => ({
      data:
        host.poolOnly ||
        (host.delayGuestHarnesses && host.placementHostId !== null)
          ? undefined
          : host.harnesses,
      dataUpdatedAt: host.harnessesUpdatedAt,
    }),
    useGuiHarnessModelsQueryForClient: (
      _client: unknown,
      harnessId: string,
      _workingDirectory: string | null,
      activity: { readonly profileId: string | null },
    ) => {
      if (host.poolOnly) return { data: undefined };
      if (host.startOnce && harnessId === host.startOnce) {
        const lists = START_MODELS[host.startOnce];
        const company = activity.profileId === "company";
        const answer = company ? host.companyModels : host.localModels;
        if (answer === "placeholder")
          return { data: NO_MODELS, isPlaceholderData: true, isFetching: true };
        if (answer === "failed")
          return { data: undefined, isError: true, isFetchedAfterMount: true };
        if (answer === "pending")
          return { data: undefined, isPending: true, isFetching: true };
        const unscopedCodex = host.startOnce === "codex" && !company;
        const staged = host.placementHostId === null;
        return {
          data:
            answer === "luna" && (unscopedCodex || staged)
              ? lists.staged
              : lists[answer],
          isFetchedAfterMount: true,
        };
      }
      if (harnessId === "claude")
        return { data: host.claudeModelsLoaded ? CLAUDE_MODELS : undefined };
      return {
        data: harnessId === "traycer" ? traycerHostList() : CODEX_MODELS,
      };
    },
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  // The query's own shape: a read that has not answered is pending.
  useSandboxTraycerModels: () => {
    const data = cloudModelOptions();
    return {
      data,
      isPending: data === undefined,
      isFetching: host.cloudFetching,
      fetchStatus: host.cloudFetching
        ? ("fetching" as const)
        : ("idle" as const),
      isError: false,
    };
  },
}));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: (
    _kind: unknown,
    controls: ComposerControls,
  ) => {
    host.controls = controls;
  },
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

// The editor and toolbar chrome are held by their own suites; the body hands
// back the real toolbar store the composer built and the edit handler.
vi.mock("@/components/home/composer/composer-body", async () => {
  const { ComposerToolbarSend } =
    await import("@/components/home/toolbar/composer-toolbar-right");
  const { HarnessModelPicker } =
    await import("@/components/home/pickers/harness-model-picker");
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      host.toolbar = props.toolbarStore;
      host.editorSubmit = props.onSubmit;
      host.editContent = props.onDocumentChange;
      host.authored = props.onAuthoredDocumentChange ?? (() => undefined);
      if (host.installEditorDuringRender && props.editorRef.current === null)
        props.editorRef.current = editorHandle();
      host.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      host.snapshot = () => {
        props.onDocumentChange(TYPED, { from: 1, to: 1 });
      };
      return (
        <>
          <button
            type="button"
            disabled={props.isSubmitting || !props.canSubmit}
            onClick={props.onSubmit}
          >
            Submit landing
          </button>
          <TooltipProvider delayDuration={0}>
            {host.startOnce ? (
              <ComposerToolbarSend
                store={props.toolbarStore}
                canSubmit={props.canSubmit}
                attachmentPending={props.attachmentPending}
                onSubmit={props.onSubmit}
                activeTurnStatus={null}
                stopDisabled
                onStopTurn={null}
                composerDisabledHint={props.workspaceDisabledHint}
              />
            ) : null}
            <HarnessModelPicker
              withUltracode={false}
              labelDisplay="responsive"
              store={props.toolbarStore}
              maxModeContext={{ kind: "none" }}
              withServiceTier={false}
              withReasoning
              disabled={false}
              registerActivation={false}
              createProfileHostId={null}
              runTargetHostId={host.startOnce ? props.hostId : null}
              profileAdmission={null}
              terminalLoginSurface={null}
              embedding={null}
            />
          </TooltipProvider>
          {props.workspaceControls}
          {props.topBanner}
        </>
      );
    },
  };
});
vi.mock("@/hooks/host/use-composer-placement", async () => {
  const { NEW_TASK } = await import("@/lib/composer/new-bot-account-facts");
  const { newBotHost } = await import("@/lib/composer/new-bot-host");
  const { useHostOptions } =
    await import("@/components/settings/host-scope/use-host-options");
  return {
    useComposerPlacement: () => {
      // The order for a new task decides whether a ready computer is on its way.
      const { hosts } = useHostOptions();
      const leases = useSelectionAuthorityStore((state) => state.leases);
      const returnWatchHostIds = useSelectionAuthorityStore(
        (state) => state.returnWatchHostIds,
      );
      const answer = newBotHost({
        ...NEW_TASK,
        hosts,
        viewerId: "user-a",
        ownersRead: true,
        servingHostId: null,
        leases,
        returnWatchHostIds,
        localHostId: HOST_ID,
        thisComputerStarting: false,
        sandboxList: "read",
        unfinishedSandboxHostIds: new Set(),
        olderHostIds: new Set(),
        stagedAhead: false,
      });
      const target = {
        resolvedHostId: host.poolOnly
          ? null
          : (host.placementHostId ?? HOST_ID),
        client: host.poolOnly
          ? null
          : (host.placementClient ?? PLACEMENT_CLIENT),
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: false,
      };
      return {
        pin: {
          selection: null,
          honoredSelection: null,
          setSelection: () => undefined,
          resolvedHostId: host.poolOnly
            ? null
            : (host.placementHostId ?? HOST_ID),
          readResolvedHostId: () =>
            host.poolOnly ? null : (host.placementHostId ?? HOST_ID),
          isPinned: false,
          latchOnFirstUse: () => undefined,
        },
        target,
        submitTarget: target,
        hostLabelFor: () => "Local",
        followsEffective: false,
        nothingCanTake: host.poolOnly && answer.none,
        named: false,
        placedByRule: false,
      };
    },
  };
});
vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => SURFACE,
  }),
);
vi.mock(
  "@/components/home/hooks/use-landing-composer-actions",
  async (importOriginal) => {
    const candidate: unknown = await importOriginal();
    if (!isActualLandingComposerActionsModule(candidate))
      throw new Error("real landing composer actions were not loaded");
    actualActionHook.current = candidate.useLandingComposerActions;
    return {
      useLandingComposerActions: (target: {
        resolvedHostId: string | null;
      }) => ({
        resolveOwnerForCreate: (owner: LandingOwnerTeam | null) => owner,
        admitIntroDraft: host.admission,
        beginTask: (args: LandingTaskBeginArgs) =>
          host.realBeginTask === null ? true : host.realBeginTask(args),
        submit: (args: LandingComposerSubmitArgs) => {
          host.submittedHost(target.resolvedHostId);
          return host.realSubmit === null
            ? host.submit(args)
            : host.realSubmit(args);
        },
        startTaskOnStagedSandbox: host.startTask,
        placementAdmitsTask: () => host.placementAdmits,
        isPending: false,
      }),
    };
  },
);
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const {
    hostOptionsFixture,
    hostScopeOptionFixture,
    teamComputerOptionFixture,
  } = await import("@/components/settings/host-scope/host-scope-fixture");
  const { hostListItemToDirectoryEntry } =
    await import("@traycer-clients/shared/host-client/remote-fetcher");
  const local = hostScopeOptionFixture({
    hostId: "host-test",
    name: "Hardiks-MacBook-Pro---Traycer.local",
    isLocalMachine: true,
  });
  const team = teamComputerOptionFixture("host-remote", false);
  const personal = {
    ...team,
    item: team.item && {
      ...team.item,
      owner: { kind: "user", id: "user-a" } as const,
    },
  };
  const teamDirectoryOnly = {
    ...team,
    registered: false,
    item: null,
    entry:
      team.item && hostListItemToDirectoryEntry(team.item, "wss://relay.test"),
  };
  const named = hostOptionsFixture({ hosts: [local] });
  const withRemote = {
    team: hostOptionsFixture({ hosts: [local, team] }),
    teamDirectoryOnly: hostOptionsFixture({
      hosts: [local, teamDirectoryOnly],
    }),
    personal: hostOptionsFixture({ hosts: [local, personal] }),
  };
  const unlisted = hostOptionsFixture({ hosts: [] });
  return {
    useHostOptions: () => {
      if (!host.directoryNamesHost) return unlisted;
      if (host.remoteComputer === null) return named;
      return withRemote[host.remoteComputer];
    },
  };
});
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    signInUrl: "https://billing.test",
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));
vi.mock("@/hooks/composer/use-landing-composer-paste", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/composer/use-landing-composer-paste")
    >();
  return {
    ...actual,
    useLandingComposerPaste: () => ({
      onPaste: vi.fn(),
      onDrop: vi.fn(),
      onDragOver: vi.fn(),
      onDragEnter: vi.fn(),
      onDragLeave: vi.fn(),
      attachImageFiles: vi.fn(),
      runPendingImageJob: vi.fn(),
      isDraggingFiles: false,
      dragOverlayVariant: null,
      isIngestingImages: false,
      isResolvingFilePaths: false,
    }),
  };
});
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));
vi.mock("@/components/epic-canvas/renderers/opening-chat-view", () => ({
  OpeningChatView: (props: { readonly status: ReactNode }) => props.status,
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({ disabledHint: null }),
  workspaceComposerCanStart: () => true,
}));
vi.mock("@/components/home/composer/surface-activity-hooks", () => ({
  useListActivity: (active: boolean) => ({
    enabled: active,
    subscribed: active,
  }),
  useSurfaceActivity: () => true,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useLandingComposerMentionRoots: () => [],
  useLandingRunWorkingDirectory: () => null,
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  useProviderPackGate: () => ({ blocked: false, hint: null, preparing: null }),
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));
vi.mock("@/components/chat/composer/use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: vi.fn(),
  }),
}));
vi.mock("@/components/chat/composer/provider-reauth-banner", () => ({
  ProviderReauthBanner: () => null,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-landing-image-fetcher", () => ({
  useLandingImageFetcher: () => vi.fn(),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: host.member,
    refetch: host.readBalance,
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({
      data:
        host.poolOnly || host.offersShapes ? POOL_CATALOGUE : { providers: [] },
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaultsLookup: () => () => null,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: undefined }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => host.writePressBinding ?? host.binding,
  useHostClient: () => host.placementClient,
  useHostDirectory: () => ({
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
  }),
  useHostRuntimeClient: () => null,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => host.recordClient,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data:
      host.environments === null
        ? undefined
        : { environments: host.environments },
  }),
}));
vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: vi.fn(),
    }),
  }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));
const providerReads = vi.hoisted(() => ({
  useList:
    vi.fn<(_client: unknown, activity: QueryActivityOptions) => unknown>(),
}));
let providerList:
  | {
      readonly providers: ReadonlyArray<ProviderCliState>;
      readonly profileRecordsEnvironmentId: string | undefined;
    }
  | undefined;
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: providerReads.useList.mockImplementation(() => {
      if (host.providers === undefined) {
        const failed = host.providersStatus === "error";
        return {
          status: failed ? "error" : "pending",
          isStale: false,
          data: undefined,
          dataUpdatedAt: 0,
          isError: failed,
          isPending: !failed,
          isSuccess: false,
          isFetching: false,
          fetchStatus: "idle" as const,
        };
      }
      const status = host.providersStatus;
      if (
        providerList?.providers !== host.providers ||
        providerList.profileRecordsEnvironmentId !== host.environment
      )
        providerList = {
          providers: host.providers,
          profileRecordsEnvironmentId: host.environment,
        };
      return {
        status,
        isStale: host.providersStale,
        data: providerList,
        isFetchedAfterMount: true,
        dataUpdatedAt:
          queryClient.getQueryState(PROVIDERS_LIST_KEY)?.dataUpdatedAt ?? 0,
        isError: status === "error",
        isPending: status === "pending",
        isSuccess: status === "success",
        isFetching: host.providersFetchStatus === "fetching",
        fetchStatus: host.providersFetchStatus,
      };
    }),
  }),
);

import { LandingComposer } from "../landing-composer";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { pickedRunSettings } from "@/lib/sandboxes/pending-sandbox-send";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { CHECKING_SANDBOX_MODELS } from "@/lib/sandboxes/sandbox-strings";
import { chipModelName } from "@/stores/composer/composer-toolbar-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingRowIsForeign,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  readStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { DraftWrite, WorktreeIntent } from "@traycer/protocol/host";
import { sandboxSetupSetupEpicId } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import {
  installSetupOriginDraft,
  SETUP_ORIGIN as ORIGIN,
  setupOriginBinding,
  setupOriginClient,
  type SetupOriginBinding,
  type SetupOriginClient,
  type SetupOriginEnvironment,
} from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useLandingDraftSandboxSurfaceKey } from "@/hooks/sandboxes/use-landing-draft-sandbox-surface-key";
import {
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  acquireDraftMirrorSession,
  adoptUnadoptedLandingDraftsForHost,
  bindLandingAdoptionHost,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { flattenLayoutRefs, tabRefKey } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

// The person's own pick, as their last run left it.
const PICK: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-6-astra",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const NEW_STAGE: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 8192,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
};

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

const TRAYCER_PICK: ChatRunSettings = {
  ...PICK,
  harnessId: "traycer",
  model: "traycer-saved",
  reasoningEffort: null,
};

/** Drafts are kept only under a signed-in account, so sign in before creating one. */
function signInUserA(): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
}

/** The draft's give-back record, as a reload finds it. */
function signInAndReturnSandbox(draftId: string): void {
  signInUserA();
  useLandingDraftStore.getState().setDraftReturnedSandbox(draftId, {
    target: NEW_STAGE,
    clientRequestId: null,
  });
}

function render(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  // A signed-in window's composer reads its write binding from the runtime.
  const binding = host.writePressBinding;
  return renderComponent(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        {binding === null ? (
          children
        ) : (
          <HostRuntimeContext.Provider value={binding}>
            {children}
          </HostRuntimeContext.Provider>
        )}
      </QueryClientProvider>
    ),
  });
}

function composer(
  draftId: string | null,
  initialSettings: ChatRunSettings | null,
) {
  return (
    <LandingComposer
      draftId={draftId}
      pendingCreateId={draftId === null ? "pending-draft" : null}
      initialSettings={initialSettings}
      workspaceControls={() => null}
    />
  );
}

function mount(
  draftId: string | null,
  initialSettings: ChatRunSettings | null,
) {
  return render(composer(draftId, initialSettings));
}

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => host.editorJSON ?? TYPED,
    isEmpty: () => false,
    clear: host.clearEditor,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

function draftById(draftId: string) {
  return useLandingDraftStore.getState().drafts.find((d) => d.id === draftId);
}

function draftSettings(draftId: string): ChatRunSettings | null {
  return draftById(draftId)?.settings ?? null;
}

function toolbar(): ComposerToolbarStore {
  if (host.toolbar === null) throw new Error("the composer did not mount");
  return host.toolbar;
}

function lastRunSettings() {
  return useComposerRunSettingsStore.getState().getGlobalRunSettings(HOST_ID);
}

const POOL_CATALOGUE = readinessCatalogue({
  warm: 0,
  coldCreateMeasuredMs: 60_000,
});

beforeEach(() => {
  host.poolOnly = false;
  host.offersShapes = false;
  host.member = null;
  localStorage.clear();
  host.toolbar = null;
  host.editContent = null;
  host.authored = () => undefined;
  host.editorJSON = null;
  host.installEditorDuringRender = false;
  host.claudeModelsLoaded = true;
  host.delayGuestHarnesses = false;
  host.environment = undefined;
  host.priority = false;
  host.startOnce = null;
  host.localModels = "luna";
  host.companyModels = "pending";
  host.cloudModels = undefined;
  host.cloudFetching = false;
  host.directoryNamesHost = true;
  host.remoteComputer = null;
  host.renderPicker = false;
  host.traycerHostModels = [
    { slug: "traycer-default", label: "traycer-default" },
  ];
  host.providers = [];
  host.providersStatus = "success";
  host.providersStale = false;
  host.providersFetchStatus = "idle";
  host.writePressBinding = null;
  host.realSubmit = null;
  host.realBeginTask = null;
  host.placementHostId = null;
  host.placementClient = null;
  host.placementAdmits = true;
  queryClient.removeQueries({ queryKey: PROVIDERS_LIST_KEY, exact: true });
  host.readBalance
    .mockReset()
    .mockResolvedValue({ data: null, isError: false });
  host.startTask.mockReset();
  host.startTask.mockImplementation(
    (args: LandingStagedSandboxTaskArgs): null => {
      args.hand("epic-new", host.placementHostId ?? HOST_ID);
      return null;
    },
  );
  host.admission.mockReset();
  host.submittedHost.mockReset();
  host.submit.mockReset();
  host.clearEditor.mockReset();
  usePendingSandboxSendStore.setState({ sends: {} });
  host.harnesses = {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
      { id: "traycer", available: false },
    ],
  };
  host.harnessesUpdatedAt = 0;
  useStagedSandboxStore.setState({ bySurface: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().setGlobalRunSettings(HOST_ID, PICK, 1);
  useWorktreeIntentStagingStore.getState().resetForTests();
});

afterEach(() => {
  stopHeldLandingSends?.();
  stopHeldLandingSends = null;
  for (const dispose of actionTestDisposers) dispose();
  actionTestDisposers.clear();
  vi.useRealTimers();
  cleanup();
  draftRuntimeRegistry.resetForTesting();
  useInitialChatHandoffStore.getState().resetForTests();
  resetNegotiatedManifests();
  actionSignIn?.dispose();
  actionSignIn = null;
  actionAccountHost?.queryClient.clear();
  actionAccountHost = null;
  host.writePressBinding = null;
  host.placementHostId = null;
  host.placementClient = null;
  bindAccountPreferences(null);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("a landing composer with a sandbox staged", () => {
  it("writes the kept pick to its draft and not to the host's last-run settings, and shows it after a reload", async () => {
    signInUserA();
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const lastRun = lastRunSettings();
    const first = mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    await waitFor(() =>
      expect(draftSettings(draftId)?.harnessId).toBe("claude"),
    );
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});

    // The reload: a composer's stage is in memory only, so the store starts
    // empty and the draft's give-back record restores it.
    first.unmount();
    useStagedSandboxStore.setState({ bySurface: {} });
    signInAndReturnSandbox(draftId);
    mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(toolbar().getState().selection.harnessId).toBe("claude");
    expect(pickedRunSettings(toolbar().getState()).harnessId).toBe("claude");
  });

  it("mints a draft that holds the kept pick, not the host's last-run pick", async () => {
    const lastRun = lastRunSettings();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().values.selection.harnessId).toBe("claude"),
    );

    // The first real edit mints the draft.
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });

    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    expect(minted[0]?.settings?.harnessId).toBe("claude");
    expect(minted[0]?.settings?.model).toBe("sonnet-5.5");
    expect(lastRunSettings()).toBe(lastRun);
  });

  it("mints a draft from the host's last run when no sandbox is staged", async () => {
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );

    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });

    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    expect(minted[0]?.settings?.harnessId).toBe("codex");
  });

  it("leaves a restored stage's draft on its own pick", async () => {
    host.renderPicker = true;
    signInUserA();
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    signInAndReturnSandbox(draftId);
    const before = draftSettings(draftId);

    // A reload: no stage in memory, Traycer unavailable here, so the first
    // catalog shows a local reroute; then the draft's give-back is restored.
    mount(draftId, before);
    await waitFor(() =>
      expect(useStagedSandboxStore.getState().bySurface[SURFACE]).toBeDefined(),
    );
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );

    expect(draftSettings(draftId)).toBe(before);
    expect(draftSettings(draftId)?.harnessId).toBe("traycer");
    expect(pickedRunSettings(toolbar().getState()).harnessId).toBe("traycer");
    // The chip says the model Send carries.
    expect(pickedRunSettings(toolbar().getState()).model).toBe("traycer-saved");
    expect(
      await screen.findByRole("button", { name: /^traycer-saved/ }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /Select model/ })).toBeNull();
  });

  it("takes a deferred edit to the draft with the kept pick, and emits nothing", async () => {
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const lastRun = lastRunSettings();
    mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    // On a rerouted pick the edit defers until the catalog confirms it.
    act(() => {
      toolbar().getState().setPermission("full_access");
    });
    expect(toolbar().getState().pendingSettingsEmit).toBe(true);

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    await waitFor(() =>
      expect(draftSettings(draftId)?.harnessId).toBe("claude"),
    );
    expect(draftSettings(draftId)?.permissionMode).toBe("full_access");
    expect(toolbar().getState().pendingSettingsEmit).toBe(false);
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});

    // A later catalog push that changes nothing about the pick emits nothing.
    act(() => {
      const state = toolbar().getState();
      state.setCatalog({
        ...state.catalog,
        ultracodeCarried: !state.catalog.ultracodeCarried,
      });
    });
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });

  it("writes the kept pick to the draft once its model has resolved, never an empty one", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    const written: Array<string | undefined> = [draftSettings(draftId)?.model];
    const stop = useLandingDraftStore.subscribe((state) => {
      const model = state.drafts.find((d) => d.id === draftId)?.settings?.model;
      if (written[written.length - 1] !== model) written.push(model);
    });
    const view = mount(draftId, draftSettings(draftId));
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.modelSlug).toBe("");

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(draftSettings(draftId)?.harnessId).toBe("codex");

    // The host answers Claude's models.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={draftSettings(draftId)}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(draftSettings(draftId)?.model).toBe("sonnet-5.5"),
    );
    stop();

    expect(draftSettings(draftId)?.harnessId).toBe("claude");
    expect(written).toEqual(["gpt-6-astra", "sonnet-5.5"]);
  });

  it("mints under a stage whose model is unresolved without throwing, and the pick follows once it resolves", async () => {
    host.claudeModelsLoaded = false;
    const lastRun = lastRunSettings();
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().values.selection.harnessId).toBe("claude"),
    );

    // The first edit mints a draft while the shown pick has no model yet.
    act(() => {
      host.editContent?.(TYPED, { from: 1, to: 1 });
    });
    const minted = useLandingDraftStore.getState().drafts;
    expect(minted).toHaveLength(1);
    const draftId = minted[0]?.id ?? "";
    expect(draftSettings(draftId)?.harnessId).toBe("codex");
    expect(draftSettings(draftId)?.model).toBe("gpt-6-astra");

    // The page binds the new draft, and the host answers Claude's models.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={draftSettings(draftId)}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(draftSettings(draftId)?.model).toBe("sonnet-5.5"),
    );
    expect(draftSettings(draftId)?.harnessId).toBe("claude");
    expect(lastRunSettings()).toBe(lastRun);
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });

  it("drops an owed write once the stage is gone, and leaves the draft on its own pick", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    const before = draftSettings(draftId);
    const view = mount(draftId, before);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    // Adopted, but owed: Claude has no model to write yet.
    expect(toolbar().getState().values.selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);

    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(false),
    );

    // The host now runs Codex instead, and Codex's models are there.
    host.harnesses = {
      harnesses: [
        { id: "claude", available: false },
        { id: "codex", available: true },
        { id: "traycer", available: false },
      ],
    };
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={before}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(toolbar().getState().selection.modelSlug).toBe("gpt-6-astra"),
    );

    expect(draftSettings(draftId)).toBe(before);
  });

  it("drops an owed write once the stage is gone, though its harness is still presented", async () => {
    host.claudeModelsLoaded = false;
    const draftId = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    const before = draftSettings(draftId);
    const view = mount(draftId, before);
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    // Adopted, but owed: Claude has no model to write yet.
    expect(toolbar().getState().values.selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);

    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(false),
    );

    // Claude is still the harness shown, and now its models arrive.
    host.claudeModelsLoaded = true;
    view.rerender(
      <LandingComposer
        draftId={draftId}
        pendingCreateId={null}
        initialSettings={before}
        workspaceControls={() => null}
      />,
    );
    await waitFor(() =>
      expect(toolbar().getState().selection.modelSlug).toBe("sonnet-5.5"),
    );

    expect(toolbar().getState().selection.harnessId).toBe("claude");
    expect(draftSettings(draftId)).toBe(before);
  });

  describe("with a Traycer model the sandbox's own list leaves out", () => {
    const PICK_A: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "trc-a",
      reasoningEffort: null,
    };

    /** Traycer runs on this host and lists model A; the sandbox's list is `cloud`. */
    async function stageAndPressSend(
      cloud: ReadonlyArray<string> | undefined,
      fetching: boolean,
    ) {
      host.harnesses = {
        harnesses: [
          { id: "claude", available: true },
          { id: "codex", available: false },
          { id: "traycer", available: true },
        ],
      };
      host.traycerHostModels = [{ slug: "trc-a", label: "Traycer A" }];
      host.cloudModels = cloud;
      host.cloudFetching = fetching;
      const draftId = useLandingDraftStore.getState().createDraft(PICK_A);
      const before = draftSettings(draftId);
      const view = mount(draftId, before);
      await waitFor(() =>
        expect(chipModelName(toolbar().getState())).toBe("Traycer A"),
      );
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
      });
      await waitFor(() =>
        expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
      );
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      view.rerender(composer(draftId, before));
      return { draftId, before, view };
    }

    function send() {
      return userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );
    }

    it("refuses it at Send with the sandbox's line and three remedies, creating nothing and keeping the chip and draft", async () => {
      const { draftId, before } = await stageAndPressSend(["trc-s"], false);
      // The stage never moves the chip off the model on screen.
      expect(chipModelName(toolbar().getState())).toBe("Traycer A");

      await send();

      const notice = within(await screen.findByRole("alert"));
      expect(
        notice.getByText(
          "Traycer A doesn't run on this sandbox. Choose another Traycer model to run agents here.",
        ),
      ).toBeDefined();
      // The notice's icon-only dismiss button has no label; the actions do.
      expect(
        notice
          .getAllByRole("button")
          .map((b) => b.textContent)
          .filter((label) => label !== ""),
      ).toEqual([
        "Choose a model",
        "Open terminal instead",
        "Use Hardiks-MacBook-Pro---Traycer.local",
      ]);
      expect(host.startTask).not.toHaveBeenCalled();
      expect(host.submit).not.toHaveBeenCalled();
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(draftSettings(draftId)).toBe(before);
      expect(chipModelName(toolbar().getState())).toBe("Traycer A");
      expect(pickedRunSettings(toolbar().getState()).model).toBe("trc-a");
    });

    it("takes the stage off with the action named for the composer's host", async () => {
      const { draftId, before } = await stageAndPressSend(["trc-s"], false);
      await send();
      const notice = within(await screen.findByRole("alert"));

      await userEvent.click(
        notice.getByRole("button", {
          name: "Use Hardiks-MacBook-Pro---Traycer.local",
        }),
      );

      expect(
        useStagedSandboxStore.getState().bySurface[SURFACE],
      ).toBeUndefined();
      expect(host.startTask).not.toHaveBeenCalled();
      expect(draftSettings(draftId)).toBe(before);
    });

    it("says Use another host when the directory has no row for the composer's host", async () => {
      host.directoryNamesHost = false;
      await stageAndPressSend(["trc-s"], false);
      await send();
      const notice = within(await screen.findByRole("alert"));

      expect(
        notice.getByRole("button", { name: "Use another host" }),
      ).toBeDefined();
      expect(notice.queryByRole("button", { name: /^Use This/ })).toBeNull();
    });

    it("lets a model the sandbox's list holds go through", async () => {
      await stageAndPressSend(["trc-a", "trc-s"], false);

      await send();

      await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each(["personal", "team", "former team"])(
      "checks the %s offer on a hand-picked New sandbox with a computer available",
      async (payer) => {
        signInUserA();
        host.offersShapes = true;
        host.member = userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 100,
          }),
          [teamSubscription(100)],
        );
        await stageAndPressSend(["trc-a"], false);
        if (payer !== "personal") {
          act(() => {
            useStagedSandboxStore.getState().stage(SURFACE, {
              ...NEW_STAGE,
              configuration: {
                kind: "team",
                teamId: payer === "team" ? "team-1" : "other",
                teamName: "acme",
              },
            });
          });
        }
        expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
        act(() => host.authored());
        if (payer === "former team") {
          expect(
            screen.queryByRole("button", { name: "Always start when I type" }),
          ).toBeNull();
          expect(
            screen.queryByRole("button", { name: "Start once" }),
          ).toBeNull();
          return;
        }
        expect(
          await screen.findByRole("button", { name: "Start once" }),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Always start when I type" }),
        ).toBeTruthy();
        if (payer === "team")
          expect(screen.getByText(/start .*acme's credits/i)).toBeTruthy();
        expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
      },
    );

    it.each(["progresses", "is replaced"])(
      "keeps the press bound to the draft start while it %s during the balance check",
      async (change) => {
        const { draftId } = await stageAndPressSend(["trc-a"], false);
        act(() => {
          useLandingDraftStore
            .getState()
            .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
        });
        expect(draftById(draftId)?.content).toEqual(TYPED);
        const stages = useStagedSandboxStore.getState();
        act(() => {
          stages.report(SURFACE, {
            ownerId: draftId,
            draftStart: true,
            phase: "creating",
            clientRequestId: "early",
          });
        });
        const balance = Promise.withResolvers<{
          data: null;
          isError: boolean;
        }>();
        host.readBalance.mockReturnValueOnce(balance.promise);
        await send();
        await waitFor(() => expect(host.readBalance).toHaveBeenCalledTimes(1));
        await act(async () => {
          if (change === "progresses")
            stages.report(SURFACE, {
              createdHostId: "sandbox-host",
              createdSandboxId: "sandbox",
              step: "booting",
            });
          else stages.stage(SURFACE, NEW_STAGE);
          balance.resolve({ data: null, isError: false });
          await balance.promise;
        });
        if (change === "progresses") {
          await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
          expect(readStagedSandbox(SURFACE)).toBeNull();
        } else {
          expect(
            await screen.findByText("Message not sent. Try again."),
          ).toBeTruthy();
          expect(host.startTask).not.toHaveBeenCalled();
          expect(draftById(draftId)?.content).toEqual(TYPED);
        }
      },
    );

    it("holds Send behind the checking notice while the sandbox's list loads, and refuses nothing", async () => {
      await stageAndPressSend(undefined, true);

      expect(screen.getByText(CHECKING_SANDBOX_MODELS)).toBeDefined();
      expect(
        screen.getByRole("button", { name: "Submit landing" }),
      ).toHaveProperty("disabled", true);
      expect(host.startTask).not.toHaveBeenCalled();
      expect(screen.queryByText(/doesn't run on this sandbox/)).toBeNull();
    });
  });

  async function prepareCloudLanding() {
    const authority = mountTestSelectionAuthority({
      hosts: [],
      accountId: "user-a",
    });
    authority.publishRegistry([]);
    host.poolOnly = true;
    host.placementAdmits = false;
    const signIn = await createRealSignInBinding();
    actionSignIn = signIn;
    host.writePressBinding = signIn.binding;
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    const auth = signIn.binding.auth;
    vi.spyOn(auth, "getSandboxCatalogue").mockResolvedValue({
      kind: "ok",
      catalogue: POOL_CATALOGUE,
    });
    host.cloudModels = ["traycer-saved"];
    return { authority, auth };
  }

  it.each(["sends on", "picks"] as const)(
    "leaves A's suggested sandbox alone when draft B %s this computer, and moves A here once it opens",
    async (action) => {
      const { authority, auth } = await prepareCloudLanding();
      const create = vi
        .spyOn(auth, "createSandbox")
        .mockResolvedValue({ kind: "network-error", detail: "offline" });
      const a = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      const first = mount(a, TRAYCER_PICK);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
      );
      const original = readStagedSandbox(SURFACE)?.target;
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      first.unmount();
      const b = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      const second = mount(b, TRAYCER_PICK);
      act(() => {
        host.poolOnly = false;
        host.placementAdmits = true;
        authority.publishFleet(
          [
            {
              hostId: HOST_ID,
              kind: "local",
              teamOwned: false,
              route: "relay",
            },
          ],
          HOST_ID,
        );
        authority.connectComputer(HOST_ID);
        authority.succeedDial(HOST_ID);
        authority.finishReturnDamping();
      });
      second.rerender(composer(b, TRAYCER_PICK));
      expect(authority.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: HOST_ID,
      });
      if (action === "picks") {
        const picker = renderHook(() =>
          useLandingDraftSandboxSurfaceKey(b, null),
        );
        await act(async () => {
          await useStagedSandboxStore
            .getState()
            .pick(picker.result.current, null, HOST_ID);
          useSurfaceHostSelectionStore
            .getState()
            .setSelection(SURFACE, HOST_ID);
        });
        onTestFinished(() =>
          useSurfaceHostSelectionStore.getState().setSelection(SURFACE, null),
        );
        picker.unmount();
        expect(
          useSurfaceHostSelectionStore.getState().selections[SURFACE],
        ).toBe(HOST_ID);
      } else {
        act(() => {
          host.installEditor?.();
          host.snapshot?.();
        });
        second.rerender(composer(b, TRAYCER_PICK));
        const send = screen.getByRole("button", { name: "Submit landing" });
        expect(send).toHaveProperty("disabled", false);
        await userEvent.click(send);
        expect(host.startTask).not.toHaveBeenCalled();
        expect(host.submit.mock.calls.map(([args]) => args.draftId)).toEqual([
          b,
        ]);
        expect(host.submittedHost).toHaveBeenCalledWith(HOST_ID);
        expect(
          Object.keys(usePendingSandboxSendStore.getState().sends),
        ).toHaveLength(0);
      }
      second.unmount();
      expect(draftById(a)?.closedOnThisDevice).not.toBe(true);
      const ownKey = landingDraftOwnSurfaceKey(a);
      expect(readStagedSandbox(ownKey)?.target).toBe(original);
      useLandingDraftStore.getState().openDraft(a);
      mount(a, draftSettings(a));
      expect(readStagedSandbox(ownKey)).toBeNull();
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("stages an already typed landing suggestion on its own draft", async () => {
    const { authority } = await prepareCloudLanding();
    authority.publishRegistry(null);
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    act(() => {
      authority.publishRegistry([]);
    });
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(id))?.target.kind).toBe(
      "new",
    );
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it.each([
    { listing: "the registry", remoteComputer: "team" },
    { listing: "the directory alone", remoteComputer: "teamDirectoryOnly" },
  ] as const)(
    "suggests a new sandbox while only a team's remote computer, listed by $listing, holds a ready lease",
    async ({ remoteComputer }) => {
      const { authority } = await prepareCloudLanding();
      host.remoteComputer = remoteComputer;
      act(() => {
        authority.publishFleet(
          [
            {
              hostId: "host-remote",
              kind: "remote",
              teamOwned: true,
              route: "relay",
            },
          ],
          null,
        );
        authority.publishRegistry(["host-remote"]);
        authority.connectComputer("host-remote");
      });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(authority.snapshot().leases).toContainEqual(
        expect.objectContaining({ hostId: "host-remote", status: "ready" }),
      );
      const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
      mount(id, TRAYCER_PICK);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
      );
    },
  );

  it("offers Start once and Always start at the first authored edit, once the stage has moved to the draft", async () => {
    const { authority } = await prepareCloudLanding();
    authority.publishRegistry([]);
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)?.target.kind).toBe("new"),
    );
    // Mounting and focus launch nothing and offer nothing.
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();

    act(() => {
      host.installEditor?.();
      host.editContent?.(TYPED, { from: 1, to: 1 });
      host.authored();
    });

    const own = landingDraftOwnSurfaceKey(id);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(readStagedSandbox(own)).toMatchObject({
      clientRequestId: null,
      sendTaken: false,
      openTerminal: false,
    });
    expect(screen.getByRole("button", { name: "Start once" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Always start when I type" }),
    ).toBeTruthy();
    expect(host.submit).not.toHaveBeenCalled();
    expect(host.startTask).not.toHaveBeenCalled();
  });

  it("suggests no sandbox while a returning personal computer holds a ready lease under damping", async () => {
    const { authority } = await prepareCloudLanding();
    host.remoteComputer = "personal";
    const previous = {
      hostId: "previous",
      kind: "remote",
      teamOwned: false,
      route: "relay",
    } as const;
    const returning = { ...previous, hostId: "host-remote" };
    act(() => {
      authority.publishFleet([previous], null);
      authority.connectComputer(previous.hostId);
      authority.succeedDial(previous.hostId);
      authority.goCold(previous.hostId);
      authority.publishFleet([returning, previous], null);
      authority.publishRegistry([returning.hostId, previous.hostId]);
      authority.connectComputer(returning.hostId);
    });
    expect(authority.snapshot().servingPeer?.kind).toBe("pool");
    expect(authority.snapshot().leases).toContainEqual(
      expect.objectContaining({ hostId: "host-remote", status: "ready" }),
    );
    const id = useLandingDraftStore.getState().createDraft(TRAYCER_PICK);
    mount(id, TRAYCER_PICK);
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(id))).toBeNull();
    act(() => {
      authority.goCold(returning.hostId);
    });
    await waitFor(() =>
      expect(
        readStagedSandbox(landingDraftOwnSurfaceKey(id))?.target.kind,
      ).toBe("new"),
    );
  });

  it.each([
    { choice: "an account model", settings: TRAYCER_PICK },
    { choice: "the sandbox's own default", settings: null },
  ])(
    "sends on a keyed personal sandbox with $choice before a host catalog answers",
    async ({ settings }) => {
      const { authority, auth } = await prepareCloudLanding();
      const creating = Promise.withResolvers<void>();
      const create = vi
        .spyOn(auth, "createSandbox")
        .mockImplementation(async () => {
          await creating.promise;
          return { kind: "network-error", detail: "offline" };
        });
      const draftId = useLandingDraftStore.getState().createDraft(settings);
      const view = mount(draftId, settings);
      await waitFor(() =>
        expect(readStagedSandbox(SURFACE)).toMatchObject({
          clientRequestId: null,
          phase: "staged",
          target: { kind: "new", configuration: { kind: "personal" } },
        }),
      );
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      view.rerender(composer(draftId, settings));
      const send = screen.getByRole("button", { name: "Submit landing" });
      expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      expect(toolbar().getState().catalog.harnesses).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
      expect(send).toHaveProperty("disabled", false);
      await userEvent.click(send);
      await waitFor(() => expect(create).toHaveBeenCalledOnce());
      const ownKey = landingDraftOwnSurfaceKey(draftId);
      const stage = readStagedSandbox(ownKey);
      expect(stage?.clientRequestId).toEqual(expect.any(String));
      expect(create.mock.calls[0][0]).toMatchObject({
        clientRequestId: stage?.clientRequestId,
        environmentId: null,
      });
      // An empty model asks the ready sandbox to resolve its own default.
      expect(stage?.chatLaunch?.settings.model).toBe(settings?.model ?? "");
      expect(host.submit).not.toHaveBeenCalled();
      try {
        if (settings !== null) {
          view.unmount();
          const secondId = useLandingDraftStore
            .getState()
            .createDraft(settings);
          const second = mount(secondId, settings);
          act(() => {
            host.installEditor?.();
            host.snapshot?.();
          });
          second.rerender(composer(secondId, settings));
          expect(readStagedSandbox(SURFACE)).toBeNull();
          expect(
            readStagedSandbox(landingDraftOwnSurfaceKey(secondId)),
          ).toBeNull();
          await userEvent.click(
            screen.getByRole("button", { name: "Submit landing" }),
          );
          expect(readStagedSandbox(ownKey)).toMatchObject({
            phase: "creating",
            sendTaken: true,
            ownerId: draftId,
            clientRequestId: stage?.clientRequestId,
          });
          expect(
            Object.keys(usePendingSandboxSendStore.getState().sends),
          ).toHaveLength(0);
        }
      } finally {
        creating.resolve();
      }
      await waitFor(() =>
        expect(readStagedSandbox(ownKey)?.failure).toMatchObject({
          kind: "unverified",
        }),
      );
      expect(create).toHaveBeenCalledOnce();
    },
  );

  it("keeps a staged resubmit after its initial handoff settles as refused", async () => {
    const signIn = await createRealSignInBinding();
    actionSignIn = signIn;
    host.writePressBinding = signIn.binding;
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    const capturedSettings: ChatRunSettings = {
      ...PICK,
      harnessId: "claude",
      model: "sonnet-5.5",
    };
    const draftId = useLandingDraftStore
      .getState()
      .createDraft(capturedSettings);
    const stagingKey = {
      surface: "landing" as const,
      hostId: HOST_ID,
      draftId,
    };
    const worktreePick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    let settleResubmit: ((dispatched: boolean) => void) | undefined;
    host.submit.mockImplementation(
      (args: { readonly settled?: ((dispatched: boolean) => void) | null }) => {
        settleResubmit = args.settled ?? undefined;
        return null;
      },
    );
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, TYPED, { from: 1, to: 1 });
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, worktreePick);
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: HOST_ID,
      sandboxId: "sandbox-awake",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    // The sandbox is already coming up, so the Send rides on that boot.
    useStagedSandboxStore.getState().report(SURFACE, { phase: "creating" });
    publishProviders([
      claudeListing({
        terminalSignedIn: false,
        signedInProfileIds: ["claude-profile"],
      }),
    ]);

    const view = mount(draftId, draftSettings(draftId));
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    view.rerender(composer(draftId, draftSettings(draftId)));

    act(() => {
      commitProfileSelection(toolbar(), "claude-profile");
    });
    // No host here can take the task: the Send captures its launch for the
    // sandbox the stage brings up, and the draft is resubmitted there.
    host.placementAdmits = false;
    await userEvent.click(
      screen.getByRole("button", { name: "Submit landing" }),
    );
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        ownerId: draftId,
        sendTaken: true,
      }),
    );
    const launch = readStagedSandbox(SURFACE)?.chatLaunch ?? null;
    if (launch === null) throw new Error("the Send captured no launch");
    expect(launch).toMatchObject({
      settings: {
        harnessId: "claude",
        model: "sonnet-5.5",
        profileId: "claude-profile",
      },
      accountChosen: true,
    });
    expect(host.submit).not.toHaveBeenCalled();

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        phase: "handoff",
        createdHostId: HOST_ID,
        createdSandboxId: "sandbox-awake",
        handedOffSandboxId: "sandbox-awake",
      });
    });

    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
    expect(host.submit.mock.calls[0]?.[0]).toMatchObject({
      draftId,
      toolbar: {
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-5.5",
          profileId: "claude-profile",
        },
        accountChosen: true,
      },
    });
    expect(settleResubmit).toBeTypeOf("function");
    expect(host.startTask).not.toHaveBeenCalled();

    act(() => settleResubmit?.(false));

    const refusal = await screen.findByTestId("sandbox-refusal-line");
    expect(refusal.getAttribute("data-refusal")).toBe("not-sent");
    expect(
      within(refusal).getByRole("button", { name: "Retry" }),
    ).toBeDefined();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: { kind: "not-sent" },
    });
    expect(readStagedSandbox(SURFACE)?.chatLaunch).toBe(launch);
    expect(draftById(draftId)?.content).toEqual(TYPED);
    expect(readStagedWorktreeIntent(stagingKey)).toEqual(worktreePick);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  });
});

const PROVIDERS_LIST_KEY = queryKeys.hostMethod<
  HostRpcRegistry,
  "providers.list"
>(HOST_ID, "providers.list", { native: null });

const EMPTY_TERMINAL: ChatRunSettings = {
  ...PICK,
  harnessId: "claude",
  model: "sonnet-5.5",
  profileId: null,
};

const WORK_PROFILE = "work-profile";
const HOME_PROFILE = "home-profile";

function accountProfile(input: {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly authenticated: boolean;
}): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.authenticated ? "authenticated" : "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function claudeListing(input: {
  readonly terminalSignedIn: boolean;
  readonly signedInProfileIds: readonly string[];
}): ProvidersListResponse["providers"][number] {
  return {
    ...providerRow("claude-code", null),
    localSignIn: {
      status: input.terminalSignedIn ? "signed-in" : "signed-out",
      needsSignIn: !input.terminalSignedIn,
    },
    auth: {
      status: input.terminalSignedIn ? "authenticated" : "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: [
      accountProfile({
        profileId: "terminal-login",
        kind: "ambient",
        label: "Terminal",
        authenticated: input.terminalSignedIn,
      }),
      ...input.signedInProfileIds.map((profileId, index) =>
        accountProfile({
          profileId,
          kind: "managed",
          label: index === 0 ? "Work" : "Home",
          authenticated: true,
        }),
      ),
    ],
  };
}

function publishProviders(providers: readonly ProviderCliState[]): void {
  host.providers = providers;
  queryClient.setQueryData(PROVIDERS_LIST_KEY, { providers });
}

function publishSignedOutTerminal(
  signedInProfileIds: readonly string[],
  terminalSignedIn: boolean,
): void {
  publishProviders([claudeListing({ terminalSignedIn, signedInProfileIds })]);
}

function seedSignedOutTerminal(): ChatRunSettings | null {
  useComposerRunSettingsStore
    .getState()
    .setGlobalRunSettings(HOST_ID, EMPTY_TERMINAL, 2);
  return lastRunSettings();
}

function typeFirstKeystroke(): void {
  const editContent = host.editContent;
  if (editContent === null) throw new Error("the composer did not mount");
  act(() => {
    editContent(TYPED, { from: 1, to: 1 });
  });
}

function mintedDraft() {
  const minted = useLandingDraftStore.getState().drafts;
  expect(minted).toHaveLength(1);
  return minted[0];
}

async function showDefaultOnDraft(): Promise<string> {
  publishSignedOutTerminal([WORK_PROFILE], false);
  seedSignedOutTerminal();
  const draftId = "follows-default";
  useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
  useLandingDraftStore.getState().setDraftAccountFollowsDefault(draftId, true);
  mount(draftId, EMPTY_TERMINAL);
  await waitFor(() => {
    const state = toolbar().getState();
    expect(state.selection.profileId).toBe(WORK_PROFILE);
    expect(state.accountChosen).toBe(false);
    expect(state.catalog.modelsLoaded).toBe(true);
    expect(state.catalog.modelsProfileId).toBe(WORK_PROFILE);
  });
  return draftId;
}

describe("a landing composer with a named last run", () => {
  const saved: ChatRunSettings = {
    ...EMPTY_TERMINAL,
    profileId: HOME_PROFILE,
    model: "opus-4.8",
    reasoningEffort: "high",
  };
  beforeEach(() => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, saved, 2);
  });

  it("keeps the saved profile and model when Terminal signs in", async () => {
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], true);
    view.rerender(composer(null, null));
    const state = toolbar().getState();
    expect(state.selection).toMatchObject({
      profileId: HOME_PROFILE,
      modelSlug: saved.model,
    });
    expect(state.reasoning).toBe("high");
    expect(state.catalog.modelsProfileId).toBe(HOME_PROFILE);
    typeFirstKeystroke();
    expect(mintedDraft().settings).toMatchObject(saved);
  });

  it("uses the saved account before the first row if another computer's pick is unavailable", async () => {
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", "unavailable-profile");
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
  });

  it("keeps an explicit local default signed out on a new composer", async () => {
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, EMPTY_TERMINAL, 3);
    const memory = useComposerHarnessMemoryStore.getState();
    memory.recordProfileSelection(HOST_ID, "claude", null);
    memory.recordExplicitProfilePick("claude", null);
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBeNull(),
    );
    typeFirstKeystroke();
    expect(mintedDraft().settings?.profileId).toBeNull();
  });

  it("uses a usable named account when the inherited seed is null", async () => {
    seedSignedOutTerminal();
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
  });

  it.each([
    { pick: null, local: null, label: "Terminal" },
    {
      pick: WORK_PROFILE,
      local: HOME_PROFILE,
      label: "Work after an unrelated edit on Home",
    },
  ])(
    "keeps an explicit $label pick over a named last run while typing",
    async ({ pick, local }) => {
      publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], true);
      const memory = useComposerHarnessMemoryStore.getState();
      memory.recordProfileSelection(HOST_ID, "claude", pick);
      memory.recordExplicitProfilePick("claude", pick);
      if (local !== pick)
        memory.recordProfileSelection(HOST_ID, "claude", local);
      mount(null, null);

      await waitFor(() =>
        expect(toolbar().getState().selection).toMatchObject({
          profileId: pick,
          modelSlug: saved.model,
        }),
      );
      typeFirstKeystroke();
      // This draft still follows the default. An explicit pick made elsewhere
      // changes the live choice without replacing its underlying seed.
      expect(mintedDraft().accountFollowsDefault).toBe(true);
      expect(mintedDraft().settings?.profileId).toBe(HOME_PROFILE);
      expect(toolbar().getState().selection.profileId).toBe(pick);
    },
  );

  it("keeps saved Work while provider status is non-definitive", async () => {
    const work = { ...saved, profileId: WORK_PROFILE };
    useComposerRunSettingsStore
      .getState()
      .setGlobalRunSettings(HOST_ID, work, 3);
    useComposerHarnessMemoryStore
      .getState()
      .recordProfileSelection(HOST_ID, "claude", HOME_PROFILE);
    const listing = claudeListing({
      terminalSignedIn: false,
      signedInProfileIds: [WORK_PROFILE, HOME_PROFILE],
    });
    publishProviders([
      {
        ...listing,
        auth: { ...listing.auth, status: "unknown" },
        profiles: listing.profiles.map((profile) =>
          profile.profileId === HOME_PROFILE
            ? profile
            : { ...profile, auth: { ...profile.auth, status: "unknown" } },
        ),
      },
    ]);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    expect(lastRunSettings()).toMatchObject(work);
  });
});

describe("a signed-out Terminal login on the landing composer", () => {
  it.each([
    {
      name: "uses the sole signed-in profile with a newer catalog",
      profiles: [WORK_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: WORK_PROFILE,
    },
    {
      name: "uses the first signed-in profile with a newer catalog",
      profiles: [WORK_PROFILE, HOME_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: WORK_PROFILE,
    },
    {
      name: "leaves the default empty with no usable profile",
      profiles: [],
      explicitLocal: false,
      catalogTimeOffset: 1,
      expectedProfileId: undefined,
    },
    {
      name: "keeps an explicitly saved Local sign-in",
      profiles: [WORK_PROFILE],
      explicitLocal: true,
      catalogTimeOffset: 1,
      expectedProfileId: null,
    },
    {
      name: "keeps Local after a newer successful sign-in",
      profiles: [WORK_PROFILE, HOME_PROFILE],
      explicitLocal: false,
      catalogTimeOffset: -1,
      expectedProfileId: null,
    },
  ] as const)(
    "$name when the catalog and provider list disagree",
    async ({
      profiles,
      explicitLocal,
      catalogTimeOffset,
      expectedProfileId,
    }) => {
      publishSignedOutTerminal(profiles, true);
      const reportUpdatedAt =
        queryClient.getQueryState(PROVIDERS_LIST_KEY)?.dataUpdatedAt ?? 0;
      host.harnessesUpdatedAt = reportUpdatedAt + catalogTimeOffset;
      host.harnesses = {
        harnesses: host.harnesses.harnesses.map((harness) =>
          harness.id === "claude"
            ? { ...harness, enabled: true, authStatus: "unauthenticated" }
            : harness,
        ),
      };
      if (explicitLocal)
        useComposerHarnessMemoryStore
          .getState()
          .recordExplicitProfilePick("claude", null);
      seedSignedOutTerminal();
      mount(null, null);

      await waitFor(() => {
        expect(toolbar().getState().selectedModel).not.toBeNull();
        expect(toolbar().getState().defaultAccount).toEqual(
          expectedProfileId === undefined
            ? null
            : {
                hostId: HOST_ID,
                harnessId: "claude",
                profileId: expectedProfileId,
              },
        );
      });
      expect(toolbar().getState().selection.profileId).toBe(
        expectedProfileId ?? null,
      );
      expect(toolbar().getState().accountChosen).toBe(false);
      expect(toolbar().getState().values.selection.profileId).toBeNull();
    },
  );

  it("shows the one signed-in profile, and the first keystroke mints Terminal with the default bit", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const stored = seedSignedOutTerminal();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    expect(toolbar().getState().values.selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(true);
    expect(lastRunSettings()).toBe(stored);
  });

  it("keeps a Terminal pick made before the first keystroke", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    seedSignedOutTerminal();
    const view = mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );

    act(() => {
      commitProfileSelection(toolbar(), null);
    });
    expect(toolbar().getState().selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(false);
    view.rerender(composer(null, null));
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it("shows the signed-in profile again when a local draft follows the default account", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const draftId = "reopened-default";
    useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
    useLandingDraftStore
      .getState()
      .setDraftAccountFollowsDefault(draftId, true);
    mount(draftId, EMPTY_TERMINAL);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
  });

  it("stays on Terminal when a local draft does not follow the default account", async () => {
    publishSignedOutTerminal([WORK_PROFILE], false);
    const draftId = "reopened-terminal";
    useLandingDraftStore.getState().createDraftWithId(draftId, EMPTY_TERMINAL);
    mount(draftId, EMPTY_TERMINAL);

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it.each([
    ["fetching", { status: "success", stale: false, fetchStatus: "fetching" }],
    ["stale", { status: "success", stale: true, fetchStatus: "idle" }],
    [
      "error with cached data",
      { status: "error", stale: false, fetchStatus: "idle" },
    ],
  ] as const)(
    "keeps the cached signed-in profile as the default while provider data is %s",
    async (_state, options) => {
      host.providersStatus = options.status;
      host.providersStale = options.stale;
      host.providersFetchStatus = options.fetchStatus;
      publishSignedOutTerminal([WORK_PROFILE], false);
      seedSignedOutTerminal();
      mount(null, null);

      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
      );
      expect(toolbar().getState().values.selection.profileId).toBeNull();
      expect(toolbar().getState().accountChosen).toBe(false);
    },
  );

  it("shows the remembered one of two signed-in profiles, and mints Terminal with the default bit", async () => {
    publishSignedOutTerminal([WORK_PROFILE, HOME_PROFILE], false);
    const stored = seedSignedOutTerminal();
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", HOME_PROFILE);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(HOME_PROFILE),
    );
    expect(toolbar().getState().values.selection.profileId).toBeNull();

    typeFirstKeystroke();

    const draft = mintedDraft();
    expect(draft.settings?.profileId).toBeNull();
    expect(draft.accountFollowsDefault).toBe(true);
    expect(lastRunSettings()).toBe(stored);
  });

  it("keeps the default account across a palette provider switch", async () => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    const claude = claudeListing({
      terminalSignedIn: false,
      signedInProfileIds: [WORK_PROFILE, HOME_PROFILE],
    });
    publishProviders([claude, { ...claude, providerId: "codex" }]);
    seedSignedOutTerminal();
    mount(null, null);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE),
    );
    const controls = host.controls;
    if (controls === null) throw new Error("no composer controls registered");

    act(() => controls.switchHarness("codex"));

    await waitFor(() =>
      expect(toolbar().getState().selection).toMatchObject({
        harnessId: "codex",
        profileId: WORK_PROFILE,
      }),
    );
    expect(toolbar().getState().accountChosen).toBe(false);
  });

  it("mints Terminal when the Terminal login is signed in", async () => {
    publishSignedOutTerminal([WORK_PROFILE], true);
    const stored = seedSignedOutTerminal();
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();

    typeFirstKeystroke();

    expect(mintedDraft().settings?.profileId).toBeNull();
    expect(lastRunSettings()).toBe(stored);
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it("keeps an explicit signed-in Terminal pick when a model edit records Work on the host", async () => {
    publishSignedOutTerminal([WORK_PROFILE], true);
    seedSignedOutTerminal();
    useComposerHarnessMemoryStore
      .getState()
      .recordExplicitProfilePick("claude", null);
    mount(null, null);

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBeNull(),
    );
    act(() => {
      commitSelection(toolbar(), "claude", "opus-4.8", null);
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(HOST_ID, "claude", WORK_PROFILE);
    });
    expect(toolbar().getState().selection).toMatchObject({
      profileId: null,
      modelSlug: "opus-4.8",
    });
    typeFirstKeystroke();
    expect(mintedDraft().settings?.profileId).toBeNull();
  });

  it("stores the Terminal login when an edit lands while the default account is shown", async () => {
    const draftId = await showDefaultOnDraft();

    act(() => {
      toolbar().getState().setReasoning("high");
    });

    const draft = draftById(draftId);
    if (draft === undefined) throw new Error("the draft is gone");
    const settings = draft.settings;
    if (settings === null) throw new Error("the edit stored no settings");
    expect(settings.profileId).toBeNull();
    expect(settings.reasoningEffort).toBe("high");
    expect(draft.accountFollowsDefault).toBe(true);
    const stored = lastRunSettings();
    if (stored === null) throw new Error("the edit cleared last-run");
    expect(stored.profileId).toBeNull();
    expect(stored.reasoningEffort).toBe("high");
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
  });

  it("chooses no account when a model is picked on the account already shown", async () => {
    const draftId = await showDefaultOnDraft();

    act(() => {
      commitSelection(toolbar(), "claude", "opus-4.8", WORK_PROFILE);
    });

    expect(toolbar().getState().accountChosen).toBe(false);
    const draft = draftById(draftId);
    if (draft === undefined) throw new Error("the draft is gone");
    expect(draft.accountFollowsDefault).toBe(true);
    expect(toolbar().getState().selection.profileId).toBe(WORK_PROFILE);
  });
});

describe("a setup draft holding its own sandbox stays on this device", () => {
  const OTHER_HOST_ID = "host-other";
  const upserts: string[] = [];
  const requestedHostIds: string[] = [];
  const recordRequest =
    vi.fn<(method: string, params: unknown) => Promise<unknown>>();

  function clearTabStrip(): void {
    useTabsStore.setState({
      version: 2,
      items: [],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
      activationHistory: [],
      stripOrder: [],
    });
  }

  beforeEach(() => {
    clearTabStrip();
    upserts.length = 0;
    requestedHostIds.length = 0;
    recordRequest.mockReset();
    recordRequest.mockResolvedValue({ recorded: true });
    resetDraftMirrorCoordinatorForTests();
    resetLandingDraftRetirementsForTests();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    // A Send is issued for the account this window's stores are bound to, as
    // sign-in binds them.
    bindAccountPreferences({ accountId: "user-a", legacyEmail: null });
    recordNegotiatedHostManifest(ORIGIN.hostId, {
      "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
    });
    host.environments = [
      {
        environmentId: ORIGIN.environmentId,
        ownerKind: "user",
        ownerId: "user-a",
      },
    ];
    const binding = setupOriginBinding(() => true);
    host.binding = {
      ...binding,
      directory: {
        ...binding.directory,
        awaitsFirstListing: () => false,
        getLocalHostId: () => null,
        onChange: () => ({ dispose: () => undefined }),
      },
      hostClient: { createRequesterForHostId: () => null },
    };
    host.recordClient = setupOriginClient(
      "user-a",
      recordRequest,
      requestedHostIds,
    );
    host.startTask.mockImplementation(
      (args: LandingStagedSandboxTaskArgs): null => {
        args.hand("epic-new", host.placementHostId ?? HOST_ID);
        args.onCreated?.(sandboxSetupSetupEpicId);
        return null;
      },
    );
  });

  afterEach(() => {
    clearTabStrip();
    host.binding = null;
    host.recordClient = null;
    host.environments = null;
    bindAccountPreferences(null);
    setLandingPlacementHostReader(null);
    resetDraftMirrorCoordinatorForTests();
    resetLandingDraftRetirementsForTests();
    resetNegotiatedManifests();
  });

  function openTabKeys(): ReadonlyArray<string> {
    const tabs = useTabsStore.getState();
    return flattenLayoutRefs({
      version: 2,
      items: tabs.items,
      activeItemId: tabs.activeItemId,
      systemTabs: tabs.systemTabs,
    }).map(tabRefKey);
  }

  /**
   * A setup draft as its opener writes it: a sandbox staged under its own
   * key, and, from the offer, the task that offered setup.
   */
  function installSetupDraft(
    draftId: string,
    origin: typeof ORIGIN | null,
  ): void {
    installSetupOriginDraft(draftId, origin);
    useStagedSandboxStore
      .getState()
      .stage(landingDraftOwnSurfaceKey(draftId), NEW_STAGE);
  }

  /** The landing placement's host, with its draft mirror session bound. */
  function bindPlacementHost(hostId: string) {
    setLandingPlacementHostReader(() => hostId);
    bindLandingAdoptionHost(hostId);
    return acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            });
          }
          if (method === "drafts.upsert") {
            const write = (params as { readonly draft: DraftWrite }).draft;
            upserts.push(write.draftId);
            return Promise.reject(new Error("a setup draft was published"));
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
  }

  it.each([
    { opener: "the offer's Set up", draftId: "offer-draft", origin: ORIGIN },
    {
      opener: "Settings' Set up with an agent",
      draftId: "settings-draft",
      origin: null,
    },
  ])(
    "keeps a draft from $opener unadopted through a placement move and an edit, and sends it on its own sandbox",
    async ({ draftId, origin }) => {
      installSetupDraft(draftId, origin);
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId,
        settings: null,
        create: false,
      });
      const session = bindPlacementHost(HOST_ID);
      await adoptUnadoptedLandingDraftsForHost(HOST_ID, null);
      await session.flush([draftId]);
      expect(draftById(draftId)?.adoption).toEqual({ state: "unadopted" });
      expect(upserts).toEqual([]);

      // The placement moves off the first host and the person types.
      const movedSession = bindPlacementHost(OTHER_HOST_ID);
      mount(draftId, null);
      await waitFor(() => expect(host.editContent).not.toBeNull());
      act(() => {
        host.editContent?.(TYPED, { from: 1, to: 1 });
      });
      await movedSession.flush([draftId]);
      expect(upserts).toEqual([]);
      const row = draftById(draftId);
      if (row === undefined) throw new Error("expected the setup draft");
      expect(landingRowIsForeign(row)).toBe(false);
      expect(
        useLandingDraftStore.getState().drafts.map((draft) => draft.id),
      ).toEqual([draftId]);
      expect(openTabKeys()).toEqual([
        tabRefKey({ kind: "draft", id: draftId }),
      ]);

      await waitFor(() => expect(host.toolbar).not.toBeNull());
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      const recorded = new Promise<void>((resolve) => {
        recordRequest.mockImplementation(() => {
          resolve();
          return Promise.resolve({ recorded: true });
        });
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Submit landing" }),
      );

      await waitFor(() => expect(host.startTask).toHaveBeenCalledTimes(1));
      expect(host.submit).not.toHaveBeenCalled();
      expect(host.startTask.mock.calls[0]?.[0]).toMatchObject({ draftId });
      const sends = Object.values(usePendingSandboxSendStore.getState().sends);
      expect(sends).toHaveLength(1);
      expect(
        readStagedSandbox(pendingSendSurfaceKey(sends[0]?.id ?? "")),
      ).toMatchObject({ target: NEW_STAGE });
      if (origin === null) {
        // Without an origin the record hook hands Send no callback.
        expect(host.startTask.mock.calls[0]?.[0].onCreated).toBeUndefined();
      } else {
        await recorded;
        expect(recordRequest).toHaveBeenCalledExactlyOnceWith(
          "sandboxSetup.recordTaskStarted",
          {
            epicId: origin.epicId,
            repository: origin.repository,
            setupEpicId: sandboxSetupSetupEpicId,
          },
          undefined,
          {
            method: "sandboxSetup.recordTaskStarted",
            version: { major: 1, minor: 0 },
          },
        );
        expect(requestedHostIds).toEqual([origin.hostId]);
      }
    },
  );
});

function bindLandingActions(account: AccountHost) {
  const useActualActions = actualActionHook.current;
  if (useActualActions === null)
    throw new Error("real landing composer actions were not loaded");
  const { result: actions } = renderHook(
    () =>
      useActualActions({
        resolvedHostId: account.hostId,
        client: account.client,
        hostLabel: "Local",
        isPinned: false,
        namedHostDead: false,
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={account.queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  host.realSubmit = (args) => actions.current.submit(args);
  host.realBeginTask = (args) => actions.current.beginTask(args);
}

describe("a staged Send Again uses the press deadline", () => {
  it("settles an owner-stalled resubmit, keeps its staged work, and sends once after Retry", async ({
    signal,
  }) => {
    let sawNotSent = false;
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    const createStarted = Promise.withResolvers<void>();
    const account = createAccountHost({
      "epic.create": () => {
        createStarted.resolve();
        return { roomInfo: null, task: null };
      },
      "epic.getTaskContexts": ({ taskIds }) => {
        return {
          tasks: Object.fromEntries(
            taskIds.map((taskId) => [
              taskId,
              { status: "confirmed-absent" as const },
            ]),
          ),
        };
      },
    });
    actionAccountHost = account;
    account.signIn("user-a");
    const signIn = await createRealSignInBinding();
    actionSignIn = signIn;
    host.writePressBinding = signIn.binding;
    host.placementHostId = account.hostId;
    host.placementClient = account.client;
    recordNegotiatedHostManifest(account.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });

    const ownerResult = Promise.withResolvers<HostOwnershipResult>();
    vi.spyOn(signIn.auth, "readHostOwnership").mockImplementation(
      () => ownerResult.promise,
    );

    // A desktop Send is confirmed under main's preference admission for the
    // signed-in account, so the window is bound as the app binds it.
    await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "staged-send",
      directory: null,
      bindSends: true,
    });
    stopHeldLandingSends = startHeldLandingSends({
      clientFor: (hostId) =>
        hostId === account.hostId ? account.client : null,
    });

    const capturedSettings: ChatRunSettings = {
      ...PICK,
      harnessId: "claude",
      model: "sonnet-5.5",
    };
    const draftId = useLandingDraftStore
      .getState()
      .createDraft(capturedSettings);
    // On the desktop a draft's pick is the account's, served by main, and the
    // draft shell hands it to the composer.
    useComposerRunSettingsStore
      .getState()
      .setLandingDraftRunSelection(draftId, {
        settings: capturedSettings,
        followsDefault: false,
      });
    const shellSettings = (): ChatRunSettings | null =>
      selectLandingDraftRunSelection(
        useComposerRunSettingsStore.getState(),
        draftId,
      )?.settings ?? null;
    useLandingDraftStore.getState().setDraftContent(draftId, TYPED, {
      from: 1,
      to: 1,
    });

    const stagingKey = {
      surface: "landing" as const,
      hostId: account.hostId,
      draftId,
    };
    const worktreePick: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(stagingKey, worktreePick);
    await flushLandingDraftProjection();

    const useActualActions = actualActionHook.current;
    if (useActualActions === null)
      throw new Error("real landing composer actions were not loaded");
    const { result: actions } = renderHook(
      () =>
        useActualActions({
          resolvedHostId: account.hostId,
          client: account.client,
          hostLabel: "Local",
          isPinned: false,
          namedHostDead: false,
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={account.queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    host.realSubmit = (args) => {
      return actions.current.submit(args);
    };
    host.realBeginTask = (args) => actions.current.beginTask(args);

    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: account.hostId,
      sandboxId: "sandbox-awake",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    // The sandbox is already coming up, so the Send rides on that boot.
    useStagedSandboxStore.getState().report(SURFACE, { phase: "creating" });
    publishProviders([
      claudeListing({
        terminalSignedIn: false,
        signedInProfileIds: ["claude-profile"],
      }),
    ]);
    const notSent = Promise.withResolvers<void>();
    const handoffCleared = Promise.withResolvers<void>();
    const stagedSubscription = useStagedSandboxStore.subscribe((state) => {
      const staged = state.bySurface[SURFACE];
      if (staged?.failure?.kind === "not-sent") {
        sawNotSent = true;
        notSent.resolve();
      } else if (sawNotSent && staged === undefined) {
        handoffCleared.resolve();
      }
    });
    actionTestDisposers.add(stagedSubscription);

    host.installEditorDuringRender = true;
    const view = mount(draftId, shellSettings());
    act(() => {
      host.installEditor?.();
    });
    view.rerender(composer(draftId, shellSettings()));

    // No host here can take the task: the Send captures its launch for the
    // sandbox the stage brings up.
    host.placementAdmits = false;
    await userEvent.click(
      screen.getByRole("button", { name: "Submit landing" }),
    );
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        ownerId: draftId,
        sendTaken: true,
        chatLaunch: { settings: capturedSettings },
      }),
    );
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected the live draft runtime");
    const resubmitStarted = Promise.withResolvers<void>();
    const resubmitSettled = Promise.withResolvers<void>();
    let sawResubmit = false;
    actionTestDisposers.add(
      runtime.store.subscribe((state) => {
        if (state.isSubmitting) {
          sawResubmit = true;
          resubmitStarted.resolve();
        } else if (sawResubmit) {
          resubmitSettled.resolve();
        }
      }),
    );

    // The sandbox is up: the draft is resubmitted there, under the deadline
    // of its own Send.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        phase: "handoff",
        createdHostId: account.hostId,
        createdSandboxId: "sandbox-awake",
        handedOffSandboxId: "sandbox-awake",
      });
    });
    const initialOutcome = await Promise.race([
      resubmitStarted.promise.then(() => "submitting" as const),
      notSent.promise.then(() => "not-sent" as const),
    ]);
    if (initialOutcome === "not-sent")
      throw new Error("staged Send Again settled before its real submission");
    const ownerQueryKey = authQueryKeys.hostOwnership(
      signIn.auth,
      "user-a",
      account.hostId,
    );
    const ownerQuery = account.queryClient.getQueryCache().find({
      queryKey: ownerQueryKey,
      exact: true,
    });
    if (ownerQuery?.promise === undefined)
      throw new Error(
        "the submitted draft is still waiting for host ownership",
      );
    const ownerQueryCompletion = ownerQuery.promise;
    expect(ownerQuery.state.status).toBe("pending");
    expect(ownerQuery.state.fetchStatus).toBe("fetching");
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS + 1);
    });
    await Promise.all([notSent.promise, resubmitSettled.promise]);
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: { kind: "not-sent" },
      chatLaunch: { settings: capturedSettings },
    });
    expect(runtime.store.getState().isSubmitting).toBe(false);
    stopHeldLandingSends();
    stopHeldLandingSends = null;
    vi.useRealTimers();
    expect(draftById(draftId)?.content).toEqual(TYPED);
    expect(shellSettings()).toEqual(capturedSettings);
    expect(readStagedWorktreeIntent(stagingKey)).toEqual(worktreePick);
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);

    ownerResult.resolve({
      kind: "ok",
      host: {
        hostId: account.hostId,
        owner: { kind: "user", id: "user-a" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
    await ownerQueryCompletion;
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([]);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await createStarted.promise;
    expect(
      account.sent().filter(({ method }) => method === "epic.create"),
    ).toEqual([{ method: "epic.create", account: "user-a" }]);
    await handoffCleared.promise;
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });
});

describe("a real composer Send deadline during by-hash image preparation", () => {
  it("keeps a Send whose image bytes outlast its deadline, and creates once they arrive", async ({
    signal,
  }) => {
    host.harnesses = {
      harnesses: host.harnesses.harnesses.map((harness) => ({
        ...harness,
        enabled: harness.id === "claude",
      })),
    };
    let uploads = 0;
    const uploaded = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const account = createAccountHost({
      "drafts.putBlob": () => {
        uploads += 1;
        if (uploads === 3) uploaded.resolve();
        return { ok: true };
      },
      "epic.create": () => {
        created.resolve();
        return { roomInfo: null, task: null };
      },
      "epic.getTaskContexts": ({ taskIds }) => ({
        tasks: Object.fromEntries(
          taskIds.map((taskId) => [
            taskId,
            { status: "confirmed-absent" as const },
          ]),
        ),
      }),
    });
    actionAccountHost = account;
    account.signIn("user-a");
    const signIn = await createRealSignInBinding();
    actionSignIn = signIn;
    host.writePressBinding = signIn.binding;
    host.placementHostId = account.hostId;
    host.placementClient = account.client;
    vi.spyOn(signIn.auth, "readHostOwnership").mockResolvedValue({
      kind: "ok",
      host: {
        hostId: account.hostId,
        owner: { kind: "user", id: "user-a" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
    recordNegotiatedHostManifest(account.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });

    // A desktop Send is confirmed under main's preference admission for the
    // signed-in account, so the window is bound as the app binds it.
    await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "by-hash-deadline",
      directory: null,
      bindSends: true,
    });
    stopHeldLandingSends = startHeldLandingSends({
      clientFor: (hostId) =>
        hostId === account.hostId ? account.client : null,
    });

    installFreshIndexedDb();
    const imageHashes: string[] = [];
    const imageSizes: number[] = [];
    const bytesByHash = new Map<string, Uint8Array<ArrayBuffer>>();
    for (let index = 0; index < 3; index += 1) {
      const bytes = new Uint8Array([index + 1, 7, 9, 11]);
      const write = landingImageStore.startImageWrite();
      const hash = await write.put(bytes);
      imageHashes.push(hash);
      imageSizes.push(bytes.byteLength);
      bytesByHash.set(hash, bytes);
      write.end();
    }
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            ...imageHashes.map((hash, index) => ({
              type: "imageAttachment" as const,
              attrs: {
                id: `deadline-image-${index + 1}`,
                fileName: `image-${index + 1}.png`,
                hash,
                mimeType: "image/png",
                size: imageSizes[index],
                byHashEligible: true,
              },
            })),
            { type: "text", text: "send these images" },
          ],
        },
      ],
    };
    const draftId = useLandingDraftStore.getState().createDraft(PICK);
    useLandingDraftStore.getState().setDraftContent(draftId, imageContent, {
      from: 1,
      to: 1,
    });
    await flushLandingDraftProjection();

    bindLandingActions(account);
    host.editorJSON = imageContent;
    const view = mount(draftId, draftSettings(draftId));
    act(() => {
      host.installEditor?.();
      host.editContent?.(imageContent, { from: 1, to: 1 });
    });
    view.rerender(composer(draftId, draftSettings(draftId)));
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Submit landing",
        }).disabled,
      ).toBe(false),
    );
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (runtime === null) throw new Error("expected the live draft runtime");

    const reads = Array.from({ length: 3 }, () => ({
      started: Promise.withResolvers<void>(),
      bytes: Promise.withResolvers<Uint8Array<ArrayBuffer>>(),
      hash: "",
    }));
    let readCount = 0;
    const readImageBytes = landingImageStore.getImageBytes;
    const readSpy = vi
      .spyOn(landingImageStore, "getImageBytes")
      .mockImplementation((hash) => {
        const index = readCount;
        readCount += 1;
        if (index >= reads.length) return readImageBytes(hash);
        const held = reads[index];
        held.hash = hash;
        held.started.resolve();
        return held.bytes.promise;
      });

    try {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const sendButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
      fireEvent.click(sendButton);
      await Promise.all(reads.map(({ started }) => started.promise));
      expect(draftBlobUploadsInFlight(account.hostId)).toBe(3);
      expect(
        account
          .sent()
          .filter(
            ({ method }) =>
              method === "drafts.putBlob" || method === "epic.create",
          ),
      ).toEqual([]);

      // The Send's deadline starts at its create, once its content is final:
      // reads that outlast it do not end the Send.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS);
      });
      vi.useRealTimers();
      expect(runtime.store.getState().isSubmitting).toBe(true);
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();

      const removed = Promise.withResolvers<void>();
      onTestFinished(
        useLandingDraftStore.subscribe(() => {
          if (draftById(draftId) === undefined) removed.resolve();
        }),
      );
      for (const read of reads) {
        const bytes = bytesByHash.get(read.hash);
        if (bytes === undefined) throw new Error("expected a held image read");
        read.bytes.resolve(bytes);
      }
      await uploaded.promise;
      expect(uploads).toBe(3);
      await created.promise;
      expect(
        account.sent().filter(({ method }) => method === "epic.create"),
      ).toHaveLength(1);
      await removed.promise;
      expect(draftById(draftId)).toBeUndefined();
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    } finally {
      for (const read of reads)
        read.bytes.resolve(new Uint8Array([1, 7, 9, 11]));
      readSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("Start once hands an unsent draft to the awake sandbox", () => {
  async function handOffDraft(signal: AbortSignal, harness: StartHarness) {
    return handOffStart(signal, harness, NEW_STAGE);
  }
  async function handOffStart(
    signal: AbortSignal,
    harness: StartHarness,
    target: StagedSandboxTarget,
  ) {
    const guest = actionAccountHost?.hostId ?? "guest-awake";
    const ready = vi.fn(() => true);
    const capture = vi
      .spyOn(remoteSessions, "captureReadyRemoteSession")
      .mockImplementation(
        (id, user) => () => id === guest && user === "user-a" && ready(),
      );
    onTestFinished(() => {
      capture.mockRestore();
    });
    const signIn = await createRealSignInBinding();
    actionSignIn = signIn;
    host.writePressBinding = signIn.binding;
    if (actionAccountHost) actionAccountHost.signIn("user-a");
    else signInUserA();
    const bound = await openBoundLandingWindow(signal, {
      accountId: "user-a",
      windowId: "start-once",
      directory: null,
      bindSends: true,
    });
    host.startOnce = harness;
    const row = { id: harness, available: true, enabled: true, error: null };
    host.harnesses = { harnesses: [row] };
    const settings = {
      ...PICK,
      harnessId: harness,
      model: START_MODELS[harness].slug,
      serviceTier: host.priority ? "priority" : null,
    };
    const draft = useLandingDraftStore.getState();
    const id = draft.createDraft(settings);
    const saved = { settings, followsDefault: true };
    useComposerRunSettingsStore
      .getState()
      .setLandingDraftRunSelection(id, saved);
    const readSaved = () =>
      selectLandingDraftRunSelection(
        useComposerRunSettingsStore.getState(),
        id,
      );
    draft.setDraftContent(id, TYPED, { from: 1, to: 1 });
    const stage = useStagedSandboxStore.getState();
    stage.stage(SURFACE, target);
    stage.report(SURFACE, {
      phase: "creating",
      ownerId: id,
      draftStart: true,
      clientRequestId: "start-once",
    });
    const view = mount(id, settings);
    act(() => {
      host.installEditor?.();
      host.snapshot?.();
    });
    const read = () => {
      const send = screen.getByRole("button", { name: "Send" });
      const model = screen.getByRole("button", {
        name: /luna|astra|Select model/i,
      });
      return {
        label: model.getAttribute("aria-label"),
        disabled:
          send.hasAttribute("disabled") ||
          send.getAttribute("aria-disabled") === "true",
        slug: toolbar().getState().selection.modelSlug,
      };
    };
    const redraw = () => view.rerender(composer(id, settings));
    redraw();
    const before = read();
    act(() => {
      // An already installed pack needs no installation or reconnect refresh.
      host.providers =
        harness === "copilot"
          ? [providerRow("copilot", { status: "installed" })]
          : undefined;
      host.localModels = "pending";
      host.placementHostId = guest;
      host.placementClient =
        actionAccountHost?.client ??
        signIn.binding.hostClient.createRequesterForHostId(guest);
      stage.report(SURFACE, {
        phase: "handoff",
        createdHostId: guest,
        createdSandboxId: "sandbox-awake",
        handedOffSandboxId: "sandbox-awake",
      });
    });
    redraw();
    expect(toolbar().getState().catalog.hostId).toBe(guest);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    const pending = read();
    expect(readSaved()).toMatchObject(saved);
    const answerProviders = (account: "company" | "signed-out") => {
      const provider: ProvidersListResponse["providers"][number] = {
        ...providerRow("codex", null),
        localSignIn: { status: "signed-out", needsSignIn: true },
        profiles:
          account === "signed-out"
            ? []
            : [
                accountProfile({
                  profileId: "company",
                  kind: "managed",
                  label: "Company",
                  authenticated: true,
                }),
              ],
      };
      host.providers = [provider];
      redraw();
    };
    return {
      id,
      view,
      ready,
      bound,
      before,
      pending,
      read,
      answerProviders,
      redraw,
      saved,
      readSaved,
      signIn,
    };
  }

  function pressEditorEnter() {
    const editor = new Editor({
      extensions: buildComposerExtensions({
        pickerStore: createComposerPickerStore(),
        getPlaceholder: () => "",
        onSubmit: {
          current: () => {
            host.editorSubmit?.();
          },
        },
        slashProviderId: "codex",
        getHasPastedImageBytes: () => null,
        getIngestPastedComposerImages: () => null,
      }),
      content: "hello",
    });
    try {
      act(() => {
        editor.commands.keyboardShortcut("Enter");
      });
    } finally {
      editor.destroy();
    }
  }

  describe.for(["click", "Enter"] as const)("%s after handoff", (press) => {
    it.for(["providers first", "models first"] as const)(
      "keeps an early Send until the selected account’s list answers (%s)",
      async (order, { signal }) => {
        const { redraw, answerProviders } = await handOffDraft(signal, "codex");
        const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
        host.realBeginTask = begin;
        if (press === "click")
          fireEvent.click(screen.getByRole("button", { name: "Send" }));
        else pressEditorEnter();
        const waiting = screen.getByRole("button", {
          name: "Waiting for accounts. Press to cancel",
        });
        expect(waiting.getAttribute("aria-busy")).toBe("true");
        expect(begin).not.toHaveBeenCalled();
        if (order === "models first") {
          host.localModels = "luna";
          redraw();
        }
        answerProviders("company");
        expect(begin).not.toHaveBeenCalled();
        expect(host.submit).not.toHaveBeenCalled();
        host.companyModels = "luna";
        redraw();
        await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
        expect(begin).toHaveBeenCalledTimes(1);
        expect(begin.mock.calls[0]?.[0]).toMatchObject({
          content: TYPED,
          hostId: "guest-awake",
        });
        expect(host.submittedHost).toHaveBeenCalledWith("guest-awake");
        expect(host.startTask).not.toHaveBeenCalled();
      },
    );
  });

  const waitingName = "Waiting for accounts. Press to cancel";
  function pressSend() {
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    return screen.getByRole("button", { name: waitingName });
  }

  it.for(["click", "Enter", "Space", "assistive click"] as const)(
    "cancels only from the waiting button by %s",
    async (key, { signal }) => {
      const { answerProviders, id } = await handOffDraft(signal, "codex");
      const send = screen.getByRole("button", { name: "Send" });
      const activate = async () => {
        if (key === "assistive click") fireEvent.click(send, { detail: 0 });
        else if (key === "click") await userEvent.click(send);
        else await userEvent.keyboard(key === "Space" ? " " : "{Enter}");
      };
      send.focus();
      await activate();
      const button = screen.getByRole("button", { name: waitingName });
      expect(document.activeElement).toBe(button);
      pressEditorEnter();
      expect(screen.getByRole("button", { name: waitingName })).toBe(button);
      await activate();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Send" }),
      );
      host.companyModels = "luna";
      answerProviders("company");
      expect(host.submit).not.toHaveBeenCalled();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for(["missing", "empty", "failed"] as const)(
    "keeps the text when Company’s model answer is %s",
    async (result, { signal }) => {
      const { answerProviders, redraw, id } = await handOffDraft(
        signal,
        "codex",
      );
      pressSend();
      answerProviders("company");
      host.companyModels = result;
      redraw();
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      host.companyModels = "luna";
      redraw();
      expect(host.submit).not.toHaveBeenCalled();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for([
    "edit",
    "undo",
    "pick",
    "effort",
    "folder",
    "computer",
    "disconnect",
    "close",
    "unmount",
    "missing",
    "error",
    "signed-out",
    "expired",
  ] as const)(
    "retires the press on %s even if answers come later",
    async (step, { signal }) => {
      const changed = vi.fn<() => void>();
      const subscribe = vi
        .spyOn(remoteSessions, "subscribeRemoteSessionReadiness")
        .mockImplementation((listen) => {
          changed.mockImplementation(listen);
          return () => {
            changed.mockReset();
          };
        });
      onTestFinished(() => {
        subscribe.mockRestore();
      });
      const { view, answerProviders, redraw, ready, id } = await handOffDraft(
        signal,
        "codex",
      );
      const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
      host.realBeginTask = begin;
      pressSend();
      const edit = host.editContent;
      if (!edit) throw new Error("missing document handler");
      act(() => {
        switch (step) {
          case "undo":
          case "edit":
            edit(
              {
                ...TYPED,
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "changed" }],
                  },
                ],
              },
              { from: 1, to: 1 },
            );
            if (step === "undo") edit(TYPED, { from: 1, to: 1 });
            break;
          case "pick":
            commitSelection(toolbar(), "codex", "gpt-6-luna", null);
            break;
          case "effort":
            toolbar().getState().setReasoning("high");
            break;
          case "folder":
            useWorktreeIntentStagingStore.getState().setIntent(
              { surface: "landing", hostId: "guest-awake", draftId: id },
              {
                entries: [
                  {
                    kind: "local",
                    workspacePath: "/other",
                    repoIdentifier: null,
                    isPrimary: true,
                  },
                ],
              },
            );
            break;
          case "computer":
            host.placementHostId = HOST_ID;
            redraw();
            break;
          case "disconnect":
            ready.mockReturnValue(false);
            changed();
            ready.mockReturnValue(true);
            break;
          case "close":
            useLandingDraftStore.getState().closeDraft(id);
            break;
          case "unmount":
            view.unmount();
            break;
          case "missing":
            host.providers = [];
            redraw();
            break;
          case "error":
            host.providersStatus = "error";
            redraw();
            break;
          case "signed-out":
            answerProviders("signed-out");
            break;
          case "expired": {
            const now = Date.now() + ACCOUNT_PROBE_WAIT_MS + 1;
            const clock = vi.spyOn(Date, "now").mockReturnValue(now);
            onTestFinished(() => {
              clock.mockRestore();
            });
            host.localModels = "luna";
            redraw();
            break;
          }
        }
      });
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      if (step !== "unmount") {
        host.providersStatus = "success";
        host.placementHostId = "guest-awake";
        host.companyModels = "luna";
        answerProviders("company");
      }
      expect(begin).not.toHaveBeenCalled();
      expect(host.submit).not.toHaveBeenCalled();
      expect(host.startTask).not.toHaveBeenCalled();
    },
  );

  it("withdraws a waiting press when another window delivers the draft", async ({
    signal,
  }) => {
    const { id, bound, answerProviders } = await handOffDraft(signal, "codex");
    stopHeldLandingSends = startHeldLandingSends({ clientFor: () => null });
    await flushLandingDraftProjection();
    const peer = bound.desktop.openWindow("other-window");
    const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
    host.realBeginTask = begin;
    pressSend();
    bound.desktop.loseNextReply("other-window", "retire-draft");
    act(() => {
      expect(
        peer.landingSends.call({
          kind: "retire-draft",
          draftId: id,
          clearRevision: 0,
          deleteTarget: { hostId: "guest-awake", accountId: "user-a" },
          hostDeleted: false,
          hostDelivered: true,
        }).kind,
      ).toBe("unavailable");
    });
    host.companyModels = "luna";
    answerProviders("company");
    expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
    expect(begin).not.toHaveBeenCalled();
    expect(host.submit).not.toHaveBeenCalled();
  });

  async function recordingGuest(signal: AbortSignal) {
    const requests: unknown[] = [];
    const messages: unknown[] = [];
    const ids = new Set<string>();
    const account = createAccountHost({
      "epic.create": (request) => {
        if (!request.chat?.initialMessage)
          throw new Error("missing first message");
        const { messageId, clientActionId, ...payload } =
          request.chat.initialMessage;
        ids.add(messageId);
        ids.add(clientActionId);
        requests.push({
          ...request,
          chat: { ...request.chat, initialMessage: payload },
        });
        messages.push(payload);
        return { roomInfo: null, task: null };
      },
      "epic.getTaskContexts": ({ taskIds }) => ({
        tasks: Object.fromEntries(
          taskIds.map((taskId) => [
            taskId,
            { status: "confirmed-absent" as const },
          ]),
        ),
      }),
    });
    actionAccountHost = account;
    recordNegotiatedHostManifest(account.hostId, {
      "epic.create": { major: 1, minor: 2 },
      "epic.getTaskContexts": { major: 1, minor: 5 },
    });
    const { id, view, saved, signIn, answerProviders, redraw } =
      await handOffDraft(signal, "codex");
    vi.spyOn(signIn.auth, "readHostOwnership").mockResolvedValue({
      kind: "ok",
      host: {
        hostId: account.hostId,
        owner: { kind: "user", id: "user-a" },
        kind: "personal",
        sharingGeneration: null,
        environmentId: null,
      },
    });
    stopHeldLandingSends = startHeldLandingSends({
      clientFor: (hostId) =>
        hostId === account.hostId ? account.client : null,
    });
    await flushLandingDraftProjection();
    bindLandingActions(account);
    const removed = Promise.withResolvers<void>();
    onTestFinished(
      useLandingDraftStore.subscribe(() => {
        if (!draftById(id)) removed.resolve();
      }),
    );
    return {
      requests,
      messages,
      ids,
      account,
      id,
      view,
      saved,
      answerProviders,
      redraw,
      removed,
    };
  }

  it.for(["Send", "cancel"] as const)(
    "acts once on held Enter starting on %s",
    async (action, { signal }) => {
      const { requests, answerProviders, removed, id } =
        await recordingGuest(signal);
      const user = userEvent.setup();
      const send = screen.getByRole("button", { name: "Send" });
      send.focus();
      if (action === "cancel") await user.keyboard("{Enter}");
      await user.keyboard("[Enter>2/]");
      expect(
        screen.getByRole("button", {
          name: action === "Send" ? waitingName : "Send",
        }),
      ).toBe(send);
      expect(document.activeElement).toBe(send);
      host.companyModels = "luna";
      answerProviders("company");
      if (action === "Send") await removed.promise;
      else expect(draftById(id)?.content).toEqual(TYPED);
      expect(requests).toHaveLength(action === "Send" ? 1 : 0);
    },
  );

  it.for([
    ["Space", "Send"],
    ["pointer", "Send"],
    ["Space", "cancel"],
    ["pointer", "cancel"],
  ] as const)(
    "ignores a %s release after %s changes action",
    async ([input, action], { signal }) => {
      const { answerProviders, requests, removed, id } =
        await recordingGuest(signal);
      vi.useFakeTimers({ toFake: ["Date"] });
      const user = userEvent.setup();
      const send = screen.getByRole("button", { name: "Send" });
      send.focus();
      if (action === "cancel") pressSend();
      if (input === "Space") await user.keyboard("[Space>]");
      else fireEvent.pointerDown(send);
      host.companyModels = "luna";
      if (action === "cancel") {
        vi.setSystemTime(Date.now() + ACCOUNT_PROBE_WAIT_MS + 1);
        answerProviders("company");
      } else pressEditorEnter();
      const name = action === "Send" ? waitingName : "Send";
      expect(screen.getByRole("button", { name })).toBe(send);
      if (input === "Space") await user.keyboard("[/Space]");
      else fireEvent.click(send, { detail: 1 });
      expect(document.activeElement).toBe(send);
      expect(screen.getByRole("button", { name })).toBe(send);
      if (action === "Send") {
        answerProviders("company");
        await removed.promise;
      } else {
        expect(host.submittedHost).not.toHaveBeenCalled();
        expect(draftById(id)?.content).toEqual(TYPED);
      }
      expect(requests).toHaveLength(action === "Send" ? 1 : 0);
    },
  );

  it("uses the ordinary admission deadline once the account is ready", async ({
    signal,
  }) => {
    const { requests, answerProviders, removed, account } =
      await recordingGuest(signal);
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const admission = Promise.withResolvers<null>();
    host.admission.mockReturnValueOnce(admission.promise);
    pressSend();
    vi.setSystemTime(start + ACCOUNT_PROBE_WAIT_MS - 1000);
    host.companyModels = "luna";
    answerProviders("company");
    expect(host.admission).toHaveBeenCalledTimes(1);
    expect(host.submittedHost).not.toHaveBeenCalled();
    vi.setSystemTime(start + ACCOUNT_PROBE_WAIT_MS + 1000);
    await act(async () => {
      admission.resolve(null);
      await admission.promise;
    });
    expect(host.submittedHost.mock.calls).toEqual([[account.hostId]]);
    await removed.promise;
    expect(requests).toHaveLength(1);
    expect(host.startTask).not.toHaveBeenCalled();
  });

  it.for(["PHM", "PMH", "HPM", "HMP", "MPH", "MHP"])(
    "matches the full ordinary create when Enter races click and lists answer %s",
    async (order, { signal }) => {
      host.delayGuestHarnesses = true;
      const {
        requests,
        messages,
        ids,
        account,
        view,
        saved,
        answerProviders,
        redraw,
        removed,
      } = await recordingGuest(signal);
      expect(toolbar().getState().catalog.harnesses).toBeUndefined();
      // Hold launch identity and time constant across the two independent sends.
      vi.useFakeTimers({ toFake: ["Date"] });
      const launch = vi
        .spyOn(prestart, "takeNewChatLaunchIds")
        .mockReturnValue({
          epicId: crypto.randomUUID(),
          chatId: crypto.randomUUID(),
          close: () => undefined,
        });
      onTestFinished(() => {
        launch.mockRestore();
      });
      const atPress = buildChatRunSettings(toolbar().getState());
      const send = screen.getByRole("button", { name: "Send" });
      fireEvent.pointerDown(send);
      pressEditorEnter();
      const waiting = screen.getByRole("button", { name: waitingName });
      fireEvent.click(waiting, { detail: 1 });
      pressEditorEnter();
      for (const step of order) {
        if (step === "P") answerProviders("company");
        else {
          if (step === "H") host.delayGuestHarnesses = false;
          else host.companyModels = "luna";
          redraw();
        }
      }
      await removed.promise;
      expect(host.startTask).not.toHaveBeenCalled();
      expect(host.submittedHost.mock.calls).toEqual([[account.hostId]]);
      expect(messages).toMatchObject([
        { content: TYPED, settings: { ...atPress, profileId: "company" } },
      ]);

      // A fresh, ordinary press on this computer must carry exactly the same
      // message, including its sender, account context and all run settings.
      view.unmount();
      const draft = useLandingDraftStore.getState();
      const other = draft.createDraft(atPress);
      useComposerRunSettingsStore
        .getState()
        .setLandingDraftRunSelection(other, { ...saved, settings: atPress });
      draft.setDraftContent(other, TYPED, { from: 1, to: 1 });
      await flushLandingDraftProjection();
      const normal = mount(other, atPress);
      act(() => {
        host.installEditor?.();
        host.snapshot?.();
      });
      normal.rerender(composer(other, atPress));
      const done = Promise.withResolvers<void>();
      onTestFinished(
        useLandingDraftStore.subscribe(() => {
          if (!draftById(other)) done.resolve();
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await done.promise;
      expect(requests).toEqual([requests[0], requests[0]]);
      expect(ids.size).toBe(4);
    },
  );

  it.for(["personal", "team"] as const)(
    "accepts a positive Local answer after an automatic %s start",
    async (kind, { signal }) => {
      const key =
        kind === "team" ? JSON.stringify(["user-a", "team-1"]) : "user-a";
      useSandboxShapeMemoryStore.getState().setAutoStart(key, true);
      onTestFinished(() => {
        useSandboxShapeMemoryStore.getState().setAutoStart(key, false);
      });
      const target: StagedSandboxTarget =
        kind === "personal"
          ? NEW_STAGE
          : {
              ...NEW_STAGE,
              configuration: {
                kind: "team",
                teamId: "team-1",
                teamName: "acme",
              },
            };
      const { redraw } = await handOffStart(signal, "codex", target);
      pressSend();
      const local: ProvidersListResponse["providers"][number] = {
        ...providerRow("codex", null),
        localSignIn: { status: "signed-in", needsSignIn: false },
      };
      host.providers = [local];
      host.localModels = "luna";
      redraw();
      await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
      expect(host.submit.mock.calls[0]?.[0].toolbar.selection).toEqual({
        harnessId: "codex",
        modelSlug: "gpt-6-luna",
        profileId: null,
      });
      expect(host.startTask).not.toHaveBeenCalled();
    },
  );

  it("never takes Local on expiry of a pending login", async ({ signal }) => {
    const { redraw, answerProviders, id } = await handOffDraft(signal, "codex");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    pressSend();
    host.providers = [{ ...providerRow("codex", null), authPending: true }];
    host.localModels = "luna";
    redraw();
    expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCOUNT_PROBE_WAIT_MS);
    });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(draftById(id)?.content).toEqual(TYPED);
    host.companyModels = "luna";
    answerProviders("company");
    expect(host.submit).not.toHaveBeenCalled();
  });

  it("drops the label when the guest returns an empty list", async ({
    signal,
  }) => {
    const { redraw, pending, read } = await handOffDraft(signal, "codex");
    expect(pending.label).toBe("GPT-6-Luna, Thinking Low");
    host.localModels = "empty";
    redraw();
    expect(read().label).toBe("GPT-6-Luna, Thinking Low");
    host.providers = [];
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("does not carry the label to a different computer", async ({ signal }) => {
    const { redraw, pending, read, signIn } = await handOffDraft(
      signal,
      "codex",
    );
    expect(pending.label).toBe("GPT-6-Luna, Thinking Low");
    host.placementHostId = HOST_ID;
    host.placementClient =
      signIn.binding.hostClient.createRequesterForHostId(HOST_ID);
    redraw();
    expect(read().label).toBe("Select model");
  });

  it.for(["providers first", "models first", "together"] as const)(
    "keeps the label until the default account’s own models arrive (%s)",
    async (order, { signal }) => {
      const {
        before,
        pending,
        read,
        answerProviders,
        redraw,
        saved,
        readSaved,
      } = await handOffDraft(signal, "codex");
      const luna = "GPT-6-Luna, Thinking Low";
      const slug = saved.settings.model;
      expect(before).toEqual({ label: luna, disabled: false, slug });
      expect(pending).toEqual({ label: luna, disabled: false, slug });
      if (order !== "providers first") {
        host.localModels = "luna";
        if (order === "models first") {
          redraw();
          expect(read()).toEqual({ label: luna, disabled: false, slug });
        }
      }
      answerProviders("company");
      expect(toolbar().getState().selection.profileId).toBe("company");
      const company = { label: luna + ", Company", disabled: false, slug };
      expect(read()).toEqual(company);
      host.companyModels = "luna";
      redraw();
      expect(read()).toEqual({
        ...company,
        label: "Guest Luna, Thinking Low, Company",
      });
      expect(readSaved()).toMatchObject(saved);
    },
  );

  // Named default, Terminal-only login, managed pack and cloud-backed staging.
  describe.for(["codex", "claude", "copilot", "traycer"] as const)(
    "%s guest",
    (harness) => {
      it.for(["luna", "missing", "empty", "failed", "late"] as const)(
        "replaces the staged label on the guest’s own answer (%s)",
        async (result, { signal }) => {
          const { before, pending, read, answerProviders, redraw } =
            await handOffDraft(signal, harness);
          const name = START_MODELS[harness].label;
          expect(before.label).toContain(name);
          expect(pending.label).toBe(before.label);
          if (harness === "codex") answerProviders("company");
          else {
            const providers: ProviderCliState[] = [];
            if (harness !== "traycer") {
              const row =
                harness === "copilot"
                  ? providerRow("copilot", { status: "installed" })
                  : providerRow("claude-code", null);
              providers.push({
                ...row,
                auth: { ...row.auth, status: "authenticated" },
              });
            }
            host.providers = providers;
            redraw();
          }
          expect(read().label).toContain(name + ", Thinking Low");
          const list = harness === "codex" ? "companyModels" : "localModels";
          if (result === "late") {
            host[list] = "placeholder";
            redraw();
            expect(read().label).toContain(name + ", Thinking Low");
          }
          const answer = result === "late" ? "luna" : result;
          host[list] = answer;
          redraw();
          const state = toolbar().getState();
          if (harness === "copilot" && answer !== "luna")
            expect(state.catalog.waitingForPack).toBe(true);
          expect(state.handoffLabel).toBeNull();
          if (answer === "luna") expect(read().label).toContain("Guest Luna");
          else expect(read().label).not.toContain(name);
        },
      );
    },
  );

  it("releases the label when all accounts are signed out", async ({
    signal,
  }) => {
    const { answerProviders, redraw, read } = await handOffDraft(
      signal,
      "codex",
    );
    host.localModels = "luna";
    answerProviders("signed-out");
    expect(read().label).toContain("GPT-6-Luna");
    host.localModels = "pending";
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("releases a finished model answer when the provider list fails", async ({
    signal,
  }) => {
    const { redraw, read } = await handOffDraft(signal, "codex");
    host.providersStatus = "error";
    host.localModels = "empty";
    redraw();
    expect(read().label).toBe("Select model");
  });

  it("drops the label on an explicit account change for the same model", async ({
    signal,
  }) => {
    const { answerProviders, read } = await handOffDraft(signal, "codex");
    answerProviders("company");
    act(() => {
      commitSelection(toolbar(), "codex", "gpt-6-luna", null);
    });
    expect(read().label).toMatch(/^Select model/);
  });

  it.for([
    { minor: 9, outcome: "error" },
    { minor: 10, outcome: "error" },
    { minor: 9, outcome: "success" },
    { minor: 10, outcome: "success" },
  ] as const)(
    "review async list 10.$minor $outcome",
    async ({ minor, outcome }, { signal }) => {
      recordNegotiatedHostManifest("guest-awake", {
        "providers.list": { major: 10, minor },
      });
      const answer = Promise.withResolvers<{ providers: ProviderCliState[] }>();
      const original = providerReads.useList.getMockImplementation();
      if (!original) throw new Error("Missing provider fixture");
      onTestFinished(() => {
        providerReads.useList.mockImplementation(original);
      });
      providerReads.useList.mockImplementation(
        function useAsyncList(_client, activity) {
          const guest = host.placementHostId === "guest-awake";
          return useQuery(
            queryOptions({
              queryKey: ["providers.list", guest],
              enabled: activity.enabled,
              subscribed: activity.subscribed,
              queryFn: () => (guest ? answer.promise : { providers: [] }),
              retry: false,
              staleTime: Infinity,
            }),
          );
        },
      );
      const { read, redraw } = await handOffDraft(signal, "codex");
      host.localModels = "empty";
      redraw();
      expect(read().label).toContain("GPT-6-Luna");
      // Only the query notification can now change the displayed name.
      if (outcome === "error") answer.reject(new Error("offline"));
      else answer.resolve({ providers: [] });
      await waitFor(() => expect(read().label).toBe("Select model"));
    },
  );

  it.for(["permission", "effort", "environment", "tier"] as const)(
    "cancels a changed effective %s before task admission",
    async (change, { signal }) => {
      host.delayGuestHarnesses = true;
      host.priority = change === "tier";
      const { requests, id, redraw, answerProviders } =
        await recordingGuest(signal);
      if (!host.realBeginTask) throw new Error("missing task admission");
      const begin = vi.fn(host.realBeginTask);
      host.realBeginTask = begin;
      expect(toolbar().getState()).toMatchObject({
        permission: "supervised",
        reasoning: "low",
        serviceTier: change === "tier" ? "priority" : "",
      });
      pressSend();
      host.environment = "environment-a";
      answerProviders("company");
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      if (change === "environment") host.environment = "environment-b";
      host.companyModels = change === "effort" ? "high" : "luna";
      redraw();
      host.delayGuestHarnesses = false;
      if (change === "permission") {
        const row = {
          id: "codex",
          available: true,
          enabled: true,
          error: null,
          supportedPermissionModes: ["full_access"],
        };
        host.harnesses = { harnesses: [row] };
      }
      redraw();
      if (change === "permission")
        expect(toolbar().getState().permission).toBe("full_access");
      if (change === "tier") expect(toolbar().getState().serviceTier).toBe("");
      if (change === "effort")
        expect(toolbar().getState().reasoning).toBe("high");
      expect(begin).not.toHaveBeenCalled();
      expect(requests).toEqual([]);
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for([true, false])(
    "wakes on the final harness answer alone (provisional available %s)",
    async (available, { signal }) => {
      const { requests, redraw, answerProviders, removed } =
        await recordingGuest(signal);
      pressSend();
      const row = {
        id: "codex",
        enabled: true,
        available,
        availabilityPending: true,
        error: null,
      };
      host.harnesses = { harnesses: [row] };
      answerProviders("company");
      host.companyModels = "luna";
      redraw();
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      expect(toolbar().getState().handoffLabel).toBeNull();
      const ready = { ...row, available: true, availabilityPending: false };
      host.harnesses = { harnesses: [ready] };
      redraw();
      expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
      await removed.promise;
      expect(requests).toHaveLength(1);
    },
  );

  it.for(["login", "payer"] as const)(
    "cancels a press when the %s changes before Company’s models arrive",
    async (change, { signal }) => {
      const { messages, id, answerProviders, redraw } =
        await recordingGuest(signal);
      const original = useAccountContextStore.getState().accountContext;
      expect(original).toEqual({ type: "PERSONAL" });
      onTestFinished(() => {
        useAccountContextStore.setState({ accountContext: original });
      });
      if (!host.realBeginTask) throw new Error("missing task admission");
      const begin = vi.fn(host.realBeginTask);
      host.realBeginTask = begin;
      pressSend();
      if (change === "payer")
        act(() =>
          useAccountContextStore
            .getState()
            .setAccountContext({ type: "TEAM", teamId: "org-acme" }),
        );
      answerProviders("company");
      expect(toolbar().getState().selection.profileId).toBe("company");
      if (change === "login") {
        expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
        const row = host.providers?.[0];
        if (!row) throw new Error("missing Company provider");
        const local: ProvidersListResponse["providers"][number] = {
          ...row,
          localSignIn: { status: "signed-in", needsSignIn: false },
        };
        host.providers = [local];
        host.localModels = "luna";
      } else host.companyModels = "luna";
      redraw();
      expect(toolbar().getState().selection.profileId).toBe(
        change === "login" ? null : "company",
      );
      expect(begin).not.toHaveBeenCalled();
      expect(messages).toEqual([]);
      expect(host.submittedHost).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      expect(draftById(id)?.content).toEqual(TYPED);
    },
  );

  it.for(["empty", "missing", "failed"] as const)(
    "waits past a provisional %s list for Company’s model",
    async (result, { signal }) => {
      const { answerProviders, redraw } = await handOffDraft(signal, "codex");
      const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
      host.realBeginTask = begin;
      pressSend();
      host.localModels = result;
      redraw();
      expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
      answerProviders("company");
      expect(begin).not.toHaveBeenCalled();
      host.companyModels = "luna";
      redraw();
      await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
      expect(begin).toHaveBeenCalledTimes(1);
      expect(begin.mock.calls[0]?.[0].toolbar.selection).toEqual({
        harnessId: "codex",
        modelSlug: "gpt-6-luna",
        profileId: "company",
      });
    },
  );

  it("does not offer an early press on a provisional replacement", async ({
    signal,
  }) => {
    const { redraw, read } = await handOffDraft(signal, "codex");
    host.localModels = "missing";
    redraw();
    expect(read().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.queryByRole("button", { name: waitingName })).toBeNull();
  });

  it("waits for the harness list even when Company and its model have answered", async ({
    signal,
  }) => {
    host.delayGuestHarnesses = true;
    onTestFinished(() => {
      host.delayGuestHarnesses = false;
    });
    const { answerProviders, redraw } = await handOffDraft(signal, "codex");
    const begin = vi.fn((_input: LandingTaskBeginArgs) => true);
    host.realBeginTask = begin;
    expect(toolbar().getState().catalog.harnesses).toBeUndefined();
    pressSend();
    answerProviders("company");
    host.companyModels = "luna";
    redraw();
    expect(screen.getByRole("button", { name: waitingName })).toBeTruthy();
    expect(begin).not.toHaveBeenCalled();
    host.delayGuestHarnesses = false;
    redraw();
    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
    expect(begin).toHaveBeenCalledTimes(1);
  });
});
