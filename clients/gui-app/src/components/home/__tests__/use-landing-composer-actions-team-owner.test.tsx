/**
 * The landing submit's team-owner checks, decided before any frame.
 *
 * A team owner is refused, with no `epic.create` request and no navigation,
 * when the resolved host is below `epic.create@1.3` or the session holds no
 * cloud authorization; a signed-in create on a `@1.3` host carries
 * `owner: { kind: "team", teamId }`, and Personal carries `owner: null`.
 *
 * The negotiated `epic.create` version is recorded in the shared
 * negotiated-manifest registry, which both the placement admission and the
 * owner refusal's `readNegotiatedMethodVersion` read, so the two agree.
 */
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useLandingComposerActions } from "@/components/home/hooks/use-landing-composer-actions";
import { useLandingOwner } from "@/hooks/home/use-landing-owner";
import { SupersededAuthEraError } from "@/lib/auth/auth-service";
import { ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY } from "@/hooks/epic/use-epic-attach-environment-mutation";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
// Type-only, so it is erased before `vi.hoisted` runs and cannot re-enter the
// module this file mocks.
import type { ImageReclaimOutcome } from "@/lib/composer/landing-image-store";
import { useHostClient } from "@/lib/host";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerExtraImageRootSource,
  resetLandingImageBudgetReservationsForTesting,
} from "@/lib/composer/landing-image-budget";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { introDraftOwnerNow } from "@/components/task-bots/intro-drafts";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { readChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { resetCloudDraftImageRecoveryForTests } from "@/lib/drafts/cloud-draft-image-recovery";
import { authQueryKeys } from "@/lib/query-keys";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import * as environmentArms from "@/hooks/environment/use-environment-arms";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  createLandingAttachmentFixture,
  landingTeamEnvironment,
  type LandingAttachmentFixture,
} from "./landing-attachment-fixture";

