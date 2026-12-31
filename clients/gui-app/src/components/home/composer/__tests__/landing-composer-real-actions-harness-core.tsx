import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { create } from "zustand";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import type { ReactElement } from "react";
import type { ReactNode } from "react";
import { expect, vi } from "vitest";
import { useSyncExternalStore } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxCreateRequest,
} from "@traycer/protocol/host/sandbox-control";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";

export const HOST_ID = "host-test";
export const WORK_PROFILE = "work-profile";
export const LANDING_SURFACE = "landing:window-test";

interface HostEntryFixture {
  readonly hostId: string;
  readonly label: string;
  readonly kind: "local";
  readonly websocketUrl: string;
  readonly version: string;
  readonly transportDialability: "dialable";
}

export interface HostDirectoryFixture extends Pick<
  HostDirectoryService,
  "refreshAfterJoinedMiss"
> {
  readonly findById: (hostId: string) => HostEntryFixture | null;
  readonly refresh: () => Promise<ReadonlyArray<HostEntryFixture>>;
  readonly getLocalHostId: () => string | null;
  readonly onChange: () => { readonly dispose: () => void };
}

interface OriginClientFixture {
  readonly getRequestContextUserId: () => string | null;
  readonly request: (method: string, payload: unknown) => Promise<unknown>;
  readonly requestWithSignalRequiringHostMethodVersion: (
    method: string,
    payload: unknown,
  ) => Promise<unknown>;
}

interface EnvironmentFixture {
  readonly environmentId: string;
  readonly ownerKind: "user" | "organization";
  readonly ownerId: string;
  readonly label: string;
}

interface RecordedHostRequest {
  readonly method: string;
  readonly payload: unknown;
}

