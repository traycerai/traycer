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
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useTabsStore } from "@/stores/tabs/store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, vi } from "vitest";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { resetCloudDraftImageRecoveryForTests } from "@/lib/drafts/cloud-draft-image-recovery";
import {
  holdDraftMirrorSession,
  type AcquireDraftMirrorArgs,
} from "@/lib/drafts/draft-mirror-coordinator";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { HostRuntimeContext } from "@/lib/host/runtime";

interface CapturedNavigation {
  readonly search?: (
    previous: Readonly<Record<string, unknown>>,
  ) => Readonly<Record<string, unknown>>;
}

const landingMocks = vi.hoisted(() => ({
  imagePartition: "default",
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  ambientRequests: new Array<{
    readonly hostId: string;
    readonly method: string;
  }>(),
  namedRequests: new Array<{
    readonly hostId: string;
    readonly method: string;
  }>(),
  namedTargetHostId: null as string | null,
  namedTargetHost: null as {
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local";
    readonly websocketUrl: string;
    readonly version: string;
    readonly transportDialability: "dialable";
  } | null,
  writePressBinding: null as {
    readonly auth: {
      currentAuthEra(): AuthEra;
      readHostOwnership(
        hostId: string,
        era: AuthEra,
      ): Promise<HostOwnershipResult>;
    };
  } | null,
  navigate: vi.fn<(options: CapturedNavigation) => void | Promise<void>>(),
  getActiveHostId: vi.fn(() => "host-landing"),
  getRequestContextUserId: vi.fn<() => string | null>(() => "user-landing"),
  // The directory's LOCAL host id - the machine the user is typing on,
  // deliberately distinct from `getActiveHostId` (the target the chat is
  // created on) so a suite that reads both from the same constant can't
  // pass by coincidence.
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
  namedHostDead: false,
  floorsRequested: new Array<unknown>(),
  dispatchOptions: new Array<{
    readonly method: string;
    readonly options: unknown;
  }>(),
  draftBlobRequests: new Array<{
    readonly hostId: string;
    readonly method: string;
    readonly params: unknown;
  }>(),
  draftBlobRequest:
    vi.fn<
      (hostId: string, method: string, params: unknown) => Promise<unknown>
    >(),
  getActiveHost: vi.fn(() => ({
    hostId: "host-landing",
    label: "Local",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  })),
}));

// Only a draft carrying `sandboxSetupFixFile` reaches the preparation, so every
// other case in this file never calls it.
const fixFileMocks = vi.hoisted(() => ({
  prepare: vi.fn<(...args: readonly unknown[]) => Promise<void>>(),
}));

