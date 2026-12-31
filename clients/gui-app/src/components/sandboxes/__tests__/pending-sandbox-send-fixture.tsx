import { useProvidersChangedHost } from "@/hooks/providers/use-providers-changed-host";
/**
 * A message sent to a staged sandbox waits in its task, behind the setup line,
 * until the agent the person asked for is ready on the sandbox.
 *
 * The driver, the strip, the stores and the staged run are the real ones. What
 * is faked is what lives outside the window: the control plane's create and
 * list, the account's host directory, and each host's `harnesses` and
 * `providers` answers, `epic.createChat` and the terminal create.
 */
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import {
  sandboxSettingsEvidence,
  sandboxSettingsFailed,
  sandboxSettingsReady,
} from "@traycer/protocol/host/sandbox-settings";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { installLegendListTestClock } from "@/components/chat/__tests__/legend-list-test-environment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  SandboxSetupBuildLogPage,
  SandboxSetupServerResult,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { PutFileBlobVariables } from "@/lib/composer/file-attachment-upload";
import type { ExternalToast } from "sonner";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { resetEpicTerminalDurableCreatesForTests } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { appLogger } from "@/lib/logger";
import { setSandboxDeliveryClockForTests } from "@/lib/sandboxes/sandbox-delivery-timing";
import type {
  GuiHarnessOption,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type {
  SandboxCreateRequest,
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type {
  SandboxCancelWakeFetchResult,
  SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  TaskEnvironmentAttachmentRequest,
  TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import type { TeamEnvironmentFetchResult } from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import type {
  CreateChatResponseV12,
  UpdateChatRunSettingsRequestV13,
  UpdateChatRunSettingsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  SandboxCreateFetchResult,
  SandboxFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  CreateChatMutationInput,
  PendingChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  SandboxBillingRuntime,
  type SandboxBillingEnvironmentAnswer,
} from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { environmentStatusResponseSchemaV11 } from "@traycer/protocol/host/environment-schemas";
import {
  nextListRead,
  observeHostRegistration,
  readHostRegistrationEpoch,
  recordSetupRead,
  useHostRegistrationEpoch,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  harnessRow,
  pendingSend,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

import type { StagedSandboxRunDeps } from "@/lib/sandboxes/staged-sandbox-run";

import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";

import { takeReturnedSandboxRestored } from "@/lib/sandboxes/returned-sandbox";
import type { UseNavigateResult } from "@tanstack/react-router";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { hostQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";

import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  composerSurfaceKey,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { browserTabId } from "@/lib/browser-tab-identity";
import { persistKey, STORE_KEYS } from "@/lib/persist";

import { recordMapStoragePrefix } from "@/lib/persist/keys";
import {
  PendingSandboxSendForChat,
  PendingSandboxSendStrip,
  PendingSandboxSendsDriver,
} from "../pending-sandbox-sends";

import type { SplitPaneComponentProps } from "@/components/epic-canvas/canvas/split-container";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";

import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

// The canvas's modules extend dnd-kit's sensors when they load, so the
// module keeps its real exports and only the hooks are replaced.
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  useDroppable: () => ({ setNodeRef: () => undefined }),
}));

vi.mock(
  "@/components/epic-canvas/snapshots/snapshot-loading-context-value",
  () => ({
    useSnapshotLoading: () => ({
      snapshotLoaded: true,
      snapshotFetchError: null,
    }),
    useSnapshotShown: () => true,
  }),
);

vi.mock("@/lib/commands/registry", () => ({ getOpenerItems: () => [] }));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => SANDBOX_HOST,
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

vi.mock(
  "@/components/command-palette/command-palette-context",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/command-palette/command-palette-context")
      >();
    return {
      ...actual,
      useCommandPaletteRouter: (): KeybindingRouter => ({
        getPathname: () => "/",
        navigateHome: () => undefined,
        navigateSettings: () => undefined,
        navigateToEpic: () => undefined,
        navigateToEpicTab: () => undefined,
        navigateToEpicList: () => undefined,
        navigateSettingsSection: () => undefined,
        navigateToTabIntent: () => undefined,
        goBack: () => undefined,
        goForward: () => undefined,
        isHistoryNavAvailable: () => false,
        canGoBack: () => false,
        canGoForward: () => false,
      }),
    };
  },
);

// Keep the canvas, opener, pending strip and send lifecycle real; stand in
// for the pane's heavyweight chat presentation at the canvas boundary.
vi.mock("@/components/epic-canvas/canvas/tab-group-view", () => ({
  TabGroupView: (
    props: SplitPaneComponentProps & { epicId: string; tabId: string },
  ) => {
    const tile = useEpicCanvasStore((state) =>
      props.pane.activeTabId === null
        ? null
        : state.canvasByTabId[props.tabId]?.tilesByInstanceId[
            props.pane.activeTabId
          ],
    );
    return tile === null || tile?.type === "blank" ? (
      <PaneOpener
        epicId={props.epicId}
        tabId={props.tabId}
        groupId={props.pane.id}
        active
      />
    ) : (
      <div data-testid="canvas-chat">{tile?.id}</div>
    );
  },
}));

const toastSpies = vi.hoisted(() => {
  const dismissalQueue = {
    deferred: false,
    callbacks: [] as Array<() => void>,
  };
  // Sonner invokes onDismiss for programmatic dismissal as well as user close.
  const activeReceiptToasts = new Map<
    string | number,
    {
      readonly content: ReactNode;
      readonly options: ExternalToast | undefined;
    }
  >();
  const dismissToast = (id: string | number | undefined): void => {
    if (id === undefined) return;
    const active = activeReceiptToasts.get(id);
    if (active === undefined) return;
    activeReceiptToasts.delete(id);
    const onDismiss = active.options?.onDismiss;
    if (onDismiss === undefined) return;
    const notifyDismiss = (): void => {
      Reflect.apply(onDismiss, undefined, []);
    };
    if (dismissalQueue.deferred) dismissalQueue.callbacks.push(notifyDismiss);
    else notifyDismiss();
  };
  return {
    activeReceiptToasts,
    dismissalQueue,
    show: vi.fn<
      (message: ReactNode, options: ExternalToast | undefined) => string
    >((content, options) => {
      const id = options?.id;
      if (typeof id === "string" && id.startsWith("sandbox-stopped:"))
        activeReceiptToasts.set(id, { content, options });
      return typeof id === "string" || typeof id === "number"
        ? String(id)
        : "sandbox-stopped-toast";
    }),
    dismiss: vi.fn<(id: string | number | undefined) => void>(dismissToast),
    dismissByUser: vi.fn<(id: string | number) => void>(dismissToast),
  };
});

// The existing chat's session, handed to the message dispatch driver: a real
// session store over a fake stream (message-session-harness.ts), or none.
const sessionBridge = vi.hoisted(
  (): { handle: ChatSessionStoreHandle | null; holds: number } => ({
    handle: null,
    holds: 0,
  }),
);

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const { useEffect } = await import("react");
  return {
    ...(await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >()),
    // `holds` counts who keeps the session open now.
    useChatSessionHandleForContainer: (
      _epicId: string,
      _chatId: string,
      _hostId: string,
      enabled: boolean,
    ) => {
      useEffect(() => {
        if (!enabled) return;
        sessionBridge.holds += 1;
        return () => {
          sessionBridge.holds -= 1;
        };
      }, [enabled]);
      return sessionBridge.handle;
    },
  };
});

// The unrecorded-prompt handoff, held open on request: the one place a Cancel
// of a message to an existing chat can stay "returning" long enough to read.
const handoffHold = vi.hoisted((): { held: Promise<void> | null } => ({
  held: null,
}));

vi.mock("@/lib/drafts/unrecorded-prompt-handoff", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/drafts/unrecorded-prompt-handoff")
    >();
  return {
    ...original,
    buildUnrecordedPromptHandoff: async (
      args: Parameters<typeof original.buildUnrecordedPromptHandoff>[0],
    ) => {
      if (handoffHold.held !== null) await handoffHold.held;
      return original.buildUnrecordedPromptHandoff(args);
    },
  };
});

vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  return {
    ...original,
    toast: Object.assign(toastSpies.show, original.toast, {
      dismiss: toastSpies.dismiss,
    }),
  };
});

export const SANDBOX_HOST = "sbx-host";

export const TASK_PIN_HOST = "task-pin-host";

const START_PAGE_PIN_HOST = "start-page-pin-host";

export const SANDBOX_ID = "sbx-1";
export const PERSONAL_ENVIRONMENT_ID = "env-personal";

export const LEGACY_V11_SETTINGS_INPUT = {
  principal: { kind: "personal" },
  reachability: "connected",
  bindingGeneration: 1,
  desiredRevision: 1,
  receivedRevision: 1,
  appliedRevision: 1,
  receiptAgeMs: 0,
  remoteAccess: "on",
  pendingUploads: [],
  setup: { stage: "done", state: "done" },
  items: [],
} as const;

export const READY_SETTINGS_STATUS = {
  ...LEGACY_V11_SETTINGS_INPUT,
  planes: { records: "moved", broker: "moved", room: "moved" },
} as const;

export const LEGACY_APPLIED_STATUS = environmentStatusResponseSchemaV11.parse(
  LEGACY_V11_SETTINGS_INPUT,
);

export const SEND_ID = "send-1";

export const SURFACE = pendingSendSurfaceKey(SEND_ID);

export const OCCUPIED_NEW_CHAT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "keep my other draft" }],
    },
  ],
};