interface CapturedNavigation {
  readonly search?: (
    previous: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
}

const landingMocks = vi.hoisted(() => ({
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  navigate: vi.fn<(options: CapturedNavigation) => void>(),
  toastError: vi.fn<(message: string) => void>(),
  getActiveHostId: vi.fn(() => "host-landing"),
  getRequestContextUserId: vi.fn<() => string | null>(() => "user-landing"),
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
  getActiveHost: vi.fn<() => HostDirectoryEntry>(() => ({
    hostId: "host-landing",
    label: "Local",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  })),
  getHostBinding: vi.fn<() => LandingAuthBinding | null>(() => null),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => landingMocks.navigate,
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => landingMocks.getHostBinding(),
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

vi.mock("@/lib/host/read-current-hosts", () => ({
  readCurrentHosts: () => [],
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => landingMocks.getHostBinding(),
  getHostBindingSnapshot: () => ({
    hostClient: { getActiveHostId: landingMocks.getActiveHostId },
    directory: { getLocalHostId: landingMocks.getLocalHostId },
  }),
}));

function useTestPlacementTarget(): LandingPlacementTarget {
  return {
    resolvedHostId: landingMocks.getActiveHostId(),
    client: useHostClient(),
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: false,
  };
}

vi.mock("sonner", () => ({
  toast: {
    error: landingMocks.toastError,
    info: vi.fn(),
  },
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
const ACME_OWNER = { teamId: "t1", slug: "acme" } as const;

const HOST_TOO_OLD = "This host can't create team tasks yet. Update the host.";
const SIGN_IN_FOR_ACME = "Sign in to create a task for acme.";
const STAGED_TEAM_ENVIRONMENT = landingTeamEnvironment("t2");
const LOCAL_OWNERSHIP_ERA: AuthEra = {
  identity: "user-landing",
  credentialGeneration: 1,
};

const attachmentFixtureDisposers: Array<() => void> = [];

interface LandingAuthBinding {
  readonly directory: {
    list(): Promise<readonly HostDirectoryEntry[]>;
    onChange(listener: () => void): { dispose(): void };
  };
  readonly auth: {
    currentAuthEra(): AuthEra;
    chosenSignIn(): ChosenSignIn;
    signInCurrent(chosen: ChosenSignIn): boolean;
    isIdentityCurrent(generation: number): boolean;
    environmentCloud(): EnvironmentCloud;
    readHostOwnership(
      hostId: string,
      era: AuthEra,
    ): Promise<HostOwnershipResult>;
  };
}

interface DeferredValue<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

interface PendingLocalOwnership {
  readonly directory: LandingAuthBinding["directory"];
  readonly auth: LandingAuthBinding["auth"];
  readonly reads: Array<{ readonly hostId: string; readonly era: AuthEra }>;
  resolve(owner: HostOwnerPrincipal): void;
  refresh(owner: HostOwnerPrincipal): void;
  reject(error: Error): void;
  rejectRefresh(error: Error): void;
}

function deferredValue<T>(): DeferredValue<T> {
  let resolvePromise: (value: T) => void = () => undefined;
  let rejectPromise: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve: (value) => resolvePromise(value),
    reject: (error) => rejectPromise(error),
  };
}

function createPendingLocalOwnership(): PendingLocalOwnership {
  const deferred = deferredValue<HostOwnershipResult>();
  const refreshed = deferredValue<HostOwnershipResult>();
  const reads: Array<{ readonly hostId: string; readonly era: AuthEra }> = [];
  return {
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
    },
    auth: {
      currentAuthEra: () => LOCAL_OWNERSHIP_ERA,
      chosenSignIn: () => ({
        identityGeneration: 1,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "user-a",
      }),
      signInCurrent: () => true,
      isIdentityCurrent: () => true,
      environmentCloud: () => ({
        authnBaseUrl: "https://authn.traycer.invalid",
        bearer: {
          kind: "cloud",
          getBearerToken: () => "landing-token-a",
        },
        transport: () => Promise.resolve({ status: 200, text: "" }),
        onOriginSignIn: () => true,
      }),
      readHostOwnership: (hostId, era) => {
        reads.push({ hostId, era });
        return reads.length === 1 ? deferred.promise : refreshed.promise;
      },
    },
    reads,
    resolve: (owner) => deferred.resolve(ownerResult(owner)),
    refresh: (owner) => refreshed.resolve(ownerResult(owner)),
    reject: (error) => deferred.reject(error),
    rejectRefresh: (error) => refreshed.reject(error),
  };
}

function installOwnerDirectoryEntry(entry: HostDirectoryEntry): void {
  const rows = new Map([[entry.hostId, entry]]);
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => rows.get(hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

function useActionsWithResolvedOwner() {
  return {
    owner: useLandingOwner(landingMocks.getActiveHostId()),
    actions: useLandingComposerActions(useTestPlacementTarget()),
  };
}

function ownerResult(owner: HostOwnerPrincipal): HostOwnershipResult {
  return {
    kind: "ok",
    host: {
      hostId: TEST_HOST_ID,
      owner,
      kind: "machine",
      sharingGeneration: null,
      environmentId: owner.kind === "team" ? `env-${owner.id}` : null,
    },
  };
}

function localOwnerDirectoryEntry(): HostDirectoryEntry {
  return { ...mockLocalHostEntry, hostId: TEST_HOST_ID };
}

function hasEpicCreateRequest(): boolean {
  return landingMocks.request.mock.calls.some(
    (call) => call[0] === "epic.create",
  );
}

function holdCreateAndPrepareAttachment(
  createResponse: Promise<unknown>,
): void {
  landingMocks.request.mockImplementation((method: string) => {
    if (method === "epic.create") return createResponse;
    if (method === "epic.attachEnvironment") {
      return Promise.resolve({ prepared: true });
    }
    return Promise.resolve({});
  });
}

function epicCreatePayload(): unknown {
  return landingMocks.request.mock.calls.find(
    (call) => call[0] === "epic.create",
  )?.[1];
}

/** The payload's `owner`, narrowed structurally; `"absent"` when it has none. */
function ownerFromCreatePayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return "absent";
  if (!("owner" in payload)) return "absent";
  return payload.owner;
}

function chatIdFromCreatePayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("chat" in payload)) return null;
  const chat = payload.chat;
  if (typeof chat !== "object" || chat === null) return null;
  if (!("chatId" in chat)) return null;
  return typeof chat.chatId === "string" ? chat.chatId : null;
}

/** The titles the create carries for the epic and its first chat. */
function titlesFromCreatePayload(payload: unknown): {
  readonly epic: unknown;
  readonly chat: unknown;
} {
  const read = (value: unknown): unknown =>
    typeof value === "object" && value !== null && "title" in value
      ? value.title
      : "absent";
  const record = typeof payload === "object" && payload !== null ? payload : {};
  return {
    epic: read("epic" in record ? record.epic : null),
    chat: read("chat" in record ? record.chat : null),
  };
}

/** Lets every pending microtask and the next macrotask run. */
async function flushPending(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

async function reenterLandingAccount(
  fixture: LandingAttachmentFixture,
): Promise<void> {
  useAuthStore.getState().setSignedOut();
  await fixture.signInAs("user-landing", "landing-token-a-again");
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-landing", userName: "U", email: "u@example.com" },
      { userId: "user-landing", username: "U" },
      [],
    );
}

describe("useLandingComposerActions team owner and team sandbox refusals", () => {
  beforeEach(() => {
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
    landingMocks.request.mockReset();
    landingMocks.navigate.mockReset();
    landingMocks.toastError.mockReset();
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
    landingMocks.getHostBinding.mockReset();
    landingMocks.getHostBinding.mockReturnValue(null);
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
    useSelectionAuthorityStore.setState({
      attached: true,
      effectiveHostId: TEST_HOST_ID,
      servingPeer: { kind: "computer", hostId: TEST_HOST_ID },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    setSystemTabModalApi(null);
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    cleanup();
    for (const dispose of attachmentFixtureDisposers.splice(0)) dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetHostConnectionRegistryForTest();
    useAuthStore.getState().setSignedOut();
    resetNegotiatedManifests();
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
    useSelectionAuthorityStore.setState({
      attached: false,
      effectiveHostId: null,
      servingPeer: null,
    });
  });

  it("waits for local team ownership before creating and uses the resolved owner", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    expect(result.current.owner).toBeNull();
    const pendingUi = {
      isPending: result.current.actions.isPending,
      ownerReadPending: result.current.actions.ownerReadPending,
    };
    vi.useFakeTimers();
    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdBeforeOwnershipResolved = hasEpicCreateRequest();
    ownership.resolve({ kind: "team", id: "t1", name: "Acme" });
    vi.useRealTimers();
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));

    expect(refusal).toBeNull();
    expect(createdBeforeOwnershipResolved).toBe(false);
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });
    expect(
      Object.values(useInitialChatHandoffStore.getState().handoffs),
    ).toContainEqual(
      expect.objectContaining({
        taskEnvironment: { teamId: "t1", environmentId: "env-t1" },
      }),
    );
    expect(pendingUi).toEqual({ isPending: false, ownerReadPending: true });
    expect(ownership.reads).toEqual([
      { hostId: TEST_HOST_ID, era: LOCAL_OWNERSHIP_ERA },
    ]);
    queryClient.clear();
  });

  it("creates and lands a marked draft as a new task, untitled and with no greeting, when the marker changes while the owner read is pending", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const taskIntro: LandingDraftIntro = {
      kind: "task",
      environment: {
        id: `local:${TEST_HOST_ID}`,
        bucket: "local",
        ownerId: null,
        hostId: TEST_HOST_ID,
      },
      badgeColor: null,
      openedAt: 7,
      accountId: "user-landing",
      hostId: TEST_HOST_ID,
    };
    const factoryIntro: LandingDraftIntro = {
      ...taskIntro,
      kind: "factory",
      badgeColor: "green",
      openedAt: 9,
    };
    // A new task offers no choices, so no text names it.
    const prompt = "Fix a bug";
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-marked-pending", null);
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, jsonContentForPrompt(prompt), null);
    useLandingDraftStore.getState().setDraftIntro(draftId, taskIntro);
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    act(() => {
      result.current.actions.submit({
        draftId,
        editor: editorHandleForPrompt(prompt),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    expect(hasEpicCreateRequest()).toBe(false);
    act(() => {
      useLandingDraftStore.getState().setDraftIntro(draftId, factoryIntro);
    });
    ownership.resolve({ kind: "user", id: "user-landing" });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));

    const payload = epicCreatePayload();
    const chatId = chatIdFromCreatePayload(payload);
    if (chatId === null) throw new Error("expected a chat id");
    expect(titlesFromCreatePayload(payload)).toEqual({ epic: "", chat: "" });
    // Landed in the background: the draft is not what was sent any more.
    await waitFor(() => {
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    });
    expect(readChatGreeting(chatId)).toBeNull();
    // Marked anew since the send, so it stays a draft under its newer marker.
    const kept = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    expect(kept?.intro).toEqual(factoryIntro);
    queryClient.clear();
  });

  it("creates a local personal task with a null owner after ownership resolves", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    const pendingUi = {
      isPending: result.current.actions.isPending,
      ownerReadPending: result.current.actions.ownerReadPending,
    };
    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdBeforeOwnershipResolved = hasEpicCreateRequest();
    ownership.resolve({ kind: "user", id: "user-landing" });
    vi.useRealTimers();
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));

    expect(pendingUi).toEqual({ isPending: false, ownerReadPending: true });
    expect(createdBeforeOwnershipResolved).toBe(false);
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
    queryClient.clear();
  });

  it("resolves settled local personal ownership synchronously", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    ownership.resolve({ kind: "user", id: "user-landing" });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          authQueryKeys.hostOwnership(
            ownership.auth,
            "user-landing",
            TEST_HOST_ID,
          ),
        )?.status,
      ).toBe("success"),
    );

    const resolvedOwner = result.current.actions.resolveOwnerForCreate({
      teamId: "fallback-team",
      slug: "fallback",
    });
    expect(resolvedOwner).toBeNull();
    expect(resolvedOwner).not.toBeInstanceOf(Promise);
    expect(ownership.reads).toHaveLength(1);

    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const createdInCurrentTurn = hasEpicCreateRequest();
    vi.useRealTimers();

    expect(createdInCurrentTurn).toBe(true);
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
    expect(ownership.reads).toHaveLength(1);
    queryClient.clear();
  });

  it("uses the personal fallback synchronously when ownership is disabled and idle", () => {
    useAuthStore.getState().setSignedOut();
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });
    const queryState = queryClient.getQueryState(
      authQueryKeys.hostOwnership(ownership.auth, null, TEST_HOST_ID),
    );

    expect(queryState).toMatchObject({
      status: "pending",
      fetchStatus: "idle",
    });
    const resolvedOwner = result.current.actions.resolveOwnerForCreate(null);
    expect(resolvedOwner).toBeNull();
    expect(resolvedOwner).not.toBeInstanceOf(Promise);
    expect(ownership.reads).toHaveLength(0);
    queryClient.clear();
  });

  it("keeps team ownership after a background refresh fails for normal and staged creates", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });
    const queryKey = authQueryKeys.hostOwnership(
      ownership.auth,
      "user-landing",
      TEST_HOST_ID,
    );

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    ownership.resolve({ kind: "team", id: "t1", name: "Acme" });
    await waitFor(() => expect(result.current.owner).toEqual(ACME_OWNER));

    act(() => {
      void queryClient.invalidateQueries({ queryKey });
    });
    await waitFor(() => expect(ownership.reads).toHaveLength(2));
    ownership.rejectRefresh(new Error("background ownership refresh failed"));
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    expect(result.current.owner).toEqual(ACME_OWNER);

    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });

    const stagedOwner = await Promise.resolve(
      result.current.actions.resolveOwnerForCreate(result.current.owner),
    );
    expect(stagedOwner).toEqual(ACME_OWNER);
    let confirmed = false;
    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.actions.startTaskOnStagedSandbox({
        draftId: null,
        owner: stagedOwner,
        sandboxTeamId: "t1",
        text: SUBMITTED_PROMPT,
        hand: () => ({
          isCurrent: () => true,
          confirm: () => {
            confirmed = true;
          },
          giveBack: () => null,
        }),
      });
    });
    await waitFor(() =>
      expect(
        landingMocks.request.mock.calls.filter(
          ([method]) => method === "epic.create",
        ),
      ).toHaveLength(2),
    );
    await waitFor(() => expect(confirmed).toBe(true));

    expect(refusal).toBeNull();
    expect(
      landingMocks.request.mock.calls
        .filter(([method]) => method === "epic.create")
        .map(([, payload]) => ownerFromCreatePayload(payload)),
    ).toEqual([
      { kind: "team", teamId: "t1" },
      { kind: "team", teamId: "t1" },
    ]);
    expect(
      landingMocks.request.mock.calls.some(
        ([method]) => method === "epic.attachEnvironment",
      ),
    ).toBe(false);
    queryClient.clear();
  });

  it("uses the current personal owner when the local ownership query fails", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdBeforeOwnershipSettled = hasEpicCreateRequest();
    ownership.reject(new Error("ownership unavailable"));
    vi.useRealTimers();
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));

    expect(createdBeforeOwnershipSettled).toBe(false);
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
    queryClient.clear();
  });

  it("does not create when the live local ownership read is superseded", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdWhileOwnershipWasPending = hasEpicCreateRequest();
    ownership.reject(new SupersededAuthEraError());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdAfterSupersededOwnership = hasEpicCreateRequest();
    vi.useRealTimers();

    expect(createdWhileOwnershipWasPending).toBe(false);
    expect(createdAfterSupersededOwnership).toBe(false);
    queryClient.clear();
  });

  it("does not create from a cached local ownership error for a superseded auth era", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const queryKey = authQueryKeys.hostOwnership(
      ownership.auth,
      "user-landing",
      TEST_HOST_ID,
    );
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    ownership.reject(new SupersededAuthEraError());
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const createdAfterCachedSupersededOwnership = hasEpicCreateRequest();
    vi.useRealTimers();

    expect(createdAfterCachedSupersededOwnership).toBe(false);
    queryClient.clear();
  });

  it("keeps the trusted remote team owner path unchanged", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const base = remoteEntry(TEST_HOST_ID, null);
    const entry: RemoteHostDirectoryEntry = {
      ...base,
      version: "2.0.0",
      owner: { kind: "team", id: "t1", name: "Acme" },
      remoteStatus: { ...base.remoteStatus, appVersion: "2.0.0" },
    };
    installOwnerDirectoryEntry(entry);
    landingMocks.getActiveHost.mockReturnValue(entry);
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    expect(result.current.owner).toEqual(ACME_OWNER);
    const resolvedOwner = result.current.actions.resolveOwnerForCreate(
      result.current.owner,
    );
    expect(resolvedOwner).toEqual(ACME_OWNER);
    expect(resolvedOwner).not.toBeInstanceOf(Promise);
    vi.useFakeTimers();
    act(() => {
      result.current.actions.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: result.current.owner,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    vi.useRealTimers();

    expect(hasEpicCreateRequest()).toBe(true);
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });
    expect(landingMocks.getHostBinding()).toBeNull();
    queryClient.clear();
  });

  it("keeps staged attachment based on the owner sent while the create is pending", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const createResponse = deferredValue<unknown>();
    landingMocks.request.mockImplementation((method: string) =>
      method === "epic.create" ? createResponse.promise : Promise.resolve({}),
    );
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    const ownerResolution = Promise.resolve(
      result.current.actions.resolveOwnerForCreate(result.current.owner),
    );
    ownership.resolve({ kind: "team", id: "t1", name: "Acme" });
    const resolvedOwner = await ownerResolution;
    expect(resolvedOwner).toEqual(ACME_OWNER);
    let confirmed = false;
    act(() => {
      result.current.actions.startTaskOnStagedSandbox({
        draftId: null,
        owner: resolvedOwner,
        sandboxTeamId: "t1",
        text: SUBMITTED_PROMPT,
        hand: (_epicId) => ({
          isCurrent: () => true,
          confirm: () => {
            confirmed = true;
          },
          giveBack: () => null,
        }),
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });

    act(() => {
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(
          ownership.auth,
          "user-landing",
          TEST_HOST_ID,
        ),
      });
    });
    await waitFor(() => expect(ownership.reads).toHaveLength(2));
    ownership.refresh({ kind: "user", id: "user-landing" });
    await waitFor(() => expect(result.current.owner).toBeNull());

    await act(async () => {
      createResponse.resolve({ roomInfo: null });
      await createResponse.promise;
    });
    await waitFor(() => expect(confirmed).toBe(true));

    expect(
      landingMocks.request.mock.calls.some(
        ([method]) => method === "epic.attachEnvironment",
      ),
    ).toBe(false);
    queryClient.clear();
  });

  it("does not attach or hand off a staged task when the same account signs in again during its create", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const fixture = await createLandingAttachmentFixture({
      userId: "user-landing",
      token: "landing-token-a",
      hostId: TEST_HOST_ID,
      teamEnvironments: [STAGED_TEAM_ENVIRONMENT],
    });
    attachmentFixtureDisposers.push(fixture.dispose);
    landingMocks.getHostBinding.mockReturnValue(fixture.binding);
    const createResponse = deferredValue<unknown>();
    holdCreateAndPrepareAttachment(createResponse.promise);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const reopenArms = vi.spyOn(environmentArms, "reopenEnvironmentArms");
    const pressedIdentityGeneration = fixture.auth.getIdentityGeneration();
    let confirmed = false;
    let givenBack = false;
    let refusal: { readonly message: string } | null = null;

    act(() => {
      refusal = result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        sandboxTeamId: "t2",
        text: SUBMITTED_PROMPT,
        hand: () => ({
          isCurrent: () => true,
          confirm: () => {
            confirmed = true;
          },
          giveBack: () => {
            givenBack = true;
            return null;
          },
        }),
      });
    });

    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    await waitFor(() => expect(result.current.isPending).toBe(true));
    expect(refusal).toBeNull();
    await reenterLandingAccount(fixture);
    expect(fixture.auth.getIdentityGeneration()).not.toBe(
      pressedIdentityGeneration,
    );
    await act(async () => {
      createResponse.resolve({ roomInfo: null });
      await createResponse.promise;
    });
    await waitFor(() => expect(result.current.isPending).toBe(false));

    expect(
      landingMocks.request.mock.calls.some(
        ([method]) => method === "epic.attachEnvironment",
      ),
    ).toBe(false);
    expect(fixture.authnCalls).toEqual([]);
    expect(confirmed).toBe(false);
    expect(givenBack).toBe(false);
    expect(landingMocks.toastError).not.toHaveBeenCalled();
    expect(reopenArms).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("continues the staged landing handoff when the bearer rotates on the same sign-in during its create", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const fixture = await createLandingAttachmentFixture({
      userId: "user-landing",
      token: "landing-token-a",
      hostId: TEST_HOST_ID,
      teamEnvironments: [STAGED_TEAM_ENVIRONMENT],
    });
    attachmentFixtureDisposers.push(fixture.dispose);
    landingMocks.getHostBinding.mockReturnValue(fixture.binding);
    const createResponse = deferredValue<unknown>();
    holdCreateAndPrepareAttachment(createResponse.promise);
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const reopenArms = vi.spyOn(environmentArms, "reopenEnvironmentArms");
    const identityGeneration = fixture.auth.getIdentityGeneration();
    const session = fixture.auth.getCurrentSessionSnapshot();
    let confirmed = false;
    let refusal: { readonly message: string } | null = null;

    act(() => {
      refusal = result.current.startTaskOnStagedSandbox({
        draftId: null,
        owner: null,
        sandboxTeamId: "t2",
        text: SUBMITTED_PROMPT,
        hand: () => ({
          isCurrent: () => true,
          confirm: () => {
            confirmed = true;
          },
          giveBack: () => null,
        }),
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    await waitFor(() => expect(result.current.isPending).toBe(true));
    await fixture.auth.ingestProjectedSessionSnapshot({
      ...session,
      token: "landing-token-a-rotated",
    });
    expect(fixture.auth.getIdentityGeneration()).toBe(identityGeneration);

    await act(async () => {
      createResponse.resolve({ roomInfo: null });
      await createResponse.promise;
    });
    await waitFor(() => expect(confirmed).toBe(true));

    expect(refusal).toBeNull();
    const attachmentCall = landingMocks.request.mock.calls.find(
      ([method]) => method === "epic.attachEnvironment",
    );
    if (attachmentCall === undefined) {
      throw new Error("expected the task attachment to reach its host");
    }
    const attachmentPayload = attachmentCall[1];
    if (
      typeof attachmentPayload !== "object" ||
      attachmentPayload === null ||
      !("epicId" in attachmentPayload) ||
      typeof attachmentPayload.epicId !== "string"
    ) {
      throw new Error("expected the host attachment to contain its task id");
    }
    expect(attachmentPayload).toEqual({ epicId: attachmentPayload.epicId });
    expect(fixture.authnCalls).toEqual([
      { kind: "list", bearer: "landing-token-a-rotated" },
      {
        kind: "attach",
        bearer: "landing-token-a-rotated",
        request: {
          taskId: attachmentPayload.epicId,
          environmentId: STAGED_TEAM_ENVIRONMENT.environmentId,
        },
      },
    ]);
    expect(landingMocks.toastError).not.toHaveBeenCalled();
    expect(reopenArms).toHaveBeenCalledOnce();
    queryClient.clear();
  });

  it("refuses a stale placement attachment client after ownership resolves to a team", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    const actionsWhileOwnershipFetches = result.current.actions;
    const ownerResolution = Promise.resolve(
      actionsWhileOwnershipFetches.resolveOwnerForCreate(null),
    );
    ownership.resolve({ kind: "team", id: "t1", name: "Acme" });
    const resolvedOwner = await ownerResolution;
    expect(resolvedOwner).toEqual(ACME_OWNER);

    let handed = false;
    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = actionsWhileOwnershipFetches.startTaskOnStagedSandbox({
        draftId: null,
        owner: resolvedOwner,
        sandboxTeamId: "t2",
        text: SUBMITTED_PROMPT,
        hand: () => {
          handed = true;
          return {
            isCurrent: () => true,
            confirm: () => undefined,
            giveBack: () => null,
          };
        },
      });
    });

    expect(refusal).toEqual({
      message: ATTACH_ENVIRONMENT_NEEDS_OWN_HOST_COPY,
    });
    expect(handed).toBe(false);
    expect(hasEpicCreateRequest()).toBe(false);
    queryClient.clear();
  });

  it("refuses a team create on an epic.create@1.2 host with the update line, and sends nothing", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 2 },
    });
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: ACME_OWNER,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    expect(refusal).toEqual({ message: HOST_TOO_OLD });
    await flushPending();
    expect(hasEpicCreateRequest()).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("refuses a team create without a cloud verdict on an epic.create@1.3 host with the sign-in line, and sends nothing", async () => {
    // Unverified is admitted by the placement (the host serves local-first
    // creates from @1.1), so the refusal below is the owner's, not the
    // cloud-verdict gate's.
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
      );
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: ACME_OWNER,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    expect(refusal).toEqual({ message: SIGN_IN_FOR_ACME });
    await flushPending();
    expect(hasEpicCreateRequest()).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("sends a signed-in team create on an epic.create@1.3 host with the team owner", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    let refusal: { readonly message: string } | null = {
      message: "unset",
    };
    act(() => {
      refusal = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: ACME_OWNER,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    expect(refusal).toBeNull();
    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });
    queryClient.clear();
  });

  it("sends a Personal create with owner null", async () => {
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );

    act(() => {
      result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled: null,
        toolbar: defaultToolbar(),
      });
    });

    await waitFor(() => {
      expect(hasEpicCreateRequest()).toBe(true);
    });
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
    queryClient.clear();
  });

  it("refuses a new task on a computer that runs an older Traycer, naming it, with nothing sent and the draft kept", async () => {
    recordNegotiatedHostMethods(TEST_HOST_ID, BASE_COMPUTER_METHODS);
    installOwnerDirectoryEntry({
      ...localOwnerDirectoryEntry(),
      label: "Studio Mac",
    });
    const queryClient = newQueryClient();
    const { result } = renderHook(
      () => useLandingComposerActions(useTestPlacementTarget()),
      { wrapper: queryClientWrapper(queryClient) },
    );
    const settled = vi.fn();

    let refusal: { readonly message: string } | null = null;
    act(() => {
      refusal = result.current.submit({
        draftId: null,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: null,
        settled,
        toolbar: defaultToolbar(),
      });
    });

    expect(refusal).toEqual({
      message:
        "Studio Mac runs an older Traycer. Update Traycer there to use it from here.",
    });
    await flushPending();
    expect(hasEpicCreateRequest()).toBe(false);
    expect(landingMocks.navigate).not.toHaveBeenCalled();
    // The send was never begun, so nothing was cleared or settled.
    expect(settled).not.toHaveBeenCalled();
    queryClient.clear();
  });
});