vi.mock("@/hooks/sandbox-setup/use-setup-fix-file-preparation", () => ({
  useSetupFixFilePreparation: () => fixFileMocks.prepare,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => landingMocks.navigate,
  useRouter: () => ({ state: { location: { pathname: "/" } } }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => landingMocks.writePressBinding,
  useHostClient: () => {
    const createRequester = (
      readHostId: () => string,
      requests: Array<{ readonly hostId: string; readonly method: string }>,
    ) => {
      const requestFromClient = (
        method: string,
        payload: unknown,
      ): Promise<unknown> => {
        requests.push({ hostId: readHostId(), method });
        return landingMocks.request(method, payload);
      };
      return {
        request: requestFromClient,
        // Deadline lookup calls this. The signal is not applied here: a test
        // can still answer a create the deadline has already cancelled.
        requestWithSignal: (
          method: string,
          payload: unknown,
          _signal: AbortSignal | undefined,
        ): Promise<unknown> => requestFromClient(method, payload),
        requestWithSignalRequiringHostMethodVersion: (
          method: string,
          payload: unknown,
          _signal: AbortSignal | undefined,
          requiredHostMethodVersion: unknown,
        ): Promise<unknown> => {
          landingMocks.floorsRequested.push(requiredHostMethodVersion);
          return requestFromClient(method, payload);
        },
        requestWithOptions: (
          method: string,
          payload: unknown,
          options: {
            readonly idempotencyKey: string | null;
            readonly requiredHostMethodVersion: unknown;
          },
        ): Promise<unknown> => {
          landingMocks.dispatchOptions.push({ method, options });
          if (options.requiredHostMethodVersion !== null) {
            landingMocks.floorsRequested.push(
              options.requiredHostMethodVersion,
            );
          }
          return requestFromClient(method, payload);
        },
        getActiveHostId: readHostId,
        getActiveHost: () => {
          const hostId = readHostId();
          if (hostId === landingMocks.namedTargetHostId) {
            return landingMocks.namedTargetHost;
          }
          if (hostId === landingMocks.getActiveHostId()) {
            return landingMocks.getActiveHost();
          }
          return null;
        },
        onChange: () => () => undefined,
        getRequestContextUserId: landingMocks.getRequestContextUserId,
        createRequesterForHostId: (namedHostId: string) =>
          createRequester(() => namedHostId, landingMocks.namedRequests),
      };
    };
    return createRequester(
      landingMocks.getActiveHostId,
      landingMocks.ambientRequests,
    );
  },
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => ({
    // No requester for a named host: a factory landing's kind write finds no
    // client and offers its retry, rather than reaching a transport.
    hostClient: {
      getActiveHostId: landingMocks.getActiveHostId,
      createRequesterForHostId: () => null,
    },
    // The create stamps `sentFromHostId` from the directory's local host at
    // submit - see `landingMocks.getLocalHostId` for the default and the
    // sender-host-placement cases below for the assertions.
    directory: { getLocalHostId: landingMocks.getLocalHostId },
  }),
}));

/**
 * The composer's resolved placement. These tests exercise the
 * READY arm - `resolveLandingPlacement`'s own refusals have their own unit
 * suite - so the target names the same host the mocked client addresses.
 */
export function useTestPlacementTarget(): LandingPlacementTarget {
  return useTestPlacementTargetFor(undefined);
}

export function useNamedTestPlacementTarget(
  namedHostId: string,
): LandingPlacementTarget {
  return useTestPlacementTargetFor(namedHostId);
}

export function holdRecordingDraftBlobClient(
  args: Omit<AcquireDraftMirrorArgs, "client">,
): () => void {
  const recordRequest = (method: string, params: unknown): Promise<unknown> => {
    landingMocks.draftBlobRequests.push({
      hostId: args.hostId,
      method,
      params,
    });
    if (method === "drafts.list") {
      return Promise.resolve({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: null,
      });
    }
    return landingMocks.draftBlobRequest(args.hostId, method, params);
  };
  const request = recordRequest as HostRequester<HostRpcRegistry>["request"];
  const requestWithOptions = ((
    method: string,
    params: unknown,
    _options: unknown,
  ) =>
    recordRequest(
      method,
      params,
    )) as HostRequester<HostRpcRegistry>["requestWithOptions"];
  return holdDraftMirrorSession({
    ...args,
    client: withDraftTestRequestMethods({
      request,
      requestWithOptions,
    }) as never,
  });
}

function useTestPlacementTargetFor(
  namedHostId: string | undefined,
): LandingPlacementTarget {
  const ambientClient = useHostClient();
  return {
    resolvedHostId: namedHostId ?? ambientClient.getActiveHostId(),
    client:
      namedHostId === undefined
        ? ambientClient
        : ambientClient.createRequesterForHostId(namedHostId),
    hostLabel: "Local",
    isPinned: false,
    namedHostDead: landingMocks.namedHostDead,
  };
}

// `toast` is itself callable (a lost create answer toasts through it).
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

// Every other rejection settles immediately through `settleUnlandedLandingEpic`
// (a plain `Error` is not even `instanceof HostRpcError`, so it never reaches
// this seam) - only the ambiguous-drop/keyReuseConflict arm calls
// `pollEpicExistence`, and only the by-hash cases below drive that arm.
// `createOutcomeIsDecidable` stays REAL (via `importOriginal`) so a case that
// exercises it is pinning the actual classifier, not a stub of it.
const pollMocks = vi.hoisted(() => ({
  useRealPoll: false,
  onRealPoll: null as null | (() => void),
  pollEpicExistence:
    vi.fn<(input: unknown) => Promise<"exists" | "absent" | "unknown">>(),
}));
vi.mock("@/lib/epics/epic-existence-poll", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/epics/epic-existence-poll")>();
  return {
    ...actual,
    pollEpicExistence: (
      input: Parameters<typeof actual.pollEpicExistence>[0],
    ) => {
      if (!pollMocks.useRealPoll) return pollMocks.pollEpicExistence(input);
      pollMocks.onRealPoll?.();
      return actual.pollEpicExistence(input);
    },
  };
});