export const NO_AGENT_SENTENCE = "Codex can't run on api-refactor.";

interface FakeClient {
  readonly hostId: string;
  readonly getRequestContextUserId: () => string | null;
  readonly requestWithOptions: (
    method: string,
    params: { readonly sha256: string },
  ) => Promise<{ readonly ok: true }>;
}

interface CreateChatCall {
  /** The host the client the create went out on addresses. */
  readonly clientHostId: string | null;
  readonly input: CreateChatMutationInput;
  /** Whether the create carried an issue guard for its frames. */
  readonly issueGuarded: boolean;
}

export interface HostAnswers {
  readonly harnesses: ReadonlyArray<GuiHarnessOption>;
  /** Omitted while `providers.list` is still unread on this host. */
  readonly providers?: ReadonlyArray<ProviderCliState>;
  readonly removedProfiles?: ReadonlyArray<{
    readonly providerId: string;
    readonly profileId: string;
    readonly aliases: readonly string[];
  }>;
}

const mocks = vi.hoisted(() => ({
  useRuntimeBinding: false,
  /** The hosts the task lists; none unless a case names a sandbox. */
  taskHosts: [] as TaskHostRow[],
  /** What each host's `harnesses` and `providers` queries answer. */
  hostAnswers: new Map<string, unknown>(),
  answerListeners: new Set<() => void>(),
  answerVersion: 0,
  /** When each host was last answered: its agents query's `dataUpdatedAt`. */
  answeredAt: new Map<string, number>(),
  /** The hosts whose agents read is out, each until `answerHost` answers it. */
  agentReadsOut: new Set<string>(),
  /** The hosts whose agents and providers queries rendered enabled, in order. */
  agentReads: [] as string[],
  privateList: vi.fn<(hostId: string, params: unknown) => Promise<unknown>>(),
  providerReads: [] as string[],
  setupAnswer: null as { sandboxes: SandboxSummary[] } | null,
  createChatCalls: [] as unknown[],
  createChatError: null as Error | null,
  createChatDeferred: null as Promise<CreateChatResponseV12> | null,
  /** Holds every pending-send create, then answers each with its own chat. */
  createChatGate: null as Promise<void> | null,
  beforeCreateIssue: null as (() => Promise<void>) | null,
  /** Simulates a `missing-attachment-bytes` re-upload window before redispatch. */
  createChatMissingAttachmentRetry: null as Promise<void> | null,
  createChatRefusal: null as CreateChatResponseV12["refusal"] | null,
  terminalPlaced: true,
  openTile:
    vi.fn<(intent: unknown, provenance: NestedFocusProvenance) => void>(),
  /** The control plane. */
  createSandbox:
    vi.fn<
      (request: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
    >(),
  stopSandbox: vi.fn<(verb: string) => void>(),
  /** Repairs started and not finished; calling one succeeds that repair. */
  repairFinishers: [] as Array<() => void>,
  retrySupported: true,
  legacySupported: false,
  legacyMutate: vi.fn(),
  readSettings:
    vi.fn<
      (
        hostId: string,
      ) => Promise<typeof LEGACY_APPLIED_STATUS | typeof READY_SETTINGS_STATUS>
    >(),
  stagedReceipt: undefined as typeof LEGACY_APPLIED_STATUS | undefined,
  settingsStatus: undefined as
    | typeof LEGACY_APPLIED_STATUS
    | typeof READY_SETTINGS_STATUS
    | {
        readonly principal: EnvironmentStatusResponseV11["principal"];
        readonly items: readonly {
          readonly kind: string;
          readonly status: string;
        }[];
      }
    | undefined,
  settingsReady: true,
  settingsUnsupported: false,
  /** Runs once after the next render that reads settings, before passive effects. */
  afterSettingsRender: null as (() => void) | null,
  /** The held answer of the next sandbox verb; `null` settles it at rest. */
  verbAnswer: null as Promise<SandboxVerbOutcome> | null,
  /** The verb mutation's reactive state, as `useMutation` reports it. */
  verbState: { isPending: false, error: null } as {
    isPending: boolean;
    error: Error | null;
  },
  listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
  getSandbox: vi.fn<(sandboxId: string) => Promise<SandboxFetchResult>>(),
  findById: vi.fn<(hostId: string) => HostDirectoryEntry | null>(),
  /** The account's host directory, as the host chips and "Use <host>" read it. */
  directoryRows: [] as HostDirectoryEntry[],
  /** The account's sandbox rows the ready line is read from. */
  sandboxes: [] as SandboxSummary[],
  /** Optional catalogue answer for a bound chat's resting-sandbox send. */
  sandboxCatalogue: null as SandboxCatalogue | null,
  authUser: null as AuthenticatedUser | null,
  /** When the list was last read (epoch ms); `0` is a read before any mount. */
  listReadAt: 0,
  /** When the answered list request was SENT; `null` is its arrival. */
  listReadSentAt: null as number | null,
  refetchSandboxes: vi.fn<() => Promise<undefined>>(),
  /** The sandbox wake the staged run asks for, by host. */
  wake: vi.fn<
    (
      hostId: string,
      gesture: SandboxVerbGesture,
    ) => Promise<SandboxWakeOutcome | null>
  >(),
  /** Route `startSandboxWake` to the real implementation, over `runSandboxVerb`. */
  realWake: false,
  /** What reached the control plane's lifecycle route, in order. */
  runSandboxVerb: vi.fn<StagedSandboxRunDeps["auth"]["runSandboxVerb"]>(() =>
    Promise.reject(new Error("Unexpected sandbox lifecycle request")),
  ),
  /** Whether this client may ask a lifecycle route to wait for capacity. */
  capacityWaitSupported: false,
  /** What reached the control plane's cancel-wake route, in order. */
  cancelSandboxWake: vi.fn<
    (
      sandboxId: string,
      operationId: string,
    ) => Promise<SandboxCancelWakeFetchResult>
  >(() => Promise.resolve({ kind: "ok" })),
  /** What reached the sandbox's client, in order: puts, then the create. */
  wire: [] as string[],
  filePuts: [] as Array<{
    hostId: string;
    request: PutFileBlobVariables["request"];
  }>,
  rejectFilePut: false,
  /** The files `drafts.findFiles` says the sandbox lacks. */
  lackedFiles: [] as string[],
  readSetupLog:
    vi.fn<
      (
        environmentId: string,
        buildId: string,
        before: string | null,
      ) => Promise<SandboxSetupServerResult<SandboxSetupBuildLogPage>>
    >(),
  /**
   * What `taskLookupHost` answers when a task is looked up (null: it cannot
   * tell); every other host has never held it.
   */
  taskLookup: "confirmed-absent" as "found" | "confirmed-absent" | null,
  taskLookupHost: "task-host",
  /** The hosts asked, in order. */
  taskLookups: [] as string[],
  /** What the task's own computer answers a team attachment's prepare step. */
  attachPrepare: () => Promise.resolve({ attached: true }),
  /** What the cloud answers a team attachment. */
  attachTask:
    vi.fn<
      (
        request: TaskEnvironmentAttachmentRequest,
      ) => Promise<TaskEnvironmentAttachmentResult>
    >(),
  /** Hosts whose client is not available here, as a host not dialled yet. */
  nullClientHosts: new Set<string>(),
  /** The account every host client's requests go out under; null: the signed-in one. */
  requestContextUserId: null as string | null,
  hostClient: null as {
    readonly getRequestContextUserId: () => string | null;
  } | null,
  /**
   * What the backend answers to the NEXT model read, per host. A query keeps
   * its first answer fixed (like the host catalog's, which never goes stale)
   * until its returned `refetch` is called.
   */
  modelsByHost: new Map<string, ReadonlyArray<{ readonly slug: string }>>(),
  /** Account-specific model catalogs for destinations with named profiles. */
  modelsByHostProfile: new Map<
    string,
    Map<string, ReadonlyArray<{ readonly slug: string }>>
  >(),
  /** Hosts whose model observer reports a failed refresh (cached data may remain). */
  modelReadErrorHosts: new Set<string>(),
  /** Per-account model reads that fail without affecting the host default. */
  modelReadErrorProfiles: new Map<string, Set<string>>(),
  /** The catalog each host's query holds: its last answer, kept until a refetch. */
  modelCache: new Map<
    string,
    {
      readonly data: ReadonlyArray<{ readonly slug: string }> | undefined;
      readonly isError: boolean;
    }
  >(),
  /** Hosts whose model query was refetched explicitly. */
  modelRefetches: [] as string[],
  /** Account identity used by each explicit model refetch. */
  modelRefetchRequests: [] as Array<{
    readonly hostId: string;
    readonly profileId: string | null;
  }>,
  /** Every readiness refetch of the harness catalog. */
  harnessRefetches: 0,
  /** Every model read made, with the activity it asked for. */
  modelReads: [] as Array<{
    readonly hostId: string | null;
    readonly profileId: string | null;
    readonly enabled: boolean;
    readonly subscribed: boolean;
  }>,
}));

function providersListData(answers: HostAnswers) {
  if (answers.providers === undefined) return undefined;
  if (answers.removedProfiles === undefined) {
    return { providers: answers.providers };
  }
  return {
    providers: answers.providers,
    removedProfiles: answers.removedProfiles,
  };
}

function answersFor(hostId: string): HostAnswers | undefined {
  const answers = mocks.hostAnswers.get(hostId);
  return isHostAnswers(answers) ? answers : undefined;
}

function isHostAnswers(value: unknown): value is HostAnswers {
  return typeof value === "object" && value !== null && "harnesses" in value;
}

function useAnswerVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      mocks.answerListeners.add(listener);
      return () => {
        mocks.answerListeners.delete(listener);
      };
    },
    () => mocks.answerVersion,
  );
}