const host = vi.hoisted(() => ({
  toolbar: null as ComposerToolbarStore | null,
  editContent: null as ComposerBodyProps["onDocumentChange"] | null,
  /** What the editor holds when it is not the default text; `null` is `TYPED`. */
  content: null as JsonContent | null,
  installEditor: null as (() => void) | null,
  /** Draw the body's `header` slot (the ideas row); off, the body draws none. */
  renderHeader: false,
  /** The words `insertDictatedText` was asked to put in the box, in order. */
  dictated: [] as Array<string>,
  noteAuthoredEdit: null as (() => void) | null,
  codexAvailable: false,
  hostlessSource: false,
  providers: undefined as ReadonlyArray<ProviderCliState> | undefined,
  providerStatus: "success" as "pending" | "error" | "success",
  providerFetching: false,
  providerStale: false,
  providerRevision: 0,
  providerListeners: new Set<() => void>(),
  binding: null as {
    readonly auth: object;
    readonly directory: HostDirectoryFixture;
  } | null,
  placementClient: null as {
    readonly getActiveHost: () => HostDirectoryEntry | null | undefined;
    readonly getActiveHostId: () => string | null;
  } | null,
  composerQueryClient: null as QueryClient | null,
  originClient: null as OriginClientFixture | null,
  environments: [] as Array<EnvironmentFixture>,
  recordedHostRequests: [] as Array<RecordedHostRequest>,
  useRealSend: false,
  observeSubmit: null as
    | ((
        observation:
          | { readonly kind: "returned"; readonly value: unknown }
          | { readonly kind: "threw"; readonly error: unknown },
      ) => void)
    | null,
  sendDisabledHint: null as string | null,
  placementHostId: "host-test",
  placementFollowsEffective: false,
  composerHostId: null as string | null,
  poolControlsEnabled: false,
  poolUser: null as AuthenticatedUser | null,
  authUserRefetch: vi.fn<
    () => Promise<{
      readonly data: AuthenticatedUser | null;
      readonly isError: boolean;
    }>
  >(() => Promise.resolve({ data: null, isError: true })),
  poolCatalogue: null as SandboxCatalogue | null,
  poolDirectoryEntry: null as HostDirectoryEntry | null,
  poolDirectoryListeners: new Set<() => void>(),
  poolCreateSandbox:
    vi.fn<(input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>>(),
  poolGetTeamEnvironment:
    vi.fn<(teamId: string) => Promise<TeamEnvironmentFetchResult>>(),
  poolOpenTransport: vi.fn<
    (hostId: string) => {
      readonly close: () => void;
      readonly closeWithReason: (reason: string) => void;
    }
  >(),
  createDispatchHostIds: [] as Array<string | null>,
  /** Draws the real composer, editor and all, in place of the stub. */
  realBody: false,
}));

export function updateProvidersQuery(update: {
  readonly providers?: ReadonlyArray<ProviderCliState> | undefined;
  readonly status?: "pending" | "error" | "success";
  readonly fetching?: boolean;
  readonly stale?: boolean;
}): void {
  if (Object.hasOwn(update, "providers")) host.providers = update.providers;
  if (update.status !== undefined) host.providerStatus = update.status;
  if (update.fetching !== undefined) host.providerFetching = update.fetching;
  if (update.stale !== undefined) host.providerStale = update.stale;
  host.providerRevision += 1;
  for (const listener of host.providerListeners) listener();
}

export function setCodexProviderQuery(
  status: "pending" | "error" | "success",
  fetching: boolean,
): void {
  updateProvidersQuery({
    providers: status === "pending" ? undefined : [signedOutCodex()],
    status,
    fetching,
    stale: false,
  });
}

const createEpic = vi.hoisted(() =>
  vi.fn((_input: unknown): Promise<unknown> => Promise.resolve(undefined)),
);

export function sharedComposerMocks() {
  return { host, createEpic };
}

const PLACEMENT_CLIENT = vi.hoisted(() => {
  let activeHost: null | undefined = undefined;
  const clients = new Map<
    string,
    {
      readonly getActiveHostId: () => string;
      readonly getActiveHost: () => null | undefined;
    }
  >();
  return {
    /** The client addressing `hostId`, as the real binding gives one per host. */
    forHost: (hostId: string) => {
      const existing = clients.get(hostId);
      if (existing !== undefined) return existing;
      const client = {
        getActiveHostId: () => hostId,
        getRequestContextUserId: () =>
          useAuthStore.getState().contextMetadata?.userId ?? null,
        // Returning undefined skips the dialable check; null models a host still starting.
        getActiveHost: () => activeHost,
      };
      clients.set(hostId, client);
      return client;
    },
    setUnavailable: (unavailable: boolean) => {
      activeHost = unavailable ? null : undefined;
    },
  };
});

export function setComposerPlacementUnavailable(unavailable: boolean): void {
  PLACEMENT_CLIENT.setUnavailable(unavailable);
}

/**
 * An unnamed placement with no pin follows the mounted selection authority's
 * effective host, as the real hook does, instead of `host.placementHostId`.
 */
export function setComposerPlacementFollowsEffective(follows: boolean): void {
  host.placementFollowsEffective = follows;
}

/** The host the mounted composer is placed on: what it handed `ComposerBody`. */
export function composerPlacedHostId(): string | null {
  return host.composerHostId;
}

export function setComposerPlacementHostless(hostless: boolean): void {
  host.hostlessSource = hostless;
}

let releaseCreate = (): void => undefined;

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

const HARNESS_CATALOG = {
  harnesses: [harnessRow("claude", {}), harnessRow("codex", {})],
};
const CLAUDE_ONLY_CATALOG = {
  harnesses: [
    harnessRow("claude", {}),
    harnessRow("codex", { available: false }),
  ],
};

const CLAUDE_MODELS = { models: [modelOption("claude", "sonnet-5.5")] };
const CODEX_MODELS = { models: [modelOption("codex", "gpt-6-astra")] };

export const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

export const EMPTY_TERMINAL: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-5.5",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => host.content ?? TYPED,
    isEmpty: () =>
      extractPlainTextFromComposerJSONContent(host.content ?? TYPED) === "",
    clear: () => undefined,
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
    insertPlainText: () => undefined,
    insertDictatedText: (text) => {
      host.dictated.push(text);
      const filled: JsonContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: `${text.trim()} ` }],
          },
        ],
      };
      host.content = filled;
      host.editContent?.(filled, { from: 1, to: 1 });
    },
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-create-mutation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-create-mutation")
  >()),
  useEpicCreateForClient: (
    client: { readonly getActiveHostId: () => string | null } | null,
  ) => ({
    mutateAsync: (request: unknown) => {
      host.createDispatchHostIds.push(client?.getActiveHostId() ?? null);
      return createEpic(request);
    },
    isPending: false,
  }),
}));
vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessesQueryForClient: () => ({
      data: host.codexAvailable ? HARNESS_CATALOG : CLAUDE_ONLY_CATALOG,
    }),
    useGuiHarnessModelsQueryForClient: (
      _client: unknown,
      harnessId: string,
    ) => ({
      data: harnessId === "claude" ? CLAUDE_MODELS : CODEX_MODELS,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({
    data: undefined,
    isPending: true,
    isFetching: false,
    fetchStatus: "idle" as const,
    isError: false,
  }),
}));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));
vi.mock("@/components/home/composer/composer-body", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<
      typeof import("@/components/home/composer/composer-body")
    >();
  const { ComposerSendButton } =
    await import("@/components/home/composer/composer-send-button");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      host.toolbar = props.toolbarStore;
      host.composerHostId = props.hostId;
      host.editContent = props.onDocumentChange;
      host.noteAuthoredEdit = props.onAuthoredDocumentChange ?? null;
      host.sendDisabledHint = props.workspaceDisabledHint;
      host.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      if (host.realBody) return React.createElement(actual.ComposerBody, props);
      const send = host.useRealSend
        ? React.createElement(ComposerSendButton, {
            canSubmit: props.canSubmit,
            attachmentPending: props.attachmentPending,
            onSubmit: props.onSubmit,
            activeTurnStatus: null,
            stopDisabled: true,
            onStopTurn: null,
            disabledHint: props.workspaceDisabledHint,
          })
        : React.createElement(
            "button",
            {
              type: "button",
              disabled: props.isSubmitting || !props.canSubmit,
              onClick:
                host.observeSubmit === null
                  ? props.onSubmit
                  : () => {
                      const forward: () => unknown = props.onSubmit;
                      const observer = host.observeSubmit;
                      let value: unknown;
                      try {
                        value = forward();
                      } catch (error: unknown) {
                        observer?.({ kind: "threw", error });
                        return;
                      }
                      observer?.({ kind: "returned", value });
                    },
            },
            "Submit landing",
          );
      return React.createElement(
        React.Fragment,
        null,
        host.renderHeader ? props.header : null,
        props.topBanner,
        send,
      );
    },
  };
});
vi.mock("@/hooks/host/use-composer-placement", async () => {
  const { useSurfaceHostSelectionStore } =
    await import("@/stores/host/surface-host-selection-store");
  const { useEffectiveHostId } =
    await import("@/hooks/host/use-effective-host-id");
  return {
    useComposerPlacement: (overrideHostId: string | null) => {
      const selection = useSurfaceHostSelectionStore(
        (state) => state.selections[LANDING_SURFACE] ?? null,
      );
      const effectiveHostId = useEffectiveHostId();
      const ambientHostId = host.placementFollowsEffective
        ? effectiveHostId
        : host.placementHostId;
      const resolvedHostId =
        overrideHostId ??
        selection ??
        (host.hostlessSource ? null : ambientHostId);
      const placementClient =
        host.placementClient ??
        (resolvedHostId === null
          ? null
          : PLACEMENT_CLIENT.forHost(resolvedHostId));
      const target = {
        resolvedHostId,
        client: placementClient,
        hostLabel:
          resolvedHostId === null ||
          placementClient?.getActiveHost()?.kind === "local" ||
          resolvedHostId === HOST_ID
            ? "Local"
            : "Acme sandbox",
        isPinned: overrideHostId !== null || selection !== null,
        namedHostDead: false,
      };
      return {
        pin: {
          selection,
          setSelection: (hostId: string | null) => {
            host.placementHostId = hostId ?? HOST_ID;
            useSurfaceHostSelectionStore
              .getState()
              .setSelection(LANDING_SURFACE, hostId);
          },
          resolvedHostId,
          isPinned: selection !== null,
          readResolvedHostId: () => {
            const currentSelection =
              useSurfaceHostSelectionStore.getState().selections[
                LANDING_SURFACE
              ] ?? null;
            const authority = useSelectionAuthorityStore.getState();
            const defaultHostId = host.hostlessSource
              ? null
              : (overrideHostId ??
                (host.placementFollowsEffective
                  ? readEffectiveHostIdSnapshot()
                  : host.placementHostId));
            return resolvedSurfaceHostId(currentSelection, defaultHostId, {
              authorityAttached: authority.attached,
              leases: authority.leases,
            });
          },
          latchOnFirstUse: () => undefined,
        },
        target,
        submitTarget: target,
        followsEffective: overrideHostId === null && selection === null,
        hostLabelFor: () => target.hostLabel,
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
    useComposerSurfaceHostKey: () => LANDING_SURFACE,
  }),
);
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: HOST_ID,
            name: "Local",
            isLocalMachine: true,
          }),
        ],
      }),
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
/** Whether the person is speaking into the composer. */
export const useDictationSession = create<{ readonly open: boolean }>(() => ({
  open: false,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationSessionOpen: useDictationSession((state) => state.open),
    dictationPreparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-landing-image-fetcher", () => ({
  useLandingImageFetcher: () => vi.fn(),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: host.poolUser,
    refetch: () => host.authUserRefetch(),
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({
      data: host.poolCatalogue ?? {
        providers: [],
      },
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
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => host.poolOpenTransport,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-get-readiness-query", () => ({
  useSandboxGetReadiness: () => ({
    data: "This create takes about 1 minute.",
    isSuccess: true,
    isFetching: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-operation", () => ({
  useSandboxOperation: () => null,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfigurationOnHost: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
    useSandboxSettingsOperation: () => null,
    useSandboxRetryApplyingSupported: () => false,
    useSandboxGuestSetupRepairSupported: () => false,
    useSandboxRepairGuestSetupOnHost: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
  }),
);
vi.mock(
  "@/hooks/sandboxes/use-team-bundle-balances",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-team-bundle-balances")
    >()),
    useTeamBundleBalances: () => () => (host.poolControlsEnabled ? 0 : null),
    useReadTeamBundleBalance: () => () => Promise.resolve(null),
  }),
);
vi.mock(
  "@/components/epic-canvas/sidebar/use-folderless-terminal-target",
  () => ({
    useFolderlessTerminalTarget: () => null,
  }),
);
vi.mock("@/lib/host", () => {
  const directory = {
    getLocalHostId: () => null,
    awaitsFirstListing: () => false,
    knownHostIds: () => [],
    refresh: vi.fn(),
    refreshAfterJoinedMiss: () => undefined,
    findById: (hostId: string) =>
      host.poolDirectoryEntry?.hostId === hostId
        ? host.poolDirectoryEntry
        : null,
    onChange: (listener: () => void) => {
      host.poolDirectoryListeners.add(listener);
      return {
        dispose: () => host.poolDirectoryListeners.delete(listener),
      };
    },
  };
  const auth = {
    environmentCloud: () => ({ onOriginSignIn: () => true }),
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
    createSandbox: host.poolCreateSandbox,
    getTeamEnvironment: host.poolGetTeamEnvironment,
  };
  const hostClient = {
    createRequesterForHostId: (hostId: string | null) =>
      hostId === null ? null : PLACEMENT_CLIENT.forHost(hostId),
  };
  return {
    useHostBinding: () =>
      host.poolControlsEnabled ? { auth, directory, hostClient } : host.binding,
    useHostClient: () => null,
    useAuthService: () => auth,
    useHostDirectory: () => directory,
    useHostRuntimeClient: () => null,
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => host.originClient,
}));
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => host.originClient,
}));
vi.mock("@/hooks/host/use-host-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for")
  >()),
  buildDialableHostClient: () => host.originClient,
}));
vi.mock(
  "@/hooks/environment/use-environment-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-list-query")
    >()),
    useEnvironmentListQuery: () => ({
      data: { environments: host.environments },
    }),
  }),
);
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
vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: () => {
      useSyncExternalStore(
        (listener) => {
          host.providerListeners.add(listener);
          return () => host.providerListeners.delete(listener);
        },
        () => host.providerRevision,
      );
      if (host.providers === undefined || host.providerStatus === "pending") {
        return {
          status: host.providerStatus,
          isStale: host.providerStale,
          data: undefined,
          isError: host.providerStatus === "error",
          isPending: host.providerStatus === "pending",
          isSuccess: host.providerStatus === "success",
          isFetching: host.providerFetching,
          fetchStatus: host.providerFetching
            ? ("fetching" as const)
            : ("idle" as const),
        };
      }
      return {
        status: host.providerStatus,
        isStale: host.providerStale,
        data: { providers: host.providers },
        isError: host.providerStatus === "error",
        isPending: false,
        isSuccess: host.providerStatus === "success",
        isFetching: host.providerFetching,
        fetchStatus: host.providerFetching
          ? ("fetching" as const)
          : ("idle" as const),
      };
    },
  }),
);

