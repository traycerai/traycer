/**
 * A send to a staged sandbox opens its task at once.
 *
 * `startTaskOnStagedSandbox` hands the message to the new task before it
 * navigates, opens the task's tab, and only then sends `epic.create` with no
 * chat in it: the first agent is created on the sandbox, once the agent the
 * person asked for is ready there. The action, the stores and the navigation
 * seam are the real ones; `epic.create` is the host's.
 */
import {
  setDefaultDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { handLandingSandboxSend } from "@/components/home/hooks/landing-sandbox-send-handoff";
import {
  type LandingStagedSandboxResult,
  useLandingComposerActions,
} from "@/components/home/hooks/use-landing-composer-actions";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { UseHostMutationOptions } from "@/hooks/host/use-host-query";
import { returnedSandboxMessageLine } from "@/lib/sandboxes/sandbox-strings";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
// Type-only, so it is erased before `vi.hoisted` runs and cannot re-enter the
// module this file mocks.
import type { ImageReclaimOutcome } from "@/lib/composer/landing-image-store";
import { useHostClient } from "@/lib/host";
import { HOST_OWNER_CHANGED_MESSAGE, pressedHost } from "@/lib/host/host-owner";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  createLandingAttachmentFixture,
  landingTeamEnvironment,
  type LandingAttachmentFixture,
} from "./landing-attachment-fixture";
import { wasEpicCreatedThisSession } from "@/lib/epics/session-created-epics";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerExtraImageRootSource,
  resetLandingImageBudgetReservationsForTesting,
} from "@/lib/composer/landing-image-budget";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { browserLandingDraftKey } from "@/stores/home/__tests__/browser-draft-storage.fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useRecordSandboxSetupTask } from "@/hooks/sandbox-setup/use-record-sandbox-setup-task";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { pendingSandboxSendChatId } from "@/lib/sandboxes/pending-sandbox-send";
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  QueryClient,
  QueryClientProvider,
  type UseMutationResult,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  clearOpeningSends,
  holdOpeningText,
  readOpeningSend,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { followOpeningSends } from "@/lib/sandboxes/opening-send-delivery";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { resetCloudDraftImageRecoveryForTests } from "@/lib/drafts/cloud-draft-image-recovery";

interface CapturedNavigation {
  readonly search?: (
    previous: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
}

const landingMocks = vi.hoisted(() => ({
  binding: {
    directory: {
      list: (): Promise<readonly []> => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      findById: () => ({
        hostId: "host-setup-origin",
        label: "Setup origin",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-test",
        transportDialability: "dialable",
      }),
    },
    auth: null as LandingAttachmentFixture["auth"] | null,
  },
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  recordMutations: [] as unknown[],
  navigate: vi.fn<(options: CapturedNavigation) => void>(),
  getActiveHostId: vi.fn<() => string | null>(() => "host-landing"),
  getRequestContextUserId: vi.fn<() => string | null>(() => "user-landing"),
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
  getActiveHost: vi.fn<() => HostDirectoryEntry | null>(() => ({
    hostId: "host-landing",
    label: "Local",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  })),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => landingMocks.navigate,
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => landingMocks.binding,
  useHostClient: () => ({
    request: landingMocks.request,
    requestWithSignalRequiringHostMethodVersion: (
      method: string,
      payload: unknown,
    ): Promise<unknown> => landingMocks.request(method, payload),
    requestWithOptions: (method: string, payload: unknown): Promise<unknown> =>
      landingMocks.request(method, payload),
    getActiveHostId: landingMocks.getActiveHostId,
    getActiveHost: landingMocks.getActiveHost,
    getRequestContextUserId: landingMocks.getRequestContextUserId,
  }),
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => null,
  activeHostIdOrNull: () => landingMocks.getActiveHostId(),
  useOptionalHostClient: () => ({}),
  getHostBindingSnapshot: () => ({
    hostClient: { getActiveHostId: landingMocks.getActiveHostId },
    directory: { getLocalHostId: landingMocks.getLocalHostId },
  }),
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        {
          environmentId: "environment-1",
          ownerKind: "user",
          ownerId: "user-landing",
          label: "Personal",
        },
      ],
    },
  }),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  buildDialableHostClient: () => ({}),
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostMutation: <
      Registry extends VersionedRpcRegistry,
      Method extends keyof Registry & string,
      TContext = unknown,
      TVariables = RequestOfMethod<Registry, Method>,
    >(
      args: UseHostMutationOptions<Registry, Method, TContext, TVariables>,
    ): UseMutationResult<
      ResponseOfMethod<Registry, Method>,
      HostRpcError,
      TVariables,
      TContext
    > => {
      const mutation = actual.useHostMutation<
        Registry,
        Method,
        TContext,
        TVariables
      >(args);
      if (args.method !== "sandboxSetup.recordTaskStarted") return mutation;
      return {
        ...mutation,
        mutate: (variables: TVariables) => {
          landingMocks.recordMutations.push(variables);
        },
      };
    },
  };
});

function useTestPlacementTarget(): LandingPlacementTarget {
  return {
    resolvedHostId: landingMocks.getActiveHostId(),
    client: useHostClient(),
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: false,
  };
}