const clients = vi.hoisted(
  () =>
    new Map<
      string,
      {
        readonly hostId: string;
        readonly getRequestContextUserId: () => string | null;
        readonly requestWithOptions: (
          method: string,
          params: { readonly sha256: string },
        ) => Promise<unknown>;
      }
    >(),
);

const refetchNothing = vi.hoisted(() => () => Promise.resolve(undefined));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostDirectoryEntryForHostId: () => null,
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null || mocks.nullClientHosts.has(hostId)) return null;
    const known = clients.get(hostId);
    if (known !== undefined) return known;
    const created = {
      hostId,
      getActiveHostId: () => hostId,
      request: (method: string, params: { readonly taskIds: string[] }) => {
        if (method === "epic.attachEnvironment") return mocks.attachPrepare();
        if (method !== "epic.getTaskContexts")
          return Promise.reject(new Error(`unexpected ${method}`));
        mocks.taskLookups.push(hostId);
        const status =
          hostId === mocks.taskLookupHost
            ? mocks.taskLookup
            : "confirmed-absent";
        if (status === null)
          return Promise.reject(new Error("the lookup could not tell"));
        return Promise.resolve({
          tasks: Object.fromEntries(
            params.taskIds.map((taskId) => [taskId, { status }]),
          ),
        });
      },
      getRequestContextUserId: () =>
        mocks.requestContextUserId ??
        useAuthStore.getState().contextMetadata?.userId ??
        null,
      requestWithOptions: (
        method: string,
        params:
          | { readonly sha256: string }
          | { readonly epicId: string | null }
          | PutFileBlobVariables["request"],
      ) => {
        if (method === "providers.list")
          return mocks.privateList(hostId, params);
        if (!("sha256" in params)) {
          mocks.wire.push(method);
          return Promise.resolve({ missing: mocks.lackedFiles, unread: [] });
        }
        mocks.wire.push(`${method}:${params.sha256}`);
        if (method === "drafts.readFile")
          return Promise.resolve({ ok: false, reason: "missing" } as const);
        if ("kind" in params) {
          mocks.filePuts.push({ hostId, request: params });
          if (mocks.rejectFilePut)
            return Promise.resolve({
              ok: false,
              reason: "digest-mismatch",
            } as const);
        }
        return Promise.resolve({ ok: true as const });
      },
    };
    clients.set(hostId, created);
    return created;
  },
}));

// Successful staged runs receive an applied settings receipt from the host.
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: (_binding: unknown, hostId: string) => ({
    request: () => mocks.readSettings(hostId),
  }),
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessCommandsQuery: () => ({ data: undefined }),
  useGuiHarnessesQueryForClient: (
    client: FakeClient | null,
    activity: { readonly enabled: boolean },
  ) => {
    useAnswerVersion();
    const answers =
      client === null || !activity.enabled
        ? undefined
        : answersFor(client.hostId);
    if (client !== null && activity.enabled)
      mocks.agentReads.push(client.hostId);
    return {
      data:
        answers === undefined ? undefined : { harnesses: answers.harnesses },
      dataUpdatedAt:
        client === null || answers === undefined
          ? 0
          : (mocks.answeredAt.get(client.hostId) ?? 0),
      isFetching:
        client !== null &&
        activity.enabled &&
        mocks.agentReadsOut.has(client.hostId),
      refetch: () => {
        mocks.harnessRefetches += 1;
        return Promise.resolve(undefined);
      },
    };
  },
  // A cold read answers only while it is enabled AND subscribed, as the
  // host query's own does: an unsubscribed observer never fetches.
  useGuiHarnessModelsQueryForClient: (
    client: FakeClient | null,
    _harnessId: string,
    _workingDirectory: string | null,
    activity: {
      readonly enabled: boolean;
      readonly subscribed: boolean;
      readonly profileId: string | null;
    },
  ) => {
    useAnswerVersion();
    const hostId = client === null ? null : client.hostId;
    const cacheKey =
      hostId === null || activity.profileId === null
        ? hostId
        : `${hostId}::${activity.profileId}`;
    mocks.modelReads.push({
      hostId,
      profileId: activity.profileId,
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    // The backend's answer now; a failed refresh keeps the previous data.
    const answer = (
      previous: ReadonlyArray<{ readonly slug: string }> | undefined,
    ) => {
      const accountModels =
        hostId === null || activity.profileId === null
          ? undefined
          : mocks.modelsByHostProfile.get(hostId)?.get(activity.profileId);
      const isError =
        hostId !== null &&
        (mocks.modelReadErrorHosts.has(hostId) ||
          (activity.profileId !== null &&
            (mocks.modelReadErrorProfiles
              .get(hostId)
              ?.has(activity.profileId) ??
              false)));
      let data: ReadonlyArray<{ readonly slug: string }> | undefined;
      if (hostId === null) {
        data = undefined;
      } else if (isError) {
        data = previous;
      } else {
        data = accountModels ?? mocks.modelsByHost.get(hostId) ?? previous;
      }
      return {
        data,
        isError,
      };
    };
    if (
      cacheKey !== null &&
      activity.enabled &&
      activity.subscribed &&
      !mocks.modelCache.has(cacheKey)
    )
      mocks.modelCache.set(cacheKey, answer(undefined));
    // An observer reads what the cache holds while it is subscribed, enabled or not.
    const held =
      cacheKey === null || !activity.subscribed
        ? undefined
        : mocks.modelCache.get(cacheKey);
    return {
      data: held?.data === undefined ? undefined : { models: held.data },
      isError: held?.isError ?? false,
      refetch: () => {
        if (hostId === null || cacheKey === null)
          return Promise.resolve({ data: undefined, isError: false });
        mocks.modelRefetches.push(hostId);
        mocks.modelRefetchRequests.push({
          hostId,
          profileId: activity.profileId,
        });
        mocks.modelCache.set(
          cacheKey,
          answer(mocks.modelCache.get(cacheKey)?.data),
        );
        // A query tells its observers when the read lands, never inside the
        // effect that asked for it.
        return Promise.resolve().then(() => {
          notifyAnswerListeners();
          const result = mocks.modelCache.get(cacheKey);
          return {
            data:
              result?.data === undefined ? undefined : { models: result.data },
            isError: result?.isError ?? false,
          };
        });
      },
    };
  },
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: (
    client: FakeClient | null,
    activity: { readonly enabled: boolean },
  ) => {
    // The ordinary full observer takes over the setup stream at handoff.
    useProvidersChangedHost(activity.enabled && client ? client.hostId : null);
    useAnswerVersion();
    const answers =
      client === null || !activity.enabled
        ? undefined
        : answersFor(client.hostId);
    if (client !== null && activity.enabled)
      mocks.providerReads.push(client.hostId);
    return {
      data: answers === undefined ? undefined : providersListData(answers),
      isError: false,
      refetch: refetchNothing,
    };
  },
}));

// Stable, as the real mutation's `mutateAsync` is: a new one each render would
// restart whoever settles a chat's settings through it.
const chatSettingsWrite = vi.hoisted(() => ({
  mutateAsync: vi.fn<
    (
      request: UpdateChatRunSettingsRequestV13,
    ) => Promise<UpdateChatRunSettingsResponse>
  >(() => Promise.resolve({ updated: true })),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicUpdateChatRunSettingsForClient: () => chatSettingsWrite,
  useEpicCreateChatForHostClient: (client: FakeClient | null) => ({
    mutateAsync: (input: CreateChatMutationInput) => {
      mocks.wire.push("epic.createChat");
      mocks.createChatCalls.push({
        clientHostId: client === null ? null : client.hostId,
        input,
        issueGuarded: false,
      });
      if (mocks.createChatError !== null) {
        return Promise.reject(mocks.createChatError);
      }
      if (mocks.createChatDeferred !== null) return mocks.createChatDeferred;
      return Promise.resolve({
        chatId: input.chatId,
        initialTurnStarted: true,
        ...(mocks.createChatRefusal === null
          ? {}
          : { refusal: mocks.createChatRefusal }),
      });
    },
  }),
  useEpicCreateChatForPendingSandbox: (
    client: FakeClient | null,
    _ownerUserId: string | null,
  ) => ({
    mutateAsync: ({
      request: input,
      issueCurrent,
    }: PendingChatMutationInput) => {
      const recordIssue = () => {
        if (issueCurrent?.(client as never) === false) {
          throw new HostRequestAbortedError({
            message: "This send is no longer current.",
            requestId: "client-cancelled",
            method: "epic.createChat",
            mayHaveDispatched: false,
          });
        }
        mocks.wire.push("epic.createChat");
        mocks.createChatCalls.push({
          clientHostId: client === null ? null : client.hostId,
          input,
          issueGuarded: issueCurrent !== null,
        });
      };
      if (mocks.beforeCreateIssue !== null)
        return mocks.beforeCreateIssue().then(() => {
          recordIssue();
          if (mocks.createChatError !== null) throw mocks.createChatError;
          return { chatId: input.chatId, initialTurnStarted: true };
        });
      mocks.wire.push("epic.createChat");
      mocks.createChatCalls.push({
        clientHostId: client === null ? null : client.hostId,
        input,
        issueGuarded: issueCurrent !== null,
      });
      if (mocks.createChatError !== null) {
        return Promise.reject(mocks.createChatError);
      }
      if (mocks.createChatDeferred !== null) return mocks.createChatDeferred;
      if (mocks.createChatMissingAttachmentRetry !== null) {
        const retryGate = mocks.createChatMissingAttachmentRetry;
        mocks.createChatMissingAttachmentRetry = null;
        return retryGate.then(() => {
          recordIssue();
          return {
            chatId: input.chatId,
            initialTurnStarted: true,
          };
        });
      }
      if (mocks.createChatGate !== null)
        return mocks.createChatGate.then(() => ({
          chatId: input.chatId,
          initialTurnStarted: true,
        }));
      return Promise.resolve({
        chatId: input.chatId,
        initialTurnStarted: true,
        ...(mocks.createChatRefusal === null
          ? {}
          : { refusal: mocks.createChatRefusal }),
      });
    },
  }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => vi.fn(),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: mocks.openTile,
    openTileReportingPlacement: (
      intent: unknown,
      provenance: NestedFocusProvenance,
    ) => {
      mocks.openTile(intent, provenance);
      return {
        target: null,
        placement: mocks.terminalPlaced
          ? { kind: "created", instanceId: SEND_ID }
          : { kind: "not-placed" },
      };
    },
  }),
}));