import { LandingComposer } from "../landing-composer";
import { ComposerWithDraftShell } from "./composer-with-draft-shell.fixture";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  readEffectiveHostIdSnapshot,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import {
  resolvedSurfaceHostId,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

function accountProfile(profileId: string, label: string): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind: "managed",
    authType: "oauth",
    label,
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
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function signedOutClaude(): ProviderCliState {
  return {
    ...providerRow("claude-code", null),
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: [
      {
        profileId: "terminal-login",
        enabled: true,
        kind: "ambient",
        authType: "oauth",
        label: "Terminal",
        auth: {
          status: "unauthenticated",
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
      },
      accountProfile(WORK_PROFILE, "Work"),
    ],
  };
}

function signedOutCodex(): ProviderCliState {
  return {
    ...providerRow("codex", null),
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    profiles: [
      {
        profileId: "terminal-login",
        enabled: true,
        kind: "ambient",
        authType: "oauth",
        label: "Terminal",
        auth: {
          status: "unauthenticated",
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
      },
      ...["one", "two", "three", "four"].map((suffix) =>
        accountProfile(`codex-${suffix}`, `Codex ${suffix}`),
      ),
    ],
  };
}

export function toolbar(): ComposerToolbarStore {
  if (host.toolbar === null) throw new Error("the composer did not mount");
  return host.toolbar;
}

export function selectCodexHarness(): void {
  host.codexAvailable = true;
  act(() => {
    toolbar()
      .getState()
      .setSelection({
        ...toolbar().getState().selection,
        harnessId: "codex",
        modelSlug: "gpt-6-astra",
        profileId: null,
      });
  });
}

export function payloadAt(root: unknown, path: readonly string[]): unknown {
  let current = root;
  for (const key of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current)
    ) {
      throw new Error(`epic.create payload is missing ${path.join(".")}`);
    }
    if (!Object.hasOwn(current, key)) {
      throw new Error(`epic.create payload is missing ${path.join(".")}`);
    }
    current = Object.getOwnPropertyDescriptor(current, key)?.value;
  }
  return current;
}

export function payloadProfileId(
  root: unknown,
  path: readonly string[],
): string | null {
  const value = payloadAt(root, path);
  if (value === null) return null;
  if (typeof value === "string") return value;
  throw new Error(`epic.create payload ${path.join(".")} is not a profile id`);
}

/**
 * How the composer gets its settings: none, its draft's shell, or its draft's
 * shell inside the draft surface the app wraps it in.
 */
type ComposerMount = "plain" | "focus-row" | "draft-shell" | "draft-surface";

function composerElement(
  draftId: string | null,
  mount: ComposerMount,
): ReactElement {
  switch (mount) {
    case "focus-row":
      return (
        <ComposerFocusLayoutContext value>
          {composerElement(draftId, "plain")}
        </ComposerFocusLayoutContext>
      );
    case "plain":
      return (
        <LandingComposer
          draftId={draftId}
          pendingCreateId="pending-draft"
          initialSettings={null}
          workspaceControls={() => null}
        />
      );
    case "draft-shell":
      return <ComposerWithDraftShell draftId={draftId} />;
    case "draft-surface":
      return (
        <DraftSurfaceProvider draftId={draftId}>
          <ComposerWithDraftShell draftId={draftId} />
        </DraftSurfaceProvider>
      );
  }
}

function renderComposer(
  draftId: string | null,
  companion: ReactNode | null,
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
  mount: ComposerMount,
): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
      mutations: { retry: false },
    },
  });
  host.composerQueryClient = queryClient;
  const ui: ReactElement = (
    <>
      {composerElement(draftId, mount)}
      {companion}
    </>
  );
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <HostRuntimeContext.Provider value={binding}>
          {children}
        </HostRuntimeContext.Provider>
      </QueryClientProvider>
    ),
  });
}