function queryClientWrapper(
  queryClient: QueryClient,
): (props: { readonly children: ReactNode }) => ReactNode {
  return function QueryClientWrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function defaultToolbar() {
  return {
    ultracode: false,
    selection: {
      harnessId: "codex" as const,
      modelSlug: "gpt-5-codex",
      profileId: null,
    },
    reasoning: "high" as const,
    serviceTier: "" as const,
    permission: "supervised" as const,
    accountChosen: false,
    profileIdForHistory: undefined,
  };
}

function editorHandleForPrompt(prompt: string): ComposerPromptEditorHandle {
  const content = jsonContentForPrompt(prompt);
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => content,
    isEmpty: () => prompt.length === 0,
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
    insertDictatedText: () => undefined,
    dismissActiveSuggestion: () => false,
    draftGeneration: () => 0,
  };
}

function jsonContentForPrompt(prompt: string): JsonContent {
  if (prompt.length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: prompt }],
      },
    ],
  };
}

describe("the owner a marked draft sends, by the environment it was started in", () => {
  const environments = {
    personal: {
      id: "personal",
      bucket: "personal",
      ownerId: null,
      hostId: null,
    },
    team: { id: "env-t1", bucket: "team", ownerId: "t1", hostId: null },
    computer: {
      id: `local:${TEST_HOST_ID}`,
      bucket: "local",
      ownerId: null,
      hostId: TEST_HOST_ID,
    },
    thisComputer: {
      id: "local",
      bucket: "local",
      ownerId: null,
      hostId: null,
    },
  } as const;

  beforeEach(() => {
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
    useAuthStore.setState({
      shareableTeams: [{ teamId: "t1", slug: "acme", avatarUrl: null }],
    });
    landingMocks.request.mockReset();
    landingMocks.request.mockResolvedValue({ roomInfo: null });
    landingMocks.navigate.mockReset();
    landingMocks.getActiveHostId.mockReset();
    landingMocks.getActiveHostId.mockReturnValue(TEST_HOST_ID);
    landingMocks.getLocalHostId.mockReset();
    landingMocks.getLocalHostId.mockReturnValue(TEST_HOST_ID);
    landingMocks.getHostBinding.mockReset();
    imageStoreMocks.sessionImageBytes.mockReset();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockReset();
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "epic.create": { major: 1, minor: 3 },
    });
  });

  afterEach(() => {
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    cleanup();
    vi.restoreAllMocks();
    resetHostConnectionRegistryForTest();
    useAuthStore.getState().setSignedOut();
    resetNegotiatedManifests();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  /**
   * Sends a new task marked for `environment` from a computer owned by
   * `hostOwner`, as the composer does: the admission first, then the create
   * with the owner the draft names. `refusal` is the admission's message,
   * with nothing sent.
   */
  async function send(
    environment: LandingDraftIntro["environment"],
    hostOwner: HostOwnerPrincipal,
  ): Promise<{ readonly refusal: string | null }> {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-owner", null);
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, jsonContentForPrompt(SUBMITTED_PROMPT), null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment,
      badgeColor: null,
      openedAt: 7,
      accountId: "user-landing",
      hostId: TEST_HOST_ID,
    });
    const ownership = createPendingLocalOwnership();
    landingMocks.getHostBinding.mockReturnValue({
      auth: ownership.auth,
      directory: ownership.directory,
    });
    installOwnerDirectoryEntry(localOwnerDirectoryEntry());
    const queryClient = newQueryClient();
    const { result } = renderHook(() => useActionsWithResolvedOwner(), {
      wrapper: queryClientWrapper(queryClient),
    });
    await waitFor(() => expect(ownership.reads).toHaveLength(1));
    ownership.resolve(hostOwner);
    await waitFor(() =>
      expect(result.current.actions.ownerReadPending).toBe(false),
    );

    const refusal = await result.current.actions.admitIntroDraft(draftId, null);
    if (refusal !== null) {
      await flushPending();
      queryClient.clear();
      return { refusal: refusal.message };
    }
    act(() => {
      result.current.actions.submit({
        draftId,
        editor: editorHandleForPrompt(SUBMITTED_PROMPT),
        slashCatalog: null,
        owner: introDraftOwnerNow(draftId, result.current.owner),
        settled: null,
        toolbar: defaultToolbar(),
      });
    });
    await waitFor(() => expect(hasEpicCreateRequest()).toBe(true));
    queryClient.clear();
    return { refusal: null };
  }

  it("sends owner null for a Personal task started on the person's own computer", async () => {
    const sent = await send(environments.personal, {
      kind: "user",
      id: "user-landing",
    });

    expect(sent.refusal).toBeNull();
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
  });

  it("sends the team as owner for a team's task started on that team's computer", async () => {
    const sent = await send(environments.team, {
      kind: "team",
      id: "t1",
      name: "Acme",
    });

    expect(sent.refusal).toBeNull();
    expect(ownerFromCreatePayload(epicCreatePayload())).toEqual({
      kind: "team",
      teamId: "t1",
    });
  });

  it("sends owner null for a task kept on the person's own computer", async () => {
    const sent = await send(environments.computer, {
      kind: "user",
      id: "user-landing",
    });

    expect(sent.refusal).toBeNull();
    expect(ownerFromCreatePayload(epicCreatePayload())).toBeNull();
  });

  it.each([
    { name: "a named computer's group", environment: environments.computer },
    { name: "this computer's group", environment: environments.thisComputer },
  ])(
    "refuses a task kept on a team's computer from $name, sending nothing, and says to start it under the team",
    async ({ environment }) => {
      const sent = await send(environment, {
        kind: "team",
        id: "t1",
        name: "Acme",
      });

      expect(sent.refusal).toMatch(
        /belongs to Acme\. Start this task under Acme instead\.$/,
      );
      expect(hasEpicCreateRequest()).toBe(false);
    },
  );

  it("names this computer in that refusal when the group has no computer recorded", async () => {
    const sent = await send(environments.thisComputer, {
      kind: "team",
      id: "t1",
      name: "Acme",
    });

    expect(sent.refusal).toBe(
      "This computer belongs to Acme. Start this task under Acme instead.",
    );
  });
});