// The failed line's actions read it through their tab host's client: it
// records the host of each client it is handed.
export const environmentListAnswer = {
  role: null as "admin" | "editor" | "viewer" | null,
  loading: false,
  failed: false,
  personalEnvironmentId: null as string | null,
};
export const sandboxListState = {
  pending: false,
  failed: false,
  realRows: false,
};

vi.mock("@/lib/commands/actions/new-chat", () => ({
  openCreatedChatWhenProjectedWithNavigation: vi.fn(),
}));

// The control plane's sandbox session: it advances whenever the signed-in
// account changes, sign-out included, as `AuthService`'s does.
const sandboxSession = vi.hoisted(() => ({
  accountGeneration: 0,
  identityGeneration: 0,
  sessionFamily: "family-1",
  bearerListeners: new Set<(bearerChanged: boolean) => void>(),
  contextListeners: new Set<() => void>(),
}));

export function replaceSameUserSessionFamily(sessionFamily: string): void {
  sandboxSession.sessionFamily = sessionFamily;
  act(() => {
    for (const listener of sandboxSession.bearerListeners) listener(true);
  });
}

export function chosenSignInForTests(): ChosenSignIn {
  return hostBinding.auth.chosenSignIn();
}

// The control plane and the account's host directory.
// One binding for the whole run, as the app's is, so what is derived from it
// keeps its identity between renders.
const hostBinding = vi.hoisted(() => {
  const stagedAuth = {
    createSandbox: mocks.createSandbox,
    getSandboxCatalogue: () =>
      Promise.resolve({ kind: "ok", catalogue: { providers: [] } }),
    getAccountGeneration: () => sandboxSession.accountGeneration,
    getTeamEnvironment: () =>
      Promise.resolve<TeamEnvironmentFetchResult>({
        kind: "ok",
        environmentId: "env-acme",
      }),
    listSandboxes: mocks.listSandboxes,
    getSandbox: mocks.getSandbox,
    runSandboxVerb: mocks.runSandboxVerb,
  } satisfies StagedSandboxRunDeps["auth"];

  return {
    auth: {
      ...stagedAuth,
      chosenSignIn: (): ChosenSignIn => ({
        identityGeneration: sandboxSession.identityGeneration,
        accountGeneration: sandboxSession.accountGeneration,
        sessionFamily: sandboxSession.sessionFamily,
        userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      }),
      signInCurrent: (chosen: ChosenSignIn): boolean =>
        chosen.identityGeneration === sandboxSession.identityGeneration &&
        chosen.accountGeneration === sandboxSession.accountGeneration &&
        chosen.sessionFamily === sandboxSession.sessionFamily,
      getRequestContextProvider: () => ({
        current: () => null,
        onChange: (listener: () => void) => {
          sandboxSession.contextListeners.add(listener);
          return () => sandboxSession.contextListeners.delete(listener);
        },
        getCredentialGeneration: () => sandboxSession.identityGeneration,
        onBearerRotated: (listener: (bearerChanged: boolean) => void) => {
          sandboxSession.bearerListeners.add(listener);
          return () => sandboxSession.bearerListeners.delete(listener);
        },
        onSessionVerified: () => () => undefined,
      }),
      supportsCapacityWait: (): boolean => mocks.capacityWaitSupported,
      cancelSandboxWake: mocks.cancelSandboxWake,
      environmentCloud: () => ({ onOriginSignIn: () => true }),
      listEnvironments: () =>
        Promise.resolve({
          kind: "ok",
          list: {
            environments: [
              {
                ownerKind: "organization",
                ownerId: "team-9",
                environmentId: "env-team-9",
              },
            ],
          },
        }),
      attachTaskEnvironment: mocks.attachTask,
      readSandboxSetupBuildLog: mocks.readSetupLog,
    },
    directory: {
      snapshot: () => mocks.directoryRows,
      awaitsFirstListing: () => false,
      refresh: () => Promise.resolve(),
      refreshAfterJoinedMiss: () => undefined,
      findById: (hostId: string) => mocks.findById(hostId),
      getLocalHostId: () => null,
      getLocalEntry: () => null,
      onChange: () => ({ dispose: () => undefined }),
    },
    get hostClient() {
      return mocks.hostClient;
    },
  };
});

let sandboxSessionUserId: string | null =
  useAuthStore.getState().contextMetadata?.userId ?? null;
useAuthStore.subscribe((state) => {
  const userId = state.contextMetadata?.userId ?? null;
  if (userId === sandboxSessionUserId) return;
  sandboxSessionUserId = userId;
  sandboxSession.accountGeneration += 1;
  sandboxSession.identityGeneration += 1;
  sandboxSession.sessionFamily = `family-${sandboxSession.identityGeneration + 1}`;
  for (const listener of sandboxSession.contextListeners) listener();
});

// The hosts the "Use <host>" action names, as the host chips list them.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  let cached: {
    readonly from: readonly HostDirectoryEntry[];
    readonly options: HostOptions;
  } | null = null;
  return {
    useHostOptions: () => {
      if (cached?.from !== mocks.directoryRows)
        cached = {
          from: mocks.directoryRows,
          options: hostOptionsFixture({
            hosts: mocks.directoryRows.map((entry) =>
              hostScopeOptionFixture({
                hostId: entry.hostId,
                name: entry.label,
                isLocalMachine: false,
              }),
            ),
          }),
        };
      return cached.options;
    },
  };
});

const noAppWideHost = vi.hoisted(() => ({ getActiveHostId: () => null }));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () =>
      mocks.useRuntimeBinding ? actual.useHostClient() : noAppWideHost,
    useHostBinding: () =>
      mocks.useRuntimeBinding ? actual.useHostBinding() : hostBinding,
    // The failed line's real actions read the control plane through it.
    useAuthService: () =>
      mocks.useRuntimeBinding ? actual.useAuthService() : hostBinding.auth,
  };
});

vi.mock("@/hooks/host/use-addressable-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-addressable-host-id")
    >();
  return {
    ...actual,
    useAddressableHostId: () =>
      mocks.useRuntimeBinding ? actual.useAddressableHostId() : null,
  };
});

// The real TabHostProvider mounts a draft mirror that needs a live stream client.
// Only the mount is replaced: it records the host each mirror would bind.
const mirrorMountHosts = vi.hoisted(() => [] as string[]);

vi.mock("@/hooks/drafts/use-tab-draft-mirror", async () => {
  const { useEffect } = await import("react");
  const { useTabHostId } =
    await import("@/components/epic-canvas/hooks/use-tab-host-id");
  return {
    TabDraftMirrorMount: () => {
      const hostId = useTabHostId();
      useEffect(() => {
        mirrorMountHosts.push(hostId);
      }, [hostId]);
      return null;
    },
  };
});

vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () =>
    mocks.taskHosts.length === 0
      ? { kind: "none" }
      : { kind: "hosts", hosts: mocks.taskHosts },
}));

// A rested receipt reads its sandbox's state like the chat does; no host row is needed.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>();
  return {
    ...actual,
    // `realWake` runs the real wake, so what it sends is `runSandboxVerb`'s.
    startSandboxWake: (
      queryClient: Parameters<typeof actual.startSandboxWake>[0],
      binding: Parameters<typeof actual.startSandboxWake>[1],
      hostId: string,
      gesture: SandboxVerbGesture,
    ) =>
      mocks.realWake
        ? actual.startSandboxWake(queryClient, binding, hostId, gesture)
        : mocks.wake(hostId, gesture),
  };
});

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: mocks.authUser }),
}));

vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({ data: mocks.sandboxCatalogue }),
  }),
);