const imageStoreMocks = vi.hoisted(() => ({
  sessionImageBytes: vi.fn<(hash: string) => Uint8Array | null>(() => null),
  sessionObjectUrl: vi.fn<(hash: string) => string | null>(() => null),
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(() =>
    Promise.resolve(undefined),
  ),
  imageHashKeys: vi.fn<() => Promise<string[]>>(() => Promise.resolve([])),
  sessionHashKeys: vi.fn<() => ReadonlySet<string>>(() => new Set<string>()),
  deleteImageBytesUnchecked: vi.fn<() => Promise<void>>(() =>
    Promise.resolve(),
  ),
  releaseSession: vi.fn(),
  /** A recovery walk's verified write under its clear lifetime. */
  putAtHash: vi.fn<(hash: string, bytes: Uint8Array) => Promise<boolean>>(() =>
    Promise.resolve(true),
  ),
  // The partition is EMPTY AND ALREADY ENUMERATED, which is one stand-in, not
  // five: `imageHashKeys` answering `[]` is only coherent alongside a hydration
  // that has finished and a presence set that agrees with it.
  //
  // `landingImageSizesHydrated` answers `true` for that reason and not because
  // a case here depends on it - no assertion in this file moves when it is
  // flipped, which was checked. A from-scratch factory never runs the startup
  // pass, so `false` would not model "not yet measured"; it would model a
  // partition whose contents are unknown while `imageHashKeys` beside it claims
  // to know they are none, and `rootByteCost` prices those two answers very
  // differently.
  ensureMeasuredImageSizes: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  landingImageSizesHydrated: vi.fn<() => boolean>(() => true),
  measuredLandingImageSize: vi.fn<(hash: string) => number | null>(() => null),
  hasLandingImageBytes: vi.fn<(hash: string) => boolean>(() => false),
  flushReclaimCustody: vi.fn<() => Promise<number>>(() => Promise.resolve(0)),
  // Unreachable with an empty partition - the sweep only reclaims a hash it
  // enumerated - so this answers the one outcome that matches that emptiness
  // rather than pretending a delete happened.
  reclaimImageBytes: vi.fn<
    (hash: string, isRooted: () => boolean) => Promise<ImageReclaimOutcome>
  >(() => Promise.resolve("absent")),
}));

// Every export the module graph under test actually reads, not only the ones
// this file calls: `landing-image-gc` and `landing-image-budget` import from
// here too, and a from-scratch factory that omits one makes vitest warn and the
// importer read `undefined` at call time.
vi.mock("@/lib/composer/landing-image-store", () => ({
  landingImagePartition: () => landingMocks.imagePartition,
  onLandingImagesDeleted: vi.fn(),
  // The real digest: recovery verifies a fetched reply against the requested
  // hash before it consults the residency budget.
  sha256Hex: async (bytes: ImageBytes): Promise<string> => {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  },
  sessionImageBytes: imageStoreMocks.sessionImageBytes,
  sessionObjectUrl: imageStoreMocks.sessionObjectUrl,
  getImageBytes: imageStoreMocks.getImageBytes,
  imageHashKeys: imageStoreMocks.imageHashKeys,
  sessionHashKeys: imageStoreMocks.sessionHashKeys,
  writeHeldHashKeys: (): string[] => [],
  deleteImageBytesUnchecked: imageStoreMocks.deleteImageBytesUnchecked,
  releaseSession: imageStoreMocks.releaseSession,
  startImageRestore: () => ({
    putAtHash: imageStoreMocks.putAtHash,
    end: () => undefined,
  }),
  ensureMeasuredImageSizes: imageStoreMocks.ensureMeasuredImageSizes,
  landingImageSizesHydrated: imageStoreMocks.landingImageSizesHydrated,
  measuredLandingImageSize: imageStoreMocks.measuredLandingImageSize,
  hasLandingImageBytes: imageStoreMocks.hasLandingImageBytes,
  flushReclaimCustody: imageStoreMocks.flushReclaimCustody,
  reclaimImageBytes: imageStoreMocks.reclaimImageBytes,
}));