export function mountComposer(
  draftId: string | null,
  companion: ReactNode | null,
): RenderResult {
  return renderComposer(draftId, companion, null, "plain");
}

export function mountComposerInFocusRow(draftId: string): RenderResult {
  return renderComposer(draftId, null, null, "focus-row");
}

export function mountComposerWithHostBinding(
  draftId: string | null,
  companion: ReactNode | null,
  binding: HostRuntimeBinding<HostRpcRegistry>,
): RenderResult {
  return renderComposer(draftId, companion, binding, "plain");
}

export function mountComposerWithDraftShell(
  draftId: string,
  companion: ReactNode | null,
  binding: HostRuntimeBinding<HostRpcRegistry>,
): RenderResult {
  return renderComposer(draftId, companion, binding, "draft-shell");
}

export function mountComposerWithDraftSurface(
  draftId: string,
  companion: ReactNode | null,
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
): RenderResult {
  return renderComposer(draftId, companion, binding, "draft-surface");
}

export function typeComposerContent(): void {
  const installEditor = host.installEditor;
  const editContent = host.editContent;
  if (installEditor === null || editContent === null) {
    throw new Error("the composer did not mount");
  }
  act(() => {
    installEditor();
  });
  act(() => {
    editContent(TYPED, { from: 1, to: 1 });
  });
}