/** The second argument the saved-in-Drafts toast passes `toast`. */
interface OpenDraftToastOptions {
  readonly action: { readonly label: string; readonly onClick: () => void };
}

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/host/host-owner-notice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/host-owner-notice")>()),
  tellHostOwnerChanged: () => void shown.lines.push(HOST_OWNER_CHANGED_MESSAGE),
}));

const { toastMessage } = vi.hoisted(() => ({
  toastMessage:
    vi.fn<
      (message: string, options: OpenDraftToastOptions | undefined) => void
    >(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(
    (message: string, options: OpenDraftToastOptions | undefined) => {
      toastMessage(message, options);
    },
    { error: vi.fn(), info: vi.fn() },
  ),
}));

const imageStoreMocks = vi.hoisted(() => ({
  sessionImageBytes: vi.fn<(hash: string) => Uint8Array | null>(() => null),
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(() =>
    Promise.resolve(undefined),
  ),
  imageHashKeys: vi.fn<() => Promise<string[]>>(() => Promise.resolve([])),
  sessionHashKeys: vi.fn<() => ReadonlySet<string>>(() => new Set<string>()),
  deleteImageBytesUnchecked: vi.fn<() => Promise<void>>(() =>
    Promise.resolve(),
  ),
  releaseSession: vi.fn(),
  ensureMeasuredImageSizes: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  landingImageSizesHydrated: vi.fn<() => boolean>(() => true),
  measuredLandingImageSize: vi.fn<(hash: string) => number | null>(() => null),
  hasLandingImageBytes: vi.fn<(hash: string) => boolean>(() => false),
  flushReclaimCustody: vi.fn<() => Promise<number>>(() => Promise.resolve(0)),
  reclaimImageBytes: vi.fn<
    (hash: string, isRooted: () => boolean) => Promise<ImageReclaimOutcome>
  >(() => Promise.resolve("absent")),
}));

vi.mock("@/lib/composer/landing-image-store", () => ({
  onLandingImagesDeleted: vi.fn(),
  sha256Hex: async (bytes: ImageBytes): Promise<string> => {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  },
  sessionImageBytes: imageStoreMocks.sessionImageBytes,
  getImageBytes: imageStoreMocks.getImageBytes,
  imageHashKeys: imageStoreMocks.imageHashKeys,
  sessionHashKeys: imageStoreMocks.sessionHashKeys,
  writeHeldHashKeys: (): string[] => [],
  deleteImageBytesUnchecked: imageStoreMocks.deleteImageBytesUnchecked,
  releaseSession: imageStoreMocks.releaseSession,
  ensureMeasuredImageSizes: imageStoreMocks.ensureMeasuredImageSizes,
  landingImageSizesHydrated: imageStoreMocks.landingImageSizesHydrated,
  measuredLandingImageSize: imageStoreMocks.measuredLandingImageSize,
  hasLandingImageBytes: imageStoreMocks.hasLandingImageBytes,
  flushReclaimCustody: imageStoreMocks.flushReclaimCustody,
  reclaimImageBytes: imageStoreMocks.reclaimImageBytes,
}));

const composerLiveImageRoots = new Set<string>();
registerExtraImageRootSource({ hashes: () => [...composerLiveImageRoots] });

const SUBMITTED_PROMPT = "Plan the host chat bootstrap";
const TEST_HOST_ID = "host-landing";
let attachmentFixture: LandingAttachmentFixture;

const ACME_OWNER = { teamId: "t1", slug: "acme" } as const;

const HOST_TOO_OLD = "This host can't create team tasks yet. Update the host.";

function hasEpicCreateRequest(): boolean {
  return landingMocks.request.mock.calls.some(
    (call) => call[0] === "epic.create",
  );
}

function epicCreatePayload(): unknown {
  return landingMocks.request.mock.calls.find(
    (call) => call[0] === "epic.create",
  )?.[1];
}

/** The payload's `chat` and `epic.id`, narrowed structurally. */
function chatFromCreatePayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return "absent";
  if (!("chat" in payload)) return "absent";
  return payload.chat;
}

function epicIdFromCreatePayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("epic" in payload)) return null;
  const epic = payload.epic;
  if (typeof epic !== "object" || epic === null || !("id" in epic)) return null;
  return typeof epic.id === "string" ? epic.id : null;
}