// A hash the composer is about to send is only ever a resident candidate when
// something names it as a live root - real drafts do this through
// `useLandingDraftStore`, which the full-budget send case below deliberately
// leaves empty so it can root the one hash under test directly instead.
export const composerLiveImageRoots = new Set<string>();
registerExtraImageRootSource({ hashes: () => [...composerLiveImageRoots] });

export const SUBMITTED_PROMPT = "Plan the host chat bootstrap";

// The recorded RPC payload is `unknown` at this boundary, so the folded chat's
// id is narrowed structurally rather than asserted through a cast.
export function foldedChatIdFromCreateEpicPayload(
  payload: unknown,
): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("chat" in payload)) return null;
  const chat = payload.chat;
  if (typeof chat !== "object" || chat === null) return null;
  if (!("chatId" in chat)) return null;
  const chatId = chat.chatId;
  return typeof chatId === "string" ? chatId : null;
}

// Same structural-narrowing shape as the chat-id reader above, for the
// epic's own id on the `epic.create` payload.
export function deferWorktreeProvisioningFromCreateEpicPayload(
  payload: unknown,
): boolean | "absent" {
  if (typeof payload !== "object" || payload === null) return "absent";
  if (!("chat" in payload)) return "absent";
  const chat = payload.chat;
  if (typeof chat !== "object" || chat === null) return "absent";
  if (!("deferWorktreeProvisioning" in chat)) return "absent";
  return chat.deferWorktreeProvisioning === true;
}

export function epicIdFromCreateEpicPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("epic" in payload)) return null;
  const epic = payload.epic;
  if (typeof epic !== "object" || epic === null) return null;
  if (!("id" in epic)) return null;
  const id = epic.id;
  return typeof id === "string" ? id : null;
}
export const WORKSPACE_PATH = "/tmp/traycer";
export const DRAFT_WORKSPACE_PATH = "/tmp/draft-workspace";
export const GLOBAL_WORKSPACE_PATH = "/tmp/global-workspace";
export const UNKNOWN_WORKSPACE_PATH = "/tmp/unknown-workspace";

export function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// Every workspace-folder / run-settings bucket in this suite is keyed by
// this host id, matching `landingMocks.getActiveHostId()`'s default return
// value - the same id `client.getActiveHostId()` resolves to via the mocked
// `@/lib/host` client.
export const TEST_HOST_ID = "host-landing";

export function setGlobalWorkspaceFolders(input: {
  readonly folders: ReadonlyArray<string>;
  readonly folderInfoByPath: Readonly<
    Record<
      string,
      {
        readonly path: string;
        readonly name: string;
        readonly repoIdentifier: { owner: string; repo: string } | null;
        readonly hostId: string | null;
      }
    >
  >;
  readonly primaryPath?: string | null;
}): void {
  useWorkspaceFoldersStore.setState({
    byHost: {
      [TEST_HOST_ID]: {
        folders: input.folders,
        folderInfoByPath: input.folderInfoByPath,
        primaryPath: input.primaryPath ?? null,
      },
    },
  });
}