/** The person changes what the box holds to `content`, after it was typed. */
export function editComposerContent(content: JsonContent): void {
  const editContent = host.editContent;
  if (editContent === null) throw new Error("the composer did not mount");
  host.content = content;
  act(() => {
    editContent(content, { from: 1, to: 1 });
  });
}

/** The person types: the editor reports the document and that the edit is theirs. */
export function authorComposerContent(): void {
  typeComposerContent();
  const noteAuthoredEdit = host.noteAuthoredEdit;
  if (noteAuthoredEdit === null) throw new Error("the composer did not mount");
  act(() => {
    noteAuthoredEdit();
  });
}

export async function prepareComposerContent(): Promise<void> {
  typeComposerContent();
  // Waits for the condition, not for a time: a loaded machine takes longer
  // than the default second to enable Send.
  await waitFor(
    () => {
      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Submit landing",
      });
      expect(button.disabled).toBe(false);
    },
    { timeout: 15_000 },
  );
}

export async function clickComposerSend(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: "Submit landing" }));
}

export async function submitShownProfile(profileId: string): Promise<unknown> {
  const store = toolbar();
  const shown = Promise.withResolvers<void>();
  const stopShown = store.subscribe((state) => {
    if (state.selection.profileId === profileId) shown.resolve();
  });
  if (store.getState().selection.profileId === profileId) shown.resolve();
  try {
    await shown.promise;
  } finally {
    stopShown();
  }
  const answer = createEpic.getMockImplementation();
  if (answer === undefined) throw new Error("epic.create has no answer");
  const dispatched = Promise.withResolvers<void>();
  createEpic.mockImplementation((input) => {
    dispatched.resolve();
    return answer(input);
  });
  await prepareComposerContent();
  await clickComposerSend();
  await dispatched.promise;
  expect(createEpic).toHaveBeenCalledTimes(1);
  const request = createEpic.mock.calls[0]?.[0];
  if (request === undefined) throw new Error("epic.create was not called");
  return request;
}