// The real list query backs the staged run's own reads; the hook the ready
// line reads is the account's rows.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  function useFixtureAnswer() {
    useAnswerVersion();
    return sandboxListState.pending || sandboxListState.failed
      ? undefined
      : (mocks.setupAnswer ?? { sandboxes: mocks.sandboxes });
  }
  return {
    ...actual,
    useSandboxList: (...args: Parameters<typeof actual.useSandboxList>) => {
      const answer = useFixtureAnswer();
      if (sandboxListState.realRows) return actual.useSandboxList(...args);
      return {
        data: answer,
        dataUpdatedAt: mocks.listReadAt,
        refetch: mocks.refetchSandboxes,
        isError: sandboxListState.failed,
      };
    },
    useSandboxRow: (...args: Parameters<typeof actual.useSandboxRow>) => {
      const answer = useFixtureAnswer();
      if (sandboxListState.realRows) return actual.useSandboxRow(...args);
      const [field, id] = args;
      return answer?.sandboxes.find((row) => row[field] === id);
    },
    useSandboxSingleRow: (
      ...args: Parameters<typeof actual.useSandboxSingleRow>
    ) => {
      const answer = useFixtureAnswer();
      if (sandboxListState.realRows) return actual.useSandboxSingleRow(...args);
      const [sandboxId] = args;
      return {
        data:
          answer === undefined
            ? undefined
            : {
                kind: "list" as const,
                row:
                  sandboxId === null
                    ? null
                    : (answer.sandboxes.find((row) => row.id === sandboxId) ??
                      null),
                sentAt: mocks.listReadSentAt ?? mocks.listReadAt,
                sequence: actual.sandboxListReadSequence(answer),
              },
        dataUpdatedAt: mocks.listReadAt,
        refetch: mocks.refetchSandboxes,
        isError: sandboxListState.failed,
      };
    },
    sandboxListReadSentAt: (
      ...args: Parameters<typeof actual.sandboxListReadSentAt>
    ) =>
      sandboxListState.realRows
        ? actual.sandboxListReadSentAt(...args)
        : (mocks.listReadSentAt ?? mocks.listReadAt),
  };
});

vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  // A verb as the real mutation reports it: the call is recorded, the result
  // is pending until it answers, and a failure stays readable as `error`.
  useSandboxVerb: () => {
    // A mutation hook must stay in its provider tree when its button moves into a toast.
    useQueryClient();
    useAnswerVersion();
    const run = (verb: string): Promise<SandboxVerbOutcome> => {
      mocks.stopSandbox(verb);
      mocks.verbState = { isPending: true, error: null };
      notifyAnswerListeners();
      const answer =
        mocks.verbAnswer !== null
          ? mocks.verbAnswer
          : Promise.resolve<SandboxVerbOutcome>({
              kind: "settled",
              state: "stopped",
            });
      return answer.then(
        (outcome) => {
          mocks.verbState = { isPending: false, error: null };
          notifyAnswerListeners();
          return outcome;
        },
        (error: Error) => {
          mocks.verbState = { isPending: false, error };
          notifyAnswerListeners();
          throw error;
        },
      );
    };
    return {
      mutateAsync: run,
      mutate: (verb: string) => {
        void run(verb).catch(() => undefined);
      },
      isPending: mocks.verbState.isPending,
      error: mocks.verbState.error,
    };
  },
}));

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
  useBillingUrlOf: () => () => "https://example.test/billing",
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

// The isolated fixtures read the host's settings as ready; a settings hold is
// exercised by its own test, not by every send.
vi.mock(
  "@/hooks/sandboxes/use-sandbox-settings-status",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-settings-status")
      >();
    const userIdFor = (row: SandboxSummary | null): string | null => {
      if (row === null || mocks.nullClientHosts.has(row.hostId)) return null;
      return (
        mocks.requestContextUserId ??
        useAuthStore.getState().contextMetadata?.userId ??
        null
      );
    };
    const readLiveHost = (
      hostId: string | null,
      registrationEpoch: number,
    ): {
      readonly liveHost: HostDirectoryEntry | null;
      readonly liveEpoch: number;
    } => {
      if (hostId === null) return { liveHost: null, liveEpoch: 0 };
      const beforeEpoch = readHostRegistrationEpoch(hostId);
      const liveHost = mocks.findById(hostId);
      if (beforeEpoch !== registrationEpoch && liveHost === null) {
        return { liveHost: null, liveEpoch: beforeEpoch };
      }
      return {
        liveHost,
        liveEpoch: observeHostRegistration(hostId, liveHost).epoch,
      };
    };
    const computeMockStatusNow = (
      hostId: string | null,
      renderedStamp: number | undefined,
      registrationEpoch: number,
    ): "ready" | "unready" | "pending" => {
      if (
        hostId !== null &&
        useSetupAfter.getState().get(hostId)?.stamp !== renderedStamp
      ) {
        return "pending";
      }
      if (
        readLiveHost(hostId, registrationEpoch).liveEpoch !== registrationEpoch
      ) {
        return "pending";
      }
      if (hostId === null) return "pending";
      if (mocks.settingsUnsupported) return "ready";
      if (mocks.settingsStatus === undefined) return "pending";
      return mocks.settingsReady &&
        sandboxSettingsReady(mocks.settingsStatus.items)
        ? "ready"
        : "unready";
    };
    const computeMockFailure = (row: SandboxSummary | null) => {
      const items = mocks.settingsStatus?.items ?? [];
      if (row?.guestConfigured !== false && !sandboxSettingsFailed(items)) {
        return null;
      }
      return sandboxSettingsEvidence(items, row?.guestConfigured ?? null);
    };
    return {
      ...actual,
      useSandboxSettingsStatus: (row: SandboxSummary | null) => {
        useLayoutEffect(() => {
          const run = mocks.afterSettingsRender;
          mocks.afterSettingsRender = null;
          run?.();
        });
        const hostId = row?.hostId ?? null;
        const renderHost = hostId === null ? null : mocks.findById(hostId);
        const registrationEpoch = useHostRegistrationEpoch(
          hostId,
          hostBinding.directory,
          renderHost,
        );
        const renderedStamp =
          hostId === null
            ? undefined
            : useSetupAfter.getState().get(hostId)?.stamp;
        const renderEpisode = actual.sandboxSettingsEpisode(
          row,
          renderHost,
          userIdFor(row),
          { stamp: renderedStamp, registrationEpoch },
        );
        const statusNow = () =>
          computeMockStatusNow(hostId, renderedStamp, registrationEpoch);
        const episodeNow = () => {
          if (hostId === null) return renderEpisode;
          const { liveHost, liveEpoch } = readLiveHost(
            hostId,
            registrationEpoch,
          );
          return actual.sandboxSettingsEpisode(row, liveHost, userIdFor(row), {
            stamp: useSetupAfter.getState().get(hostId)?.stamp,
            registrationEpoch: liveEpoch,
          });
        };
        const failure = computeMockFailure(row);
        return {
          // A failed item keeps the host's settings unready, as the real read does.
          ready:
            mocks.settingsUnsupported ||
            (mocks.settingsReady &&
              sandboxSettingsReady(mocks.settingsStatus?.items ?? [])),
          readyNow: () => statusNow() === "ready",
          statusNow,
          legacyReady: mocks.settingsUnsupported,
          data: mocks.settingsStatus,
          episode: renderEpisode,
          episodeNow,
          failure,
          // A replacement query does not erase the captured query's receipt.
          failureNow: () =>
            episodeNow() === renderEpisode ? computeMockFailure(row) : failure,
        };
      },
    };
  },
);

vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxSettingsOperation: () => null,
    useSandboxRetryApplyingSupported: () => mocks.retrySupported,
    useSandboxGuestSetupRepairSupported: () => mocks.legacySupported,
    useSandboxRepairGuestSetupOnHost: () => ({
      isPending: false,
      mutate: mocks.legacyMutate,
    }),
    // A repair stays out until the test finishes it, as a slow host would.
    useSandboxRepairGuestConfigurationOnHost: () => ({
      mutate: (
        _variables: Record<string, never>,
        options: {
          readonly onSuccess:
            | ((outcome: {
                readonly guestConfigured: boolean;
                readonly settingsApplied: boolean;
              }) => void)
            | undefined;
        },
      ) => {
        mocks.repairFinishers.push(() =>
          options.onSuccess?.({ guestConfigured: true, settingsApplied: true }),
        );
      },
    }),
  }),
);

// The new host answers with its default cwd as soon as it is named.
vi.mock(
  "@/components/epic-canvas/sidebar/use-folderless-terminal-target",
  () => ({
    useFolderlessTerminalTarget: (_epicId: string, hostId: string | null) =>
      hostId === null ? null : { hostId, cwd: "/home/sandbox" },
  }),
);

export const NEW_TARGET: Extract<StagedSandboxTarget, { kind: "new" }> = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "api-refactor",
  wakeString: null,
};

export const RESUME_TARGET: Extract<StagedSandboxTarget, { kind: "existing" }> =
  {
    kind: "existing",
    hostId: SANDBOX_HOST,
    sandboxId: SANDBOX_ID,
    name: "build-box",
    configuration: { kind: "personal" },
    verb: "resume",
  };

export const START_TARGET: Extract<StagedSandboxTarget, { kind: "existing" }> =
  {
    ...RESUME_TARGET,
    verb: "start",
  };

export const TEAM_TARGET: Extract<StagedSandboxTarget, { kind: "new" }> = {
  ...NEW_TARGET,
  configuration: { kind: "team", teamId: "team-9", teamName: "Acme" },
};

export function answerHost(hostId: string, answers: HostAnswers): void {
  mocks.hostAnswers.set(hostId, answers);
  mocks.answeredAt.set(hostId, Date.now());
  mocks.agentReadsOut.delete(hostId);
  notifyAnswerListeners();
}

export function answerSandboxRows(
  sandboxes: SandboxSummary[],
  readAt: number,
): void {
  mocks.sandboxes = sandboxes;
  mocks.listReadAt = readAt;
  // setupAnswer was already admitted by the actual list query.
  if (mocks.setupAnswer === null) recordSetupRead(sandboxes, nextListRead());
  notifyAnswerListeners();
}