export function setupLandingComposerActions(): void {
  beforeEach(() => {
    landingMocks.imagePartition = "default";
    landingMocks.writePressBinding = null;
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    window.localStorage.clear();
    // Creation is admitted for a session holding a cloud verdict; the
    // unverified admission has its own case below.
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-landing", userName: "U", email: "u@example.com" },
        { userId: "user-landing", username: "U" },
        [],
      );
    fixFileMocks.prepare.mockReset();
    landingMocks.request.mockReset();
    landingMocks.ambientRequests.length = 0;
    landingMocks.namedRequests.length = 0;
    landingMocks.namedTargetHostId = null;
    landingMocks.namedTargetHost = null;
    landingMocks.namedHostDead = false;
    landingMocks.navigate.mockReset();
    // Beside its siblings, for the same reason as the popover's recorder: this
    // one lives in the SAME object as the mocks reset here and was the single
    // member skipped, which is how a recorder drifts out of the reset
    // discipline the rest of the fixture already follows.
    //
    // No false pass was measured here, and the assertion this feeds is an
    // exact-array `toEqual`, which is already empty-refusing and already pins
    // the count - so unlike the popover's, that assertion needs no change.
    //
    // Its untreated hazard was still the mirror image of the popover's, and
    // runs in the direction execution does: an EARLIER sibling dispatching a
    // floored create leaves a record this case then reads, so its exact-array
    // `toEqual` sees two elements and reddens - a false FAILURE pointing at
    // innocent code, rather than the popover's false pass. (The same residue
    // the other way is this case contaminating a LATER sibling that grows its
    // own exact-array assertion.) A later case cannot reach back and change an
    // assertion that has already run; only what precedes it can.
    landingMocks.floorsRequested.length = 0;
    // Same residue risk as `floorsRequested` just above: an earlier test's
    // `drafts.putBlob` dispatch would otherwise still be sitting here when a
    // later by-hash case asserts "no putBlob went out", reading as a false
    // failure that has nothing to do with that later case's own behavior.
    landingMocks.dispatchOptions.length = 0;
    landingMocks.draftBlobRequests.length = 0;
    landingMocks.draftBlobRequest.mockReset();
    landingMocks.draftBlobRequest.mockResolvedValue({ ok: false });
    landingMocks.request.mockResolvedValue({ roomInfo: null });
    landingMocks.getActiveHostId.mockReset();
    landingMocks.getActiveHostId.mockReturnValue("host-landing");
    landingMocks.getLocalHostId.mockReset();
    landingMocks.getLocalHostId.mockReturnValue("host-local-typing");
    landingMocks.getActiveHost.mockReset();
    landingMocks.getActiveHost.mockReturnValue({
      hostId: "host-landing",
      label: "Local",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    });
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.info).mockClear();
    imageStoreMocks.sessionImageBytes.mockReset();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.sessionObjectUrl.mockReset();
    imageStoreMocks.sessionObjectUrl.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockReset();
    imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
    pollMocks.pollEpicExistence.mockReset();
    pollMocks.pollEpicExistence.mockResolvedValue("unknown");
    pollMocks.useRealPoll = false;
    pollMocks.onRealPoll = null;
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
    // Pre-created drafts read the real composer host snapshot. Match the
    // mocked client's host so they inherit the workspace/settings fixtures.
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
    landingMocks.writePressBinding = null;
    setSystemTabModalApi(null);
    __resetTabNavigationControllerForTesting();
    draftRuntimeRegistry.resetForTesting();
    cleanup();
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
  });
}

export function queryClientWrapper(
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

export function hostRuntimeWrapper(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
): (props: { readonly children: ReactNode }) => ReactNode {
  return function HostRuntimeWrapper(props: { readonly children: ReactNode }) {
    return (
      <HostRuntimeContext.Provider value={binding}>
        {props.children}
      </HostRuntimeContext.Provider>
    );
  };
}

export function defaultToolbar() {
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
    historyOverride: undefined,
  };
}

export function editorHandleForPrompt(
  prompt: string,
): ComposerPromptEditorHandle {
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
    changeAttachments: () => undefined,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

export function jsonContentForPrompt(prompt: string): JsonContent {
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

// A hash-only image draft (an `imageAttachment` node carrying a `hash`, never
// `b64content`) plus a line of text — the shape the live landing editor produces.
export function createdEpicIdFromRequests(): string {
  const call = landingMocks.request.mock.calls.find(
    (entry) => entry[0] === "epic.create",
  );
  const epicId =
    call === undefined ? null : epicIdFromCreateEpicPayload(call[1]);
  if (epicId === null) throw new Error("no epic.create request was sent");
  return epicId;
}

export { landingMocks, fixFileMocks, pollMocks, imageStoreMocks };