export function recordedProfiles(epicId: string): {
  readonly globalProfileId: string | null;
  readonly epicProfileId: string | null;
} {
  const store = useComposerRunSettingsStore.getState();
  const globalLastRun = store.getGlobalRunSettings(HOST_ID);
  const epicLastRun = store.getEpicRunSettings(epicId, HOST_ID);
  if (globalLastRun === null || epicLastRun === null) {
    throw new Error("submit did not record last-run settings");
  }
  return {
    globalProfileId: globalLastRun.profileId,
    epicProfileId: epicLastRun.profileId,
  };
}

export function setupComposerHarness(): void {
  localStorage.clear();
  PLACEMENT_CLIENT.setUnavailable(false);
  useSelectionAuthorityStore.getState().reset();
  useSurfaceHostSelectionStore.setState({ selections: {} });
  host.hostlessSource = false;
  host.toolbar = null;
  host.editContent = null;
  host.content = null;
  host.installEditor = null;
  host.renderHeader = false;
  host.dictated.length = 0;
  host.noteAuthoredEdit = null;
  host.codexAvailable = false;
  host.providers = [signedOutClaude()];
  host.providerStatus = "success";
  host.providerFetching = false;
  host.providerStale = false;
  host.providerRevision += 1;
  host.binding = null;
  host.placementClient = null;
  host.composerQueryClient = null;
  host.originClient = null;
  host.environments = [];
  host.recordedHostRequests.length = 0;
  host.useRealSend = false;
  host.observeSubmit = null;
  host.sendDisabledHint = null;
  host.placementHostId = HOST_ID;
  host.placementFollowsEffective = false;
  host.composerHostId = null;
  host.poolControlsEnabled = false;
  host.poolUser = null;
  host.authUserRefetch.mockReset();
  host.authUserRefetch.mockResolvedValue({ data: null, isError: true });
  host.poolCatalogue = null;
  host.poolDirectoryEntry = null;
  host.poolDirectoryListeners.clear();
  host.poolCreateSandbox.mockReset();
  host.poolGetTeamEnvironment.mockReset();
  host.poolOpenTransport.mockReset();
  host.createDispatchHostIds = [];
  host.realBody = false;
  useDictationSession.setState({ open: false });
  releaseCreate = () => undefined;
  createEpic.mockReset();
  createEpic.mockImplementation(
    () =>
      new Promise<{ readonly refusal: { readonly message: string } }>(
        (resolve) => {
          releaseCreate = () => {
            resolve({ refusal: { message: "held" } });
          };
        },
      ),
  );
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  useComposerRunSettingsStore
    .getState()
    .setGlobalRunSettings(HOST_ID, EMPTY_TERMINAL, 1);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
    profile: {
      userId: "user-a",
      userName: "user-a",
      email: "user-a@example.com",
    },
  });
}

export function cleanupComposerHarness(): void {
  releaseCreate();
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  useSelectionAuthorityStore.getState().reset();
  useSurfaceHostSelectionStore.setState({ selections: {} });
}