export function notifyAnswerListeners(): void {
  mocks.answerVersion += 1;
  act(() => {
    for (const listener of mocks.answerListeners) listener();
  });
}

/** Codex's pack is preparing on the sandbox, Claude is ready beside it. */
export const CODEX_DOWNLOADING: HostAnswers = {
  harnesses: [
    harnessRow("codex", { available: false }),
    harnessRow("claude", { available: true }),
  ],
  providers: [
    providerRow("codex", { status: "downloading", percent: 40 }),
    providerRow("claude-code", { status: "installed" }),
  ],
};

export const CODEX_READY: HostAnswers = {
  harnesses: [
    harnessRow("codex", { available: true }),
    harnessRow("claude", { available: true }),
  ],
  providers: [
    providerRow("codex", { status: "installed" }),
    providerRow("claude-code", { status: "installed" }),
  ],
};

export const CODEX_UNAVAILABLE: HostAnswers = {
  harnesses: [
    harnessRow("codex", { available: false }),
    harnessRow("claude", { available: true }),
  ],
  providers: [providerRow("codex", null), providerRow("claude-code", null)],
};

export const CODEX_SETUP_FAILED: HostAnswers = {
  harnesses: [
    harnessRow("codex", { available: false }),
    harnessRow("claude", { available: true }),
  ],
  providers: [
    providerRow("codex", {
      status: "error",
      reason: "disk-full",
      message: "ENOSPC",
      retryAtMs: null,
    }),
    providerRow("claude-code", null),
  ],
};

export const CODEX_MISSING_FROM_HOST: HostAnswers = {
  harnesses: [harnessRow("claude", { available: true })],
  providers: [providerRow("claude-code", { status: "installed" })],
};

/** The woken sandbox's own Traycer Inference switch is off. */
export const TRAYCER_OFF: HostAnswers = {
  harnesses: [harnessRow("traycer", { enabled: false })],
  providers: [{ ...providerRow("traycer", null), enabled: false }],
};

interface SeedOptions {
  readonly send: Partial<PendingSandboxSend>;
  readonly target: StagedSandboxTarget;
  /** Where the create stands. */
  readonly phase: "creating" | "handoff";
  /** The sandbox the create made, once it has answered. */
  readonly created: boolean;
  /** Seconds from Send to now, for the ready line. */
  readonly elapsedSeconds: number;
}

/** The pane an in-pane New agent names for its tile. */
export const PANE = { kind: "tab", paneId: "pane-2", index: null } as const;

/** A fork asked of a staged sandbox, as the fork dialog hands it over. */
export const FORK_REQUEST = {
  kind: "fork" as const,
  parentId: null,
  title: "Sandbox fork",
  forkSource: {
    boundary: "assistantMessage" as const,
    sourceChatId: "source-chat",
    assistantMessageId: "assistant-message-1",
    interviewBlockId: null,
    carriedInterviews: "settled" as const,
    sourceOwnerUserId: null,
  },
  tabId: "tab-1",
};

/** The send each kind of request starts from. */
export const SEND_BY_KIND: Readonly<
  Record<"chat" | "fork" | "terminal", SeedOptions["send"]>
> = {
  chat: {},
  fork: { request: FORK_REQUEST },
  terminal: { request: { kind: "terminal" }, text: "" },
};

export const SEEDED: SeedOptions = {
  send: {},
  target: NEW_TARGET,
  phase: "handoff",
  created: true,
  elapsedSeconds: 24,
};

/** A message handed to its task, its create `phase` along. */
export function seed(options: SeedOptions): void {
  const sendId = options.send.id ?? SEND_ID;
  const surfaceKey = pendingSendSurfaceKey(sendId);
  usePendingSandboxSendStore
    .getState()
    .add(pendingSend({ ...options.send, id: sendId }));
  const store = useStagedSandboxStore.getState();
  store.stage(surfaceKey, options.target);
  store.begin(
    surfaceKey,
    false,
    Date.now() - options.elapsedSeconds * 1000,
    false,
  );
  store.report(surfaceKey, {
    ownerId: null,
    sendTaken: true,
    step: options.phase === "handoff" ? "delivering" : "booting",
    stepAt: Date.now(),
    ...(options.created
      ? { createdSandboxId: SANDBOX_ID, createdHostId: SANDBOX_HOST }
      : {}),
    ...(options.phase === "handoff" ? { phase: "handoff" as const } : {}),
  });
}

// The failed line's real actions build their mutations over the runner host.
export const RUNNER_HOST = createFakeRunnerHost({});

/**
 * Every `[sandbox-delivery]` line's fields, on a clock that moves at each read
 * and by as much as `spend` says.
 */
export function deliveryLines(): {
  readonly lines: () => unknown[];
  readonly spend: (ms: number) => void;
} {
  let now = 0;
  setSandboxDeliveryClockForTests(() => ++now);
  const info = vi.spyOn(appLogger, "info");
  onTestFinished(() => {
    setSandboxDeliveryClockForTests(null);
    info.mockRestore();
  });
  return {
    lines: () =>
      info.mock.calls
        .filter(([message]) => message === "[sandbox-delivery]")
        .map(([, fields]) => fields),
    spend: (ms) => {
      now += ms;
    },
  };
}

const deliveredLineSchema = z.strictObject({
  pendingId: z.string(),
  outcome: z.literal("delivered"),
  totalMs: z.number().nonnegative(),
  handoffMs: z.number().nonnegative(),
  settingsMs: z.number().nonnegative(),
  agentMs: z.number().nonnegative(),
  executableMs: z.number().nonnegative(),
  accountWaitStartMs: z.number().nonnegative().optional(),
  agentRelease: z.enum(["expiry", "account-positive", "executable", "other"]),
  hintAttempts: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  hint1Ms: z.number().nonnegative().optional(),
  hint2Ms: z.number().nonnegative().optional(),
  modelMs: z.number().nonnegative(),
  prepareMs: z.number().nonnegative(),
  contentMs: z.number().nonnegative(),
  claimedMs: z.number().nonnegative(),
  agentsMs: z.number().nonnegative(),
  providersMs: z.number().nonnegative(),
  listedMs: z.number().nonnegative(),
  listReadMs: z.number().nonnegative(),
  issueMs: z.number().nonnegative(),
  answerMs: z.number().nonnegative(),
  receiptMs: z.number().nonnegative(),
});

/**
 * Every step is there, in order from `prepare` on, and nothing else is: the
 * strict shape has no room for an account, a host or the message.
 */
export function expectDeliveredLine(fields: unknown, pendingId: string): void {
  const line = deliveredLineSchema.parse(fields);
  expect(line.pendingId).toBe(pendingId);
  expect(line.executableMs).toBeLessThanOrEqual(line.agentMs);
  if (line.hint2Ms !== undefined) {
    expect(line.hint1Ms).toBeLessThanOrEqual(line.hint2Ms);
    expect(line.hint2Ms).toBeLessThanOrEqual(line.agentMs);
  }
  const inOrder = [
    line.prepareMs,
    line.contentMs,
    line.claimedMs,
    line.listedMs,
    line.issueMs,
    line.answerMs,
    line.receiptMs,
    line.totalMs,
  ];
  expect(inOrder).toEqual([...inOrder].sort((a, b) => a - b));
}

export function mount() {
  return mountStripOn(
    new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    }),
  );
}

/**
 * `mount`, with the rows the setup line shows also in the signed-in account's
 * cached sandbox list, which is what a wait's Cancel checks its queue against.
 * Its strip can be taken out while the driver, the sign-in, the host binding
 * and the stores stay, as when the task's panel closes in a running app.
 */
export function mountDroppableStrip() {
  return mountDroppableStripWithClient(
    new QueryClient({
      // No observer holds the seeded list, which a zero gcTime would drop.
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    }),
  );
}

export function mountDroppableStripWithClient(client: QueryClient): {
  readonly client: QueryClient;
  readonly dropStrip: () => void;
} {
  client.setQueryData(
    sandboxQueryKeys.list(
      hostBinding.auth,
      useAuthStore.getState().contextMetadata?.userId ?? null,
    ),
    { sandboxes: mocks.sandboxes },
  );
  const view = render(stripTree(client, true));
  return { client, dropStrip: () => view.rerender(stripTree(client, false)) };
}

function stripTree(client: QueryClient, strip: boolean) {
  return (
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
        {strip ? (
          <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />
        ) : null}
      </QueryClientProvider>
    </RunnerHostContext.Provider>
  );
}

function mountStripOn(client: QueryClient) {
  return render(stripTree(client, true));
}

/** The app's driver alone: no task tab shows a strip. */
export function mountWithoutTask() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <PendingSandboxSendsDriver />
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
}

function billingEnvironmentAnswer(): SandboxBillingEnvironmentAnswer {
  if (environmentListAnswer.loading) return { kind: "loading" };
  if (environmentListAnswer.failed) return { kind: "failed" };
  if (environmentListAnswer.role === null) return { kind: "loading" };
  return { kind: "ready", role: environmentListAnswer.role };
}

function seedCachedPersonalEnvironment(client: QueryClient): void {
  const environmentId = environmentListAnswer.personalEnvironmentId;
  if (environmentId === null) return;
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  if (userId === null) throw new Error("The signed-in viewer id is missing");
  const response: EnvironmentListResponseV11 = {
    environments: [
      {
        environmentId,
        ownerKind: "user",
        ownerId: userId,
        roomId: `room-${environmentId}`,
        label: "Personal",
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 0,
        providerHandle: "personal",
      },
    ],
  };
  const key = hostQueryKeys.method<HostRpcRegistry, "environment.list">(
    SANDBOX_HOST,
    "environment.list",
    {},
  );
  client.setQueryData([...key, userId], response);
}