/** Lets every pending microtask and the next macrotask run. */
async function flushPending(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

/** The task id `epic.create` was sent with. */
function createdEpicId(): string {
  const id = epicIdFromCreatePayload(epicCreatePayload());
  if (id === null) throw new Error("epic.create was never sent");
  return id;
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

describe("useLandingComposerActions.startTaskOnStagedSandbox", () => {
  beforeEach(async () => {
    attachmentFixture = await createLandingAttachmentFixture({
      userId: "user-landing",
      token: "landing-token-a",
      hostId: TEST_HOST_ID,
      teamEnvironments: [landingTeamEnvironment("team-9")],
    });
    landingMocks.binding.auth = attachmentFixture.auth;
    usePendingSandboxSendStore.setState({ sends: {} });
    clearOpeningSends();
    useStagedSandboxStore.setState({ bySurface: {} });
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    window.localStorage.clear();
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
        [],
      );
    resetNegotiatedManifests();
    useStoppedSandboxSendReceiptStore.setState({ receipts: {}, strips: {} });
    landingMocks.request.mockReset();
    shown.lines.length = 0;
    landingMocks.recordMutations.length = 0;
    landingMocks.navigate.mockReset();
    landingMocks.getRequestContextUserId.mockReset();
    landingMocks.getRequestContextUserId.mockReturnValue("user-landing");
    landingMocks.request.mockResolvedValue({ roomInfo: null });
    landingMocks.getActiveHostId.mockReset();
    landingMocks.getActiveHostId.mockReturnValue(TEST_HOST_ID);
    landingMocks.getLocalHostId.mockReset();
    landingMocks.getLocalHostId.mockReturnValue("host-local-typing");
    landingMocks.getActiveHost.mockReset();
    landingMocks.getActiveHost.mockReturnValue({
      hostId: TEST_HOST_ID,
      label: "Local",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    });
    imageStoreMocks.sessionImageBytes.mockReset();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockReset();
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    resetDraftBlobTransportForTests();
    resetCloudDraftImageRecoveryForTests();
    resetLandingImageBudgetReservationsForTesting();
    composerLiveImageRoots.clear();
    useInitialChatHandoffStore.getState().resetForTests();
    useComposerRunSettingsStore.getState().resetForTests();
    useWorkspaceFoldersStore.setState({ byHost: {} });
    useWorktreeIntentStagingStore.getState().resetForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useTabsStore.setState({
      items: [],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
      stripOrder: [],
    });
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
    useSettingsStore.setState({
      defaultSelection: { harnessId: "codex", modelSlug: "", profileId: null },
      defaultPermission: "supervised",
      defaultReasoning: "high",
    });
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: TEST_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: [TEST_HOST_ID],
      pool: "disabled",
    });
  });

  afterEach(() => {
    setSystemTabModalApi(null);
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    cleanup();
    attachmentFixture.dispose();
    useAuthStore.getState().setSignedOut();
    resetNegotiatedManifests();
    resetHostDirectoryRows();
    resetCloudDraftImageRecoveryForTests();
    resetLandingImageBudgetReservationsForTesting();
    composerLiveImageRoots.clear();
    useInitialChatHandoffStore.getState().resetForTests();
    useHostLocalTasksStore.setState(
      useHostLocalTasksStore.getInitialState(),
      true,
    );
    useComposerRunSettingsStore.getState().resetForTests();
    useWorkspaceFoldersStore.setState({ byHost: {} });
    useWorktreeIntentStagingStore.getState().resetForTests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    useTabsStore.setState({
      items: [],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
      stripOrder: [],
    });
    useEpicCanvasStore.setState({
      tabsById: {},
      openTabOrder: [],
      activeTabId: null,
      mostRecentTabIdByEpicId: {},
    });
  });

  const SURFACE = "landing:window-test";

  const NEW_TARGET: StagedSandboxTarget = {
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
    name: "",
    wakeString: null,
  };

  const TEAM_TARGET: StagedSandboxTarget = {
    ...NEW_TARGET,
    configuration: { kind: "team", teamId: "team-9", teamName: "Acme" },
  };

  const RESUME_TARGET: StagedSandboxTarget = {
    kind: "existing",
    hostId: "host-sbx",
    sandboxId: "sbx-1",
    name: "build-box",
    configuration: { kind: "personal" },
    verb: "resume",
  };

  const START_TARGET: StagedSandboxTarget = {
    ...RESUME_TARGET,
    verb: "start",
  };

  function hand(epicId: string) {
    return handLandingSandboxSend({
      landingMode: "browser",
      desktopSource: null,
      refused: () => undefined,
      fromSurfaceKey: SURFACE,
      epicId,
      content: MESSAGE_CONTENT,
      text: SUBMITTED_PROMPT,
      settings: PICKED_SETTINGS,
      now: Date.now(),
    });
  }

  /** A reload: the composer's stage is gone with the window, drafts are read back. */
  async function reloadWindow(): Promise<void> {
    const saved = localStorage.getItem(browserLandingDraftKey());
    useStagedSandboxStore.getState().clear(SURFACE);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    if (saved !== null) localStorage.setItem(browserLandingDraftKey(), saved);
    await useLandingDraftStore.persist.rehydrate();
  }

  function onlyPendingSend() {
    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    return sends[0];
  }

  it.each([
    ["a new sandbox", NEW_TARGET],
    ["a suspended sandbox", RESUME_TARGET],
    ["a stopped sandbox", START_TARGET],
  ] as const)(
    "opens the task for %s at once: navigates and records the message before epic.create settles, and creates it with no chat",
    async (_label, target) => {
      useStagedSandboxStore.getState().stage(SURFACE, target);
      const created = deferred<unknown>();
      landingMocks.request.mockImplementation((method: string) =>
        method === "epic.create" ? created.promise : Promise.resolve({}),
      );
      const queryClient = newQueryClient();
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      let refusal: LandingStagedSandboxResult = {
        message: "unset",
      };
      act(() => {
        refusal = result.current.startTaskOnStagedSandbox({
          draftId: null,
          owner: null,
          text: SUBMITTED_PROMPT,
          hand,
        });
      });

      // The create has not answered: the task is open already.
      expect(refusal).toBeNull();
      expect(landingMocks.navigate).toHaveBeenCalled();
      await waitFor(() => {
        expect(hasEpicCreateRequest()).toBe(true);
      });
      const payload = epicCreatePayload();
      expect(chatFromCreatePayload(payload)).toBeNull();
      const send = onlyPendingSend();
      expect(epicIdFromCreatePayload(payload)).toBe(send.epicId);
      expect(send).toMatchObject({
        request: { kind: "chat", parentId: null, placement: null },
        text: SUBMITTED_PROMPT,
        settings: PICKED_SETTINGS,
      });
      // The stage went with the message, under the send's key, and the
      // composer's own holds nothing.
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(readStagedSandbox(pendingSendSurfaceKey(send.id))).toMatchObject({
        target,
      });
      // The task's create is still on its way: the sandbox is not started yet.
      expect(send.epicConfirmed).toBe(false);

      await act(async () => {
        created.resolve({ roomInfo: null });
        await created.promise;
      });
      await waitFor(() => {
        expect(
          usePendingSandboxSendStore.getState().sends[send.id]?.epicConfirmed,
        ).toBe(true);
      });
      queryClient.clear();
    },
  );

  /** The tab Send opened for the held send's task, with every tile its panes hold. */
  function taskCanvas(epicId: string) {
    const state = useEpicCanvasStore.getState();
    const tabId = Object.keys(state.tabsById).find(
      (id) => state.tabsById[id]?.epicId === epicId,
    );
    if (tabId === undefined) return null;
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) return null;
    return {
      panes: collectPanes(canvas.root),
      tiles: Object.values(canvas.tilesByInstanceId),
    };
  }

  /** Presses Send on the staged sandbox; `epic.create` waits for `created`. */
  async function sendWhileCreating() {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const created = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create" ? created.promise : Promise.resolve({}),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    return { created, queryClient };
  }

  it("fills the new task's tab with its first message's chat before its create answers", async () => {
    const { created, queryClient } = await sendWhileCreating();
    const send = onlyPendingSend();
    const chatId = pendingSandboxSendChatId(send.id);

    const canvas = taskCanvas(send.epicId);
    if (canvas === null) throw new Error("expected the task's tab to open");
    expect(canvas.tiles).toEqual([
      expect.objectContaining({
        type: "chat-opening",
        id: chatId,
        name: "New bot",
      }),
    ]);
    expect(canvas.panes.map(({ role }) => role)).toEqual(["bots"]);
    const [tile] = canvas.tiles;
    expect(canvas.panes.map(({ tabInstanceIds }) => tabInstanceIds)).toEqual([
      [tile?.instanceId],
    ]);
    expect(readOpeningSend(chatId)).toMatchObject({
      sendId: send.id,
      epicId: send.epicId,
      instanceId: tile?.instanceId,
      content: send.content,
    });
    created.resolve({ roomInfo: null });
    queryClient.clear();
  });

  it.each([
    [
      "its tabs are not hydrated yet and the activation waits",
      () => {
        __resetTabNavigationHydrationForTesting();
        return () => undefined;
      },
    ],
    [
      "the activation is refused",
      () => {
        const refused = vi
          .spyOn(tabCommandCoordinator, "activateTab")
          .mockReturnValue(null);
        return () => refused.mockRestore();
      },
    ],
  ] as const)(
    "records no chat and draws no tile where the task's tab does not open: %s",
    async (_label, prevent) => {
      const restore = prevent();
      try {
        const { created, queryClient } = await sendWhileCreating();
        const send = onlyPendingSend();

        expect(taskCanvas(send.epicId)).toBeNull();
        expect(useOpeningSendStore.getState().byChatId).toEqual({});
        expect(usePendingSandboxSendStore.getState().sends[send.id]).toBe(send);
        created.resolve({ roomInfo: null });
        queryClient.clear();
      } finally {
        restore();
      }
    },
  );

  it("takes the chat's tile and record away when the create is refused, and keeps text typed meanwhile below the message", async () => {
    const stopFollowing = followOpeningSends();
    try {
      const { created, queryClient } = await sendWhileCreating();
      const send = onlyPendingSend();
      const chatId = pendingSandboxSendChatId(send.id);
      const typed = composerDoc("and then the tests");
      holdOpeningText(chatId, typed);
      expect(taskCanvas(send.epicId)?.tiles).toHaveLength(1);

      await act(async () => {
        created.reject(new Error("epic.create failed"));
        await created.promise.catch(() => undefined);
      });
      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });

      await waitFor(() => {
        expect(readOpeningSend(chatId)).toBeNull();
      });
      expect(taskCanvas(send.epicId)?.tiles ?? []).toEqual([]);
      const drafts = useLandingDraftStore.getState().drafts;
      expect(drafts).toHaveLength(1);
      expect(drafts.at(0)?.content).toEqual({
        type: "doc",
        content: [...(MESSAGE_CONTENT.content ?? []), ...typed.content],
      });
      queryClient.clear();
    } finally {
      stopFollowing();
    }
  });

  it("follows the default changed after the staged sandbox send", async () => {
    setDefaultDetailedView(true);
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    setDefaultDetailedView(false);

    const chatId = pendingSandboxSendChatId(onlyPendingSend().id);
    expect(
      renderHook(() => useCourierDetailedView(chatId)).result.current,
    ).toBe(false);
    queryClient.clear();
  });

  it("invokes the origin callback with the exact task id only after its create succeeds", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const created = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create"
        ? created.promise
        : Promise.resolve({ roomInfo: null }),
    );
    const onCreated = vi.fn<(epicId: string) => void>();
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
        onCreated,
      });
    });
    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    const createdTaskId = epicIdFromCreatePayload(epicCreatePayload());
    if (createdTaskId === null)
      throw new Error("expected the accepted create to name its task");
    expect(onCreated).not.toHaveBeenCalled();

    await act(async () => {
      created.resolve({ roomInfo: null });
      await created.promise;
    });

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledTimes(1);
      expect(onCreated).toHaveBeenCalledWith(createdTaskId);
    });
    queryClient.clear();
  });

  it("records a restored setup draft's task after epic.create succeeds", async () => {
    const draftId = "restored-setup-draft";
    const setupOrigin = {
      hostId: "host-setup-origin",
      epicId: "origin-task",
      environmentId: "environment-1",
      repository: { owner: "acme", repo: "api" },
    } as const;
    const setupStage = { opened: NEW_TARGET, picked: null } as const;
    const installed = useLandingDraftStore.getState().installLandingDraft({
      id: draftId,
      content: MESSAGE_CONTENT,
      selection: null,
      lastTouchedAt: 1,
      settings: null,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: null,
      namedHostId: null,
      sandboxSetupOrigin: setupOrigin,
      sandboxSetupStage: setupStage,
      durability: "in-memory",
    });
    if (!installed) throw new Error("expected the setup draft to install");
    await reloadWindow();
    const restoredDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (restoredDraft === undefined)
      throw new Error("expected the setup draft to survive rehydration");
    expect(restoredDraft.id).toBe(draftId);
    expect(restoredDraft.sandboxSetupOrigin).toEqual(setupOrigin);
    expect(restoredDraft.sandboxSetupStage).toEqual(setupStage);

    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const staged = readStagedSandbox(SURFACE);
    if (staged === null)
      throw new Error("expected the restored draft to be staged");
    recordNegotiatedHostManifest("host-setup-origin", {
      "sandboxSetup.recordTaskStarted": { major: 1, minor: 0 },
    });
    const queryClient = newQueryClient();
    const { result: recordResult } = renderHook(
      () => useRecordSandboxSetupTask(draftId),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const onCreated = recordResult.current(staged);
    expect(onCreated).toBeTypeOf("function");
    if (onCreated === undefined)
      throw new Error("expected the restored offer to keep its task callback");
    const created = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create" ? created.promise : Promise.resolve({}),
    );
    const { result: actionResult } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void actionResult.current.startTaskOnStagedSandbox({
        draftId,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
        onCreated,
      });
    });

    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    const send = onlyPendingSend();
    expect(epicIdFromCreatePayload(epicCreatePayload())).toBe(send.epicId);
    await act(async () => {
      created.resolve({ roomInfo: null });
      await created.promise;
    });
    await waitFor(() => {
      expect(
        usePendingSandboxSendStore.getState().sends[send.id]?.epicConfirmed,
      ).toBe(true);
    });
    await waitFor(() => expect(landingMocks.recordMutations).toHaveLength(1));
    expect(landingMocks.recordMutations[0]).toMatchObject({
      request: {
        epicId: "origin-task",
        repository: { owner: "acme", repo: "api" },
        setupEpicId: send.epicId,
      },
    });
    queryClient.clear();
  });

  it.each([
    { owner: "another", team: { id: "team-1", name: "Team" }, creates: 0 },
    { owner: "the same", team: null, creates: 1 },
  ])(
    "sends the message's text only to the owner it was pressed for ($owner owner)",
    async ({ team, creates }) => {
      installHostDirectoryRows([sandboxHostEntry(TEST_HOST_ID, null)]);
      const pressed = pressedHost(TEST_HOST_ID);
      useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
      const queryClient = newQueryClient();
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      installHostDirectoryRows([sandboxHostEntry(TEST_HOST_ID, team)]);
      act(() => {
        void result.current.startTaskOnStagedSandbox({
          draftId: null,
          owner: null,
          pressedHost: () => pressed,
          text: SUBMITTED_PROMPT,
          hand,
        });
      });

      if (creates === 0) {
        await waitFor(() =>
          expect(usePendingSandboxSendStore.getState().sends).toEqual({}),
        );
        expect(useLandingDraftStore.getState().drafts).toMatchObject([
          { content: MESSAGE_CONTENT },
        ]);
        expect(shown.lines).toEqual([HOST_OWNER_CHANGED_MESSAGE]);
      } else {
        await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
        expect(shown.lines).toEqual([]);
      }
      expect(hasEpicCreateRequest()).toBe(creates === 1);
      queryClient.clear();
    },
  );

  it("says nothing of a new owner when the message did not go back to a draft", async () => {
    installHostDirectoryRows([sandboxHostEntry(TEST_HOST_ID, null)]);
    const pressed = pressedHost(TEST_HOST_ID);
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    installHostDirectoryRows([
      sandboxHostEntry(TEST_HOST_ID, { id: "team-1", name: "Team" }),
    ]);
    const giveBack = vi.fn(() => null);
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        pressedHost: () => pressed,
        text: SUBMITTED_PROMPT,
        hand: (epicId) => {
          const handed = hand(epicId);
          return handed === null ? null : { ...handed, giveBack };
        },
      });
    });

    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => state.status),
      ).toEqual(["error"]),
    );
    await waitFor(() => expect(giveBack).toHaveBeenCalledTimes(1));
    expect(hasEpicCreateRequest()).toBe(false);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(shown.lines).toEqual([]);
    queryClient.clear();
  });

  it("creates a team sandbox's task under its team, and lists it there from the create", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useStagedSandboxStore.getState().stage(SURFACE, TEAM_TARGET);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: { teamId: "team-9", slug: "nine" },
        text: SUBMITTED_PROMPT,
        hand,
      });
    });

    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    expect(epicCreatePayload()).toMatchObject({
      owner: { kind: "team", teamId: "team-9" },
    });
    const epicId = createdEpicId();
    await waitFor(() => {
      expect(
        useHostLocalTasksStore.getState().syncingTasks.get(epicId)?.teamId,
      ).toBe("team-9");
    });
    queryClient.clear();
  });

  it.each([
    ["a new sandbox", TEAM_TARGET],
    [
      "a resting sandbox",
      { ...RESUME_TARGET, configuration: TEAM_TARGET.configuration },
    ],
  ] as const)(
    "keeps %s and the Traycer pick after a refused create, so the second Send stays on the sandbox",
    async (_label, target) => {
      useStagedSandboxStore.getState().stage(SURFACE, target);
      landingMocks.request.mockImplementation((method: string) => {
        if (method === "epic.create") {
          return Promise.reject(new Error("epic.create failed"));
        }
        return Promise.resolve({ roomInfo: null });
      });
      const queryClient = newQueryClient();
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        void result.current.startTaskOnStagedSandbox({
          draftId: null,
          owner: null,
          text: SUBMITTED_PROMPT,
          hand,
        });
      });

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      const firstEpicId = createdEpicId();
      await waitFor(() => {
        expect(wasEpicCreatedThisSession(firstEpicId)).toBe(false);
      });
      // The give-back records the sandbox on the draft and stages nothing.
      expect(readStagedSandbox(SURFACE)).toBeNull();
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        closed: false,
        returnedSandbox: { target },
      });
      const returnedDraft = useLandingDraftStore.getState().drafts[0];
      const requestId = returnedDraft.returnedSandbox?.clientRequestId ?? null;
      // The composer showing the draft stages it.
      const shown = renderHook(() =>
        useLandingReturnedSandbox(SURFACE, returnedDraft.id, true),
      );
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        target,
        phase: "staged",
        sendTaken: false,
        clientRequestId: requestId,
      });
      shown.unmount();
      // A reload before the second Send: the draft puts its sandbox back on
      // the composer, create key and all.
      await reloadWindow();
      expect(readStagedSandbox(SURFACE)).toBeNull();
      renderHook(() =>
        useLandingReturnedSandbox(SURFACE, returnedDraft.id, true),
      );
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        target,
        phase: "staged",
        clientRequestId: requestId,
      });
      expect(landingMocks.request.mock.calls.map(([method]) => method)).toEqual(
        ["epic.create"],
      );
      landingMocks.request.mockResolvedValue({ roomInfo: null });
      act(() => {
        void result.current.startTaskOnStagedSandbox({
          draftId: returnedDraft.id,
          owner: null,
          text: SUBMITTED_PROMPT,
          hand: (epicId) =>
            handLandingSandboxSend({
              landingMode: "browser",
              desktopSource: null,
              refused: () => undefined,
              fromSurfaceKey: SURFACE,
              epicId,
              content: returnedDraft.content,
              text: SUBMITTED_PROMPT,
              settings: returnedDraft.settings ?? PICKED_SETTINGS,
              now: Date.now(),
            }),
        });
      });
      await waitFor(() => expect(onlyPendingSend().epicConfirmed).toBe(true));
      const secondSend = onlyPendingSend();
      expect(secondSend.settings).toEqual(PICKED_SETTINGS);
      expect(
        readStagedSandbox(pendingSendSurfaceKey(secondSend.id)),
      ).toMatchObject({
        target,
        // A new sandbox's create is named again; a resting one only wakes.
        ...(requestId === null ? {} : { clientRequestId: requestId }),
      });
      const creates = landingMocks.request.mock.calls.filter(
        ([method]) => method === "epic.create",
      );
      expect(creates).toHaveLength(2);
      expect(
        new Set(creates.map(([, payload]) => epicIdFromCreatePayload(payload)))
          .size,
      ).toBe(2);
      for (const [, payload] of creates)
        expect(chatFromCreatePayload(payload)).toBeNull();
      queryClient.clear();
    },
  );

  it("takes a given-back sandbox off the composer when another draft is shown, and back on with its key", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, TEAM_TARGET);
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create"
        ? Promise.reject(new Error("epic.create failed"))
        : Promise.resolve({ roomInfo: null }),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    const returnedDraft = useLandingDraftStore.getState().drafts[0];
    const requestId = returnedDraft.returnedSandbox?.clientRequestId ?? null;
    if (requestId === null)
      throw new Error("expected the create's key on the returned draft");
    useLandingDraftStore.getState().installLandingDraft({
      id: "draft-other",
      content: MESSAGE_CONTENT,
      selection: null,
      lastTouchedAt: Date.now(),
      settings: PICKED_SETTINGS,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
    const composer = renderHook<void, { readonly draftId: string }>(
      (props) => useLandingReturnedSandbox(SURFACE, props.draftId, true),
      { initialProps: { draftId: returnedDraft.id } },
    );

    composer.rerender({ draftId: "draft-other" });
    expect(readStagedSandbox(SURFACE)).toBeNull();

    composer.rerender({ draftId: returnedDraft.id });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      target: TEAM_TARGET,
      phase: "staged",
      clientRequestId: requestId,
    });
    queryClient.clear();
  });

  it("gives a sandbox the send created back as that sandbox, staged fresh when its draft is shown", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, TEAM_TARGET);
    const create = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create"
        ? create.promise
        : Promise.resolve({ roomInfo: null }),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    const pending = pendingSendSurfaceKey(onlyPendingSend().id);
    const requestId = readStagedSandbox(pending)?.clientRequestId;
    // The send got somewhere before its task was refused.
    act(() => {
      useStagedSandboxStore.getState().report(pending, {
        startedAt: Date.now() - 30_000,
        step: "booting",
        stepAt: Date.now(),
        createdSandboxId: "sbx-9",
        createdHostId: "sbx-9-host",
        failure: { kind: "timed-out", step: "booting" },
      });
    });

    await act(async () => {
      create.reject(new Error("epic.create failed"));
      await create.promise.catch(() => undefined);
    });

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    // The sandbox exists now: the draft records it, to wake, with no create
    // key. The give-back stages nothing.
    expect(requestId).not.toBeNull();
    expect(readStagedSandbox(SURFACE)).toBeNull();
    const returnedDraft = useLandingDraftStore.getState().drafts[0];
    const created = {
      kind: "existing",
      hostId: "sbx-9-host",
      sandboxId: "sbx-9",
      name: TEAM_TARGET.name,
      configuration: TEAM_TARGET.configuration,
      verb: "resume",
    };
    expect(returnedDraft.returnedSandbox).toMatchObject({
      target: created,
      clientRequestId: null,
    });
    // Shown, a fresh stage on it: nothing of the send's progress, failure or
    // timing carries over.
    renderHook(() =>
      useLandingReturnedSandbox(SURFACE, returnedDraft.id, true),
    );
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      target: created,
      phase: "staged",
      clientRequestId: null,
      sendTaken: false,
      startedAt: null,
      stepAt: null,
      createdSandboxId: null,
      createdHostId: null,
      failure: null,
    });
    queryClient.clear();
  });

  it("gives nothing back, and keeps the pending send, when the create fails after the account changed", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const create = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create" ? create.promise : Promise.resolve({}),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    const send = onlyPendingSend();

    await switchToOtherLandingAccount();
    await act(async () => {
      create.reject(new Error("epic.create failed"));
      await create.promise.catch(() => undefined);
    });
    await waitFor(() => expect(result.current.isPending).toBe(false));

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(usePendingSandboxSendStore.getState().sends[send.id]).toMatchObject({
      epicConfirmed: false,
    });
    expect(readStagedSandbox(pendingSendSurfaceKey(send.id))).toMatchObject({
      target: NEW_TARGET,
    });
    queryClient.clear();
  });

  it.each([
    [
      "refuses the task",
      () =>
        Promise.resolve({
          roomInfo: null,
          refusal: {
            kind: "local-store-unavailable",
            message: "Traycer can't open this device's local store.",
            remedy: "Quit the other Traycer on this machine, then rebind.",
          },
        }),
    ],
    [
      "fails the task's create",
      () => Promise.reject(new Error("epic.create failed")),
    ],
  ] as const)(
    "gives the whole message back to an opened start-task draft when the host %s",
    async (_label, answer) => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
      landingMocks.request.mockImplementation((method: string) =>
        method === "epic.create" ? answer() : Promise.resolve({}),
      );
      const queryClient = newQueryClient();
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );

      act(() => {
        void result.current.startTaskOnStagedSandbox({
          draftId: null,
          owner: null,
          text: SUBMITTED_PROMPT,
          hand,
        });
      });

      await waitFor(() => {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      });
      // The send held the message's only copy: it is a draft again, with the
      // agent and model it was sent with and its sandbox, and the window goes
      // to that draft. The composer stages the sandbox when it shows it.
      expect(readStagedSandbox(SURFACE)).toBeNull();
      const drafts = useLandingDraftStore.getState().drafts;
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toMatchObject({
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        closed: false,
        returnedSandbox: { target: NEW_TARGET },
      });
      renderHook(() => useLandingReturnedSandbox(SURFACE, drafts[0].id, true));
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        target: NEW_TARGET,
        phase: "staged",
        sendTaken: false,
      });
      expect(landingMocks.navigate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: "/draft/$draftId",
          params: { draftId: drafts[0].id },
        }),
      );
      queryClient.clear();
    },
  );

  it("saves the message in Drafts with its sandbox when the task is refused after the source picked another", async () => {
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const create = deferred<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create" ? create.promise : Promise.resolve({}),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    act(() => {
      void result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });
    await waitFor(() =>
      expect(
        landingMocks.request.mock.calls.some(
          ([method]) => method === "epic.create",
        ),
      ).toBe(true),
    );
    const requestId = readStagedSandbox(
      pendingSendSurfaceKey(onlyPendingSend().id),
    )?.clientRequestId;
    // The person is already composing the next message, on another sandbox.
    useStagedSandboxStore.getState().stage(SURFACE, RESUME_TARGET);
    const newerStage = readStagedSandbox(SURFACE);
    const navigationsBefore = landingMocks.navigate.mock.calls.length;

    await act(async () => {
      create.resolve({
        roomInfo: null,
        refusal: {
          kind: "local-store-unavailable",
          message: "Traycer can't open this device's local store.",
          remedy: "Quit the other Traycer on this machine, then rebind.",
        },
      });
      await create.promise;
    });

    await waitFor(() => {
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    });
    expect(readStagedSandbox(SURFACE)).toBe(newerStage);
    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      closed: true,
      returnedSandbox: { target: NEW_TARGET, clientRequestId: requestId },
    });
    // Saved, not opened: the composer stays on the newer message.
    expect(landingMocks.navigate.mock.calls.length).toBe(navigationsBefore);
    const toastCall = toastMessage.mock.calls.at(-1);
    if (toastCall === undefined) throw new Error("expected a toast");
    expect(toastCall[0]).toBe(returnedSandboxMessageLine(true));
    const toastOptions = toastCall[1];
    if (toastOptions === undefined) throw new Error("expected an action");
    expect(toastOptions.action.label).toBe("Open draft");
    act(() => {
      toastOptions.action.onClick();
    });
    expect(landingMocks.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: "/draft/$draftId",
        params: { draftId: drafts[0].id },
      }),
    );
    queryClient.clear();
  });

  it.each([
    ["no host at all", null, null],
    [
      "only a resting sandbox",
      "host-resting-sbx",
      {
        ...sandboxHostEntry("host-resting-sbx", null),
        // Suspended: nothing to dial until it is woken.
        websocketUrl: null,
      },
    ],
  ] as const)(
    "says the placement cannot take a task with %s, so the staged send starts its sandbox first",
    (_label, hostId, entry) => {
      landingMocks.getActiveHostId.mockReturnValue(hostId);
      landingMocks.getActiveHost.mockReturnValue(entry);
      const queryClient = newQueryClient();
      const { result } = renderHook(
        () => useLandingComposerActions(useTestPlacementTarget()),
        { wrapper: queryClientWrapper(queryClient) },
      );
      expect(result.current.placementAdmitsTask()).toBe(false);
      queryClient.clear();
    },
  );

  it("says a usable placement can take a task", () => {
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    expect(result.current.placementAdmitsTask()).toBe(true);
    queryClient.clear();
  });

  it("creates nothing and opens nothing when the surface has no stage to hand over", async () => {
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    let refusal: LandingStagedSandboxResult = {
      message: "unset",
    };
    act(() => {
      refusal = result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });

    expect(refusal).toBeNull();
    await flushPending();
    expect(hasEpicCreateRequest()).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("refuses a team owner the host cannot create for before it hands anything over", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 2 },
    });
    useStagedSandboxStore.getState().stage(SURFACE, NEW_TARGET);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    let refusal: LandingStagedSandboxResult = null;
    act(() => {
      refusal = result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: ACME_OWNER,
        text: SUBMITTED_PROMPT,
        hand,
      });
    });

    expect(refusal).toEqual({ message: HOST_TOO_OLD });
    await flushPending();
    expect(hasEpicCreateRequest()).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SURFACE)).not.toBeNull();
    queryClient.clear();
  });
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function queryClientWrapper(
  queryClient: QueryClient,
): (props: { readonly children: ReactNode }) => ReactNode {
  return function QueryClientWrapper(props: { readonly children: ReactNode }) {
    return (
      <RunnerHostProvider runnerHost={attachmentFixture.runnerHost}>
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      </RunnerHostProvider>
    );
  };
}

async function switchToOtherLandingAccount(): Promise<void> {
  await attachmentFixture.signInAs("other-user", "other-user-token");
  act(() => {
    useAuthStore.getState().setSignedIn(
      {
        userId: "other-user",
        userName: "Other",
        email: "other@example.com",
      },
      { userId: "other-user", username: "Other" },
      [],
    );
  });
}