export function mountWithBillingRuntime() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  seedCachedPersonalEnvironment(client);
  mocks.useRuntimeBinding = true;
  return render(
    <SandboxBillingRuntime
      answer={billingEnvironmentAnswer()}
      environmentId="env-acme"
      hostId={SANDBOX_HOST}
      queryClient={client}
      onBinding={(binding) => {
        vi.spyOn(binding.auth, "getTeamEnvironment").mockImplementation(() =>
          hostBinding.auth.getTeamEnvironment(),
        );
      }}
      onEnvironmentListRead={null}
    >
      <PendingSandboxSendsDriver />
      <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />
    </SandboxBillingRuntime>,
  );
}

/** `mount`, inside a tile bound to another host than the strip's receipt. */
export function mountInTileBoundTo(tileHostId: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider client={client}>
        <TabHostContext.Provider value={tileHostId}>
          <PendingSandboxSendsDriver />
          <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />
        </TabHostContext.Provider>
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
}

export function mountInTileBoundToWithBillingRuntime(tileHostId: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  seedCachedPersonalEnvironment(client);
  mocks.useRuntimeBinding = true;
  return render(
    <SandboxBillingRuntime
      answer={billingEnvironmentAnswer()}
      environmentId="env-acme"
      hostId={SANDBOX_HOST}
      queryClient={client}
      onBinding={(binding) => {
        vi.spyOn(binding.auth, "getTeamEnvironment").mockImplementation(() => {
          return hostBinding.auth.getTeamEnvironment();
        });
      }}
      onEnvironmentListRead={null}
    >
      <TabHostContext.Provider value={tileHostId}>
        <PendingSandboxSendsDriver />
        <PendingSandboxSendStrip epicId="epic-1" tabId="tab-1" />
      </TabHostContext.Provider>
    </SandboxBillingRuntime>,
  );
}

/** The driver beside the setup line of the existing chat the message was sent in. */
export function mountInChat() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PendingSandboxSendsDriver />
      <PendingSandboxSendForChat
        epicId="epic-1"
        chatId="existing-chat"
        tabId="tab-1"
      />
    </QueryClientProvider>,
  );
}

export function mountInChatWithBillingRuntime(chatId: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  seedCachedPersonalEnvironment(client);
  mocks.useRuntimeBinding = true;
  return render(
    <SandboxBillingRuntime
      answer={billingEnvironmentAnswer()}
      environmentId="env-acme"
      hostId={SANDBOX_HOST}
      queryClient={client}
      onBinding={(binding) => {
        vi.spyOn(binding.auth, "getTeamEnvironment").mockImplementation(() =>
          hostBinding.auth.getTeamEnvironment(),
        );
      }}
      onEnvironmentListRead={null}
    >
      <PendingSandboxSendForChat
        epicId="epic-1"
        chatId={chatId}
        tabId="tab-1"
      />
    </SandboxBillingRuntime>,
  );
}

export async function waitForCreateChats(count: number): Promise<void> {
  await waitFor(() => {
    expect(createChatCalls()).toHaveLength(count);
  });
}

export function createChatCalls(): CreateChatCall[] {
  return mocks.createChatCalls.filter(isCreateChatCall);
}

/** Every composer surface's stage; a pending send's own stage is not one. */
export function composerStages(): Readonly<
  Record<string, StagedSandbox | undefined>
> {
  const pending = pendingSendSurfaceKey("");
  return Object.fromEntries(
    Object.entries(useStagedSandboxStore.getState().bySurface).filter(
      ([key]) => !key.startsWith(pending),
    ),
  );
}

/**
 * A give-back writes only the record on the draft that takes the message: no
 * composer surface is staged, and the task composer holds no restored mark
 * for it. The composer showing the draft stages it.
 */
export function expectOnlyTheRecordWritten(
  before: Readonly<Record<string, StagedSandbox | undefined>>,
): void {
  expect(composerStages()).toEqual(before);
  const records = [
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.returnedSandbox,
    ...useLandingDraftStore
      .getState()
      .drafts.map((draft) => draft.returnedSandbox),
  ];
  for (const record of records)
    if (record !== undefined && record !== null)
      expect(
        takeReturnedSandboxRestored(
          newConversationSurfaceKey("epic-1"),
          record,
        ),
      ).toBe(false);
}

function isCreateChatCall(value: unknown): value is CreateChatCall {
  return typeof value === "object" && value !== null && "input" in value;
}

function dialableHost(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: "api-refactor",
    kind: "remote",
    websocketUrl: "ws://sbx-host.test",
    version: null,
    transportDialability: "dialable",
  };
}

export function listAnswers(rows: SandboxSummary[]): SandboxListFetchResult {
  return { kind: "ok", response: { sandboxes: rows } };
}

/**
 * The list is read for real, each read stamped when it is sent and answered
 * `ms` later with the account's rows.
 */
export function readListAnsweringAfter(ms: number): void {
  sandboxListState.realRows = true;
  mocks.listSandboxes.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return listAnswers(mocks.sandboxes);
  });
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

export async function resolvePendingCreate(
  create: Deferred<CreateChatResponseV12>,
): Promise<void> {
  await act(async () => {
    create.resolve({
      chatId: createChatCalls()[0]?.input.chatId ?? "cleanup-chat",
    });
    await create.promise;
  });
}

/** A bound message also takes the composer lock after the fixture clears storage. */
export async function installLocksAndHydrateComposer(): Promise<() => void> {
  const locks = installFakeWebLocks();
  try {
    await useComposerDraftStore.persist.rehydrate();
    return locks.restore;
  } catch (error) {
    locks.restore();
    throw error;
  }
}

/**
 * Grants a real per-send exclusive reservation for withdrawal-specific cases.
 * Like the Web Locks API, the grant runs after the requesting call returns.
 */
export function installImmediateExclusiveLocks(): () => void {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        options: LockOptions | (() => void),
        callback: () => Promise<void>,
      ) =>
        Promise.resolve().then(
          typeof options === "function" ? options : callback,
        ),
    },
  });
  return () => {
    if (originalLocks === undefined) {
      Reflect.deleteProperty(navigator, "locks");
    } else {
      Object.defineProperty(navigator, "locks", originalLocks);
    }
  };
}

/**
 * A send whose sandbox ended is released, not left on its line: the stage is
 * gone, a chat's message waits in one closed Draft, a fork simply ends, and
 * nothing was sent, opened or navigated to.
 */
export function expectSendRecovered(kind: "chat" | "fork"): void {
  expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  expect(readStagedSandbox(SURFACE)).toBeNull();
  expect(createChatCalls()).toEqual([]);
  expect(mocks.createSandbox).not.toHaveBeenCalled();
  expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  expect(mocks.openTile).not.toHaveBeenCalled();
  const { drafts, activeDraftId } = useLandingDraftStore.getState();
  if (kind === "chat") {
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      closed: true,
    });
    expect(activeDraftId).toBeNull();
  } else {
    expect(drafts).toEqual([]);
  }
}

export function userSignedIn(): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
}

/**
 * Lets chains of async work settle. `waitFor` and `findBy*` advance this clock
 * synchronously and give promises only a few turns; `advanceTimersByTimeAsync`
 * yields to the event loop between timers.
 */
export async function settleAsyncWork(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
}

// Declared first, so it runs last: a run a case started is asleep on this clock
// between polls, and has to wake once to see its stage is gone, or it holds the
// shared surface against the next case.
afterEach(async () => {
  cleanup();
  if (!vi.isFakeTimers()) return;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_100);
  });
});

/** For a case that imports this fixture after the hooks ran: the host's settings read ready. */
/** A host whose settings read answers "unsupported": no receipt, the legacy readiness. */
export function answerSettingsUnsupported(): void {
  mocks.settingsStatus = undefined;
  mocks.settingsUnsupported = true;
}

export function answerReadySettings(): void {
  mocks.settingsStatus = READY_SETTINGS_STATUS;
  mocks.settingsReady = true;
}

beforeEach(() => {
  mocks.useRuntimeBinding = false;
  mocks.setupAnswer = null;
  // Every team has answered, so a row no team holds is the person's own; `null`
  // means the teams are unknown.
  mocks.authUser = createAuthenticatedUserFixture(undefined);
  sandboxListState.pending = false;
  sandboxListState.failed = false;
  sandboxListState.realRows = false;
  installLegendListTestClock();
  localStorage.clear();
  environmentListAnswer.role = null;
  environmentListAnswer.loading = false;
  environmentListAnswer.failed = false;
  environmentListAnswer.personalEnvironmentId = null;
  userSignedIn();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  mocks.hostAnswers.clear();
  mocks.createChatCalls.length = 0;
  chatSettingsWrite.mutateAsync.mockClear();
  mocks.lackedFiles = [];
  mocks.createChatError = null;
  mocks.createChatDeferred = null;
  mocks.createChatGate = null;
  mocks.beforeCreateIssue = null;
  mocks.createChatMissingAttachmentRetry = null;
  mocks.createChatRefusal = null;
  mocks.openTile.mockReset();
  mocks.terminalPlaced = true;
  mocks.createSandbox.mockReset();
  mocks.stopSandbox.mockReset();
  toastSpies.show.mockClear();
  toastSpies.dismiss.mockClear();
  toastSpies.dismissByUser.mockClear();
  toastSpies.activeReceiptToasts.clear();
  toastSpies.dismissalQueue.deferred = false;
  toastSpies.dismissalQueue.callbacks.length = 0;
  mocks.verbAnswer = null;
  mocks.repairFinishers.length = 0;
  mocks.retrySupported = true;
  mocks.legacySupported = false;
  mocks.legacyMutate.mockReset();
  mocks.settingsStatus = READY_SETTINGS_STATUS;
  mocks.settingsReady = true;
  mocks.settingsUnsupported = false;
  mocks.stagedReceipt = undefined;
  mocks.readSettings
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve(mocks.stagedReceipt ?? READY_SETTINGS_STATUS),
    );
  mocks.afterSettingsRender = null;
  useSetupAfter.setState(new Map(), true);
  mocks.verbState = { isPending: false, error: null };
  mocks.listSandboxes.mockReset();
  mocks.getSandbox.mockReset();
  mocks.getSandbox.mockResolvedValue({
    kind: "refused",
    status: 404,
    code: "sandbox_not_found",
    reason: null,
    shortfallMc: null,
    newRateMcPerHour: null,
    currentAwakeBurnMcPerHour: null,
    message: null,
  });
  mocks.findById.mockReset();
  // The task's new-agent composer and the Start Page each pin a host the
  // directory names, so "Use <host>" says whose chip the message goes back to.
  mocks.directoryRows = [
    { ...dialableHost(TASK_PIN_HOST), label: "Task host" },
    { ...dialableHost(START_PAGE_PIN_HOST), label: "Start host" },
  ];
  mocks.findById.mockImplementation((hostId) => dialableHost(hostId));
  // Every dispatch waits on an affirmative row read since mount: the default
  // is the staged sandbox, awake, read after any mount.
  mocks.sandboxes = [
    sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: SANDBOX_HOST,
      state: "awake",
      guestConfigured: true,
      phase: "ready",
      environmentId: PERSONAL_ENVIRONMENT_ID,
    }),
  ];
  recordSetupRead(mocks.sandboxes, nextListRead());
  mocks.sandboxCatalogue = null;
  mocks.listReadAt = Date.now() + 60_000;
  mocks.listReadSentAt = null;
  mocks.refetchSandboxes.mockReset();
  mocks.refetchSandboxes.mockResolvedValue(undefined);
  mocks.wire.length = 0;
  mocks.filePuts.length = 0;
  mocks.rejectFilePut = false;
  mocks.readSetupLog.mockReset();
  mocks.nullClientHosts.clear();
  mocks.taskLookup = "confirmed-absent";
  mocks.taskLookupHost = "task-host";
  mocks.taskLookups.length = 0;
  mocks.attachPrepare = () => Promise.resolve({ attached: true });
  mocks.attachTask.mockReset();
  mocks.attachTask.mockResolvedValue({ kind: "ok" });
  mocks.requestContextUserId = null;
  mocks.hostClient = null;
  mocks.modelsByHost.clear();
  mocks.modelsByHostProfile.clear();
  mocks.modelReadErrorHosts.clear();
  mocks.modelReadErrorProfiles.clear();
  mocks.modelReads.length = 0;
  mocks.modelCache.clear();
  mocks.modelRefetches.length = 0;
  mocks.modelRefetchRequests.length = 0;
  mocks.harnessRefetches = 0;
  mocks.answeredAt.clear();
  mocks.agentReadsOut.clear();
  mocks.agentReads.length = 0;
  mocks.privateList.mockReset();
  mocks.providerReads.length = 0;
  mocks.wake.mockReset();
  mocks.wake.mockResolvedValue({ kind: "awake" });
  mocks.realWake = false;
  mocks.capacityWaitSupported = false;
  mocks.cancelSandboxWake.mockReset();
  mocks.cancelSandboxWake.mockResolvedValue({ kind: "ok" });
  mocks.runSandboxVerb.mockReset();
  mocks.runSandboxVerb.mockImplementation(() =>
    Promise.reject(new Error("Unexpected sandbox lifecycle request")),
  );
  resetNegotiatedManifests();
  // The sandbox's host has a current, applied settings receipt.
  recordNegotiatedHostManifest(SANDBOX_HOST, {
    "epic.createChat": { major: 1, minor: 2 },
  });
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useStoppedSandboxSendReceiptStore.setState({ receipts: {}, strips: {} });
  useInitialChatHandoffStore.getState().resetForTests();
  useEpicCanvasStore.setState({ pendingChatTitles: {} });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useSurfaceHostSelectionStore.setState({
    selections: {
      [newBotSurfaceKey("epic-1")]: TASK_PIN_HOST,
      [composerSurfaceKey(browserTabId())]: START_PAGE_PIN_HOST,
    },
  });
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useComposerDraftStore.setState({ drafts: {} });
});

afterEach(() => {
  cleanup();
  resetEpicTerminalDurableCreatesForTests();
  useEpicCanvasStore.setState({
    pendingCreateTerminalIdentities: new Set<string>(),
  });
  mocks.useRuntimeBinding = false;
  mocks.hostClient = null;
  useAuthStore.getState().setSignedOut();
});

export const CREDITS_REFUSED: SandboxCreateFetchResult = {
  kind: "refused",
  status: 402,
  code: "insufficient_credit",
  reason: null,
  shortfallMc: 120,
  newRateMcPerHour: null,
  currentAwakeBurnMcPerHour: null,
  message: "refused",
};

/** Every key at any depth of a parsed JSON value. */
export function flattenKeys(value: unknown): Record<string, true> {
  const keys: Record<string, true> = {};
  const visit = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    for (const [key, child] of Object.entries(node)) {
      keys[key] = true;
      visit(child);
    }
  };
  visit(value);
  return keys;
}

/** The one send in its own persisted record. */
export function sendOf(json: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("unexpected persisted shape");
  }
  return Object.fromEntries(Object.entries(parsed));
}

function snapshotRecordMapStorage(
  name: string,
): ReadonlyArray<readonly [string, string]> {
  const prefix = recordMapStoragePrefix(name);
  const entries: Array<readonly [string, string]> = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === null || (key !== name && !key.startsWith(prefix))) continue;
    const value = localStorage.getItem(key);
    if (value !== null) entries.push([key, value]);
  }
  return entries;
}

function restoreRecordMapStorage(
  name: string,
  entries: ReadonlyArray<readonly [string, string]>,
): void {
  const prefix = recordMapStoragePrefix(name);
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key === name || (key !== null && key.startsWith(prefix)))
      keys.push(key);
  }
  for (const key of keys) localStorage.removeItem(key);
  for (const [key, value] of entries) localStorage.setItem(key, value);
}

/** A foreign window holds the send's lock: ours queues and its callback never runs. */
export function queueBehindForeignHolder(): () => void {
  const original = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        options: LockOptions,
        _callback: () => Promise<void>,
      ) =>
        new Promise<void>((_resolve, reject) => {
          options.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    },
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(navigator, "locks");
    } else {
      Object.defineProperty(navigator, "locks", original);
    }
  };
}

/** The Drafts actions navigate; where this window's route goes is not under test. */
export const navigateNowhere: UseNavigateResult<string> = () =>
  Promise.resolve();

/** Rehydrates the task's new-agent drafts the way a new window does. */
export async function reloadTaskDrafts(): Promise<void> {
  const key = persistKey(STORE_KEYS.newConversationDraft);
  await withAccountStorageLock(() => undefined);
  const saved = snapshotRecordMapStorage(key);
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  await withAccountStorageLock(() => undefined);
  restoreRecordMapStorage(key, saved);
  await useNewConversationModalStore.persist.rehydrate();
}

/** The task composer's Send: it hands its stage over, as the modal does. */
export function sendFromTaskComposer(surfaceKey: string): string {
  const sent: { id: string | null } = { id: null };
  act(() => {
    sent.id = handPendingSandboxSend({
      fromSurfaceKey: surfaceKey,
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
      content: MESSAGE_CONTENT,
      text: "fix the login bug",
      settings: PICKED_SETTINGS,
      epicConfirmed: true,
      now: Date.now(),
    });
  });
  if (sent.id === null) throw new Error("expected the Send to hand over");
  return sent.id;
}

/** Rehydrates the two pending-send stores the way a new window does. */
export async function reloadPendingSandboxStores(): Promise<void> {
  const staged = snapshotRecordMapStorage(
    persistKey(STORE_KEYS.stagedSandboxSend),
  );
  const sends = snapshotRecordMapStorage(
    persistKey(STORE_KEYS.pendingSandboxSend),
  );
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  restoreRecordMapStorage(persistKey(STORE_KEYS.stagedSandboxSend), staged);
  restoreRecordMapStorage(persistKey(STORE_KEYS.pendingSandboxSend), sends);
  await useStagedSandboxStore.persist.rehydrate();
  await usePendingSandboxSendStore.persist.rehydrate();
}

/** The task's real open-epic store, its snapshot loaded or not, holding `chatIds`. */
export function openTask(
  snapshotLoaded: boolean,
  chatIds: readonly string[],
): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().acquire("epic-1", () =>
    openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    }),
  );
  act(() => {
    handle.store.setState({
      snapshotLoaded,
      chats: {
        allIds: [...chatIds],
        byId: Object.fromEntries(
          chatIds.map((id) => [id, chatProjection(id, {})]),
        ),
      },
    });
  });
  return handle;
}

export {
  chatSettingsWrite,
  handoffHold,
  mirrorMountHosts,
  mocks,
  sessionBridge,
  toastSpies,
};
