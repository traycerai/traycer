import { LEGACY_READY_SETTINGS } from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  bindAccountPreferences,
  boundAccountPreferences,
  captureStagedHandoffLifetime,
  accountWriteLifetimeCurrent,
} from "@/lib/persist/preference-storage";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useWritePress, writePressEnded } from "@/hooks/use-write-press";
import type {
  AuthService,
  LocalCredentialRemovalFact,
} from "@/lib/auth/auth-service";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { SandboxVerbOutcome } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import type { SandboxLifecycleVerb } from "@traycer/protocol/host/sandbox-control";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { appLogger } from "@/lib/logger";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { useEffect } from "react";
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
  useMutation,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_RESUME_SLOT_UNAVAILABLE,
  SANDBOX_START_SLOT_UNAVAILABLE,
  type SandboxCatalogue,
  type SandboxCatalogueReadinessRequest,
  type SandboxCreateRequest,
  type SandboxSummary,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import {
  useSetupAfter,
  recordSetupRead,
  nextListRead,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import { useSandboxSettingsStatus } from "@/hooks/sandboxes/use-sandbox-settings-status";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import type {
  SandboxCancelWakeFetchResult,
  SandboxCreateFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxCatalogueFetchResult,
  SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { TerminalLaunchTarget } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import {
  openLandingStagedTerminal,
  startStagedTerminal,
  useStagedSandboxHandoff,
  useStagedSandboxRunner,
  useStagedSandboxSend,
  stagedSandboxFallbackName,
  type StagedResubmit,
  type StagedRetryAuthority,
  type StagedSandboxRunner,
  type StagedSandboxSend,
} from "@/components/composer/use-staged-sandbox-send";
import {
  ownerGoneOnUnmount,
  preparingDraft,
  readStagedSandbox,
  stagedSandboxLineage,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandboxFailure,
  type StagedSandboxStep,
} from "@/stores/composer/staged-sandbox-store";
import type {
  StagedRunRequest,
  StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { autoSizingCatalogue } from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";
import {
  landingDraftOwnSurfaceKey,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import {
  notEnoughCreditsLine,
  stoppedSandboxLine,
} from "@/lib/sandboxes/sandbox-strings";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { sendStartPage } from "@/lib/sandboxes/__tests__/start-page-send.fixture";
import { followStartPageOpenings } from "@/lib/sandboxes/start-page-opening";
import {
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  clearOpeningSends,
  readStartPageOpening,
} from "@/stores/sandboxes/opening-send-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

const mocks = vi.hoisted(() => ({
  runVerb: vi.fn<(verb: SandboxLifecycleVerb) => Promise<SandboxVerbOutcome>>(),
  /** The named host's environment.status answer, as its client throws or returns it. */
  environmentStatus: vi.fn<() => Promise<unknown>>(),
  /** The viewer and the catalogue the setup line's facts are read from. */
  user: null as AuthenticatedUser | null,
  catalogue: null as SandboxCatalogue | null,
  runStagedSandbox: vi.fn<
    (
      surfaceKey: string,
      fresh: boolean,
      request: StagedRunRequest,
      deps: StagedSandboxRunDeps,
    ) => Promise<void>
  >(() => Promise.resolve()),
  /** The control plane's create, for the cases that run phase 1 for real. */
  createSandbox:
    vi.fn<
      (request: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
    >(),
  /** The control plane's catalogue, read by the run's preflight and the setup line's readiness. */
  getSandboxCatalogue:
    vi.fn<
      (
        context: SandboxCatalogueReadinessRequest | null,
      ) => Promise<SandboxCatalogueFetchResult>
    >(),
  /** The control plane's sandbox list, read while a create settles. */
  listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
  /** The sandbox list rows the setup line prices a resting sandbox from. */
  setupAnswer: null as { sandboxes: SandboxSummary[] } | null,
  sandboxes: null as SandboxSummary[] | null,
  /** When the listed rows answered; `0` is an answer older than any verb. */
  sandboxesAt: 0,
  /** The account's host directory, which names the new host once it dials. */
  findById: vi.fn<(hostId: string) => HostDirectoryEntry | null>(),
  repairHostIds: [] as string[],
  retrySupported: true,
  /** Whether this client may cancel a sandbox's wait for room. */
  capacityWaitSupported: false,
  /** What reached the control plane's cancel-wake route, in order. */
  cancelSandboxWake: vi.fn<
    (
      sandboxId: string,
      operationId: string,
    ) => Promise<SandboxCancelWakeFetchResult>
  >(() => Promise.resolve({ kind: "ok" })),
  legacySupported: false,
  legacyHostIds: [] as string[],
  legacyMutate: vi.fn(),
  repairMutate: vi.fn(
    (
      _variables: object,
      options: {
        readonly onSuccess: (outcome: {
          readonly guestConfigured: boolean;
          readonly settingsApplied: boolean;
        }) => void;
      },
    ) => {
      options.onSuccess({ guestConfigured: true, settingsApplied: true });
    },
  ),
  startSandboxWake: vi.fn<
    (
      client: QueryClient,
      binding: unknown,
      hostId: string,
      gesture: SandboxVerbGesture | null,
    ) => Promise<SandboxWakeOutcome | null>
  >(() => Promise.resolve({ kind: "failed", detail: "Test wake stopped" })),
}));

vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => statusHostClient,
}));
const statusHostClient = vi.hoisted(() => {
  const request = (method: string) =>
    method === "environment.status"
      ? mocks.environmentStatus()
      : Promise.reject(new Error(`unexpected ${method}`));
  return {
    getActiveHostId: () => NEW_HOST,
    getActiveHost: () => mocks.findById(NEW_HOST),
    getRequestContextUserId: () => "user-1",
    request,
    requestWithSignal: request,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => statusHostClient,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === NEW_HOST ? mocks.findById(hostId) : null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => "user-1",
}));
vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: () => ({ data: undefined }),
}));
vi.mock("@/lib/sandboxes/staged-sandbox-run", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >()),
  runStagedSandbox: mocks.runStagedSandbox,
}));
vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  startSandboxWake: mocks.startSandboxWake,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfigurationOnHost: (hostId: string) => {
      mocks.repairHostIds.push(hostId);
      return { mutate: mocks.repairMutate };
    },
    useSandboxRetryApplyingSupported: () => mocks.retrySupported,
    useSandboxGuestSetupRepairSupported: () => mocks.legacySupported,
    useSandboxRepairGuestSetupOnHost: (hostId: string) => {
      mocks.legacyHostIds.push(hostId);
      return { mutate: mocks.legacyMutate };
    },
    useSandboxSettingsOperation: () => null,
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
// One binding for every render, as the real host keeps: the sandbox list's
// query key carries its auth object.
const hostBinding = vi.hoisted(() => {
  const stagedAuth = {
    getAccountGeneration: () => 0,
    createSandbox: mocks.createSandbox,
    listSandboxes: mocks.listSandboxes,
    getSandboxCatalogue: mocks.getSandboxCatalogue,
    getTeamEnvironment: () =>
      Promise.reject(new Error("Unexpected team environment request")),
    runSandboxVerb: () =>
      Promise.reject(new Error("Unexpected sandbox lifecycle request")),
  } satisfies StagedSandboxRunDeps["auth"];
  return {
    auth: {
      ...stagedAuth,
      chosenSignIn: (): ChosenSignIn => ({
        identityGeneration: 0,
        accountGeneration: 0,
        sessionFamily: null,
        userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      }),
      signInCurrent: (chosen: ChosenSignIn): boolean =>
        chosen.identityGeneration === 0 && chosen.accountGeneration === 0,
      supportsCapacityWait: (): boolean => mocks.capacityWaitSupported,
      cancelSandboxWake: mocks.cancelSandboxWake,
    },
    directory: { refresh: () => Promise.resolve(), findById: mocks.findById },
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => hostBinding,
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: mocks.user }),
}));
// The real query options stay, so the run's preflight and the setup line's
// readiness read the catalogue through the fake control plane above.
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
    >()),
    useSandboxCatalogue: () => ({ data: mocks.catalogue }),
  }),
);
// The list the setup line prices a resting sandbox from: the real query unless
// a case names the rows, so the cases that run a create keep the reads it makes.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...actual,
    useSandboxList: (...args: Parameters<typeof actual.useSandboxList>) =>
      mocks.sandboxes === null
        ? actual.useSandboxList(...args)
        : {
            data: mocks.setupAnswer ?? { sandboxes: mocks.sandboxes },
            dataUpdatedAt: mocks.sandboxesAt,
          },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: (target: string | { readonly id: string }) =>
    useMutation({
      mutationKey: sandboxMutationKeys.verb(
        typeof target === "string" ? target : target.id,
      ),
      mutationFn: mocks.runVerb,
      onMutate: () => ({
        userId: useAuthStore.getState().contextMetadata?.userId ?? null,
      }),
    }),
}));
vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
  useBillingUrlOf: () => () => "https://example.test/billing",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

/** A listed 1 vCPU · 1 GB rung at $0.12 an hour under the staged 2 vCPU · 4 GB. */
const LADDER: SandboxCatalogue = {
  providers: [
    {
      provider: "firecracker",
      os: ["linux"],
      shape: {
        cpuMin: 1,
        cpuMax: 16,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 65536,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 102400,
        diskDefaultMb: 20480,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      shapes: [
        { cpus: 1, memoryMb: 1024, diskMb: 10_240, default: false },
        { cpus: 2, memoryMb: 4096, diskMb: 20_480, default: true },
      ],
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: {
            awakeMc: 120,
            suspendedMc: 4,
            stoppedMc: 2,
          },
          pricing: null,
        },
      ],
    },
  ],
};

const SURFACE = "tab:epic-1";
const NEW_HOST = "sbx-host";

// A stable callback, as the surfaces pass one.
const noPrepare = (): void => undefined;

function stageCreated(
  step: StagedSandboxStep,
  failure: StagedSandboxFailure | null,
): void {
  stageCreatedOn(SURFACE, step, failure);
}

function stageCreatedOn(
  surface: string,
  step: StagedSandboxStep,
  failure: StagedSandboxFailure | null,
): void {
  const store = useStagedSandboxStore.getState();
  store.stage(surface, {
    kind: "new",
    configuration: { kind: "personal" },
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    },
    name: "api-refactor",
    wakeString: null,
  });
  store.begin(surface, false, Date.now(), false);
  store.report(surface, {
    createdSandboxId: "sbx-1",
    createdHostId: NEW_HOST,
    step,
    stepAt: Date.now(),
    failure,
  });
}

/**
 * A settings failure is reported only after the run's own read saw the new
 * row awake, and that read fills the list every surface reads.
 */
function listCreatedAwake(): void {
  mocks.sandboxes = [
    sandboxSummaryFixture({ id: "sbx-1", hostId: NEW_HOST, state: "awake" }),
  ];
}

/** A create the server refused before making anything. */
function stageRefused(failure: StagedSandboxFailure): void {
  stageCreated("creating", failure);
  useStagedSandboxStore.getState().report(SURFACE, {
    createdSandboxId: null,
    createdHostId: null,
  });
}

/** A resume of the existing sandbox `sbx-1`. */
function stageExisting(): void {
  stageCreated("booting", null);
  useStagedSandboxStore.getState().stage(SURFACE, {
    kind: "existing",
    hostId: NEW_HOST,
    sandboxId: "sbx-1",
    name: "api-refactor",
    configuration: { kind: "personal" },
    verb: "resume",
  });
  useStagedSandboxStore.getState().begin(SURFACE, false, Date.now(), false);
}

function Harness(props: {
  readonly surfaceKey: string;
  readonly openTerminal: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void;
}) {
  const send = useStagedSandboxSend({
    surfaceKey: props.surfaceKey,
    terminal: { epicId: "epic-1", open: props.openTerminal },
    taskId: "epic-1",
    ownerId: null,
    claimsSend: false,
    chooseAnotherHostLabel: "Use This computer",
    onChooseModel: undefined,
  });
  const runner = useStagedSandboxRunner();
  useEffect(() => {
    latestSend = send;
  }, [send]);
  useEffect(() => {
    latestRunner = runner;
  }, [runner]);
  return <>{send.line}</>;
}

let latestSend: StagedSandboxSend | null = null;
let latestRunner: StagedSandboxRunner | null = null;

function mount(
  openTerminal: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void,
): void {
  mountOn(SURFACE, openTerminal);
}

function mountOn(
  surfaceKey: string,
  openTerminal: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void,
): void {
  mountWith(new QueryClient(), surfaceKey, openTerminal);
}

function mountWith(
  client: QueryClient,
  surfaceKey: string,
  openTerminal: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void,
): void {
  render(
    <QueryClientProvider client={client}>
      <Harness surfaceKey={surfaceKey} openTerminal={openTerminal} />
    </QueryClientProvider>,
  );
}

function unsupportedEnvironmentStatus(): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "Unsupported.",
    requestId: "request-1",
    method: "environment.status",
    fatalDetails: null,
  });
}

beforeEach(() => {
  clearSandboxPageRequest();
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  useSetupAfter.setState(new Map(), true);
  mocks.runVerb.mockReset();
  mocks.runVerb.mockResolvedValue({ kind: "settled", state: "stopped" });
  // The host named by the run answers environment.status as an older build does.
  mocks.environmentStatus.mockReset();
  mocks.environmentStatus.mockRejectedValue(unsupportedEnvironmentStatus());
  // The new host is a known older build with no environment.status; an unrecorded
  // manifest would hold a real staged run's handoff.
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(NEW_HOST, {
    "epic.createChat": { major: 1, minor: 2 },
  });
  mocks.user = null;
  mocks.catalogue = null;
  mocks.setupAnswer = null;
  mocks.sandboxes = null;
  mocks.sandboxesAt = 0;
  localStorage.clear();
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  mocks.runStagedSandbox.mockReset();
  mocks.runStagedSandbox.mockImplementation(() => Promise.resolve());
  mocks.createSandbox.mockReset();
  mocks.listSandboxes.mockReset();
  // The control plane serves this file's ladder whenever a case names no
  // catalogue of its own, so the run's preflight reads a catalogue and goes on.
  mocks.getSandboxCatalogue.mockReset();
  mocks.getSandboxCatalogue.mockImplementation(() =>
    Promise.resolve({ kind: "ok", catalogue: mocks.catalogue ?? LADDER }),
  );
  mocks.findById.mockReset();
  mocks.repairMutate.mockClear();
  mocks.repairHostIds.length = 0;
  mocks.retrySupported = true;
  mocks.capacityWaitSupported = false;
  mocks.cancelSandboxWake.mockReset();
  mocks.cancelSandboxWake.mockResolvedValue({ kind: "ok" });
  mocks.legacySupported = false;
  mocks.legacyHostIds.length = 0;
  mocks.legacyMutate.mockReset();
  mocks.startSandboxWake.mockReset();
  mocks.startSandboxWake.mockResolvedValue({
    kind: "failed",
    detail: "Test wake stopped",
  });
});

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  vi.useRealTimers();
  latestSend = null;
  latestRunner = null;
});

describe("useStagedSandboxSend's setup line", () => {
  it("opens a folderless terminal on the new host while the sandbox starts", () => {
    stageCreated("booting", null);
    const openTerminal =
      vi.fn<
        (
          target: TerminalLaunchTarget,
          provenance: NestedFocusProvenance,
        ) => void
      >();
    mount(openTerminal);

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    expect(
      screen.getByTestId("sandbox-setup-step-booting").textContent,
    ).toContain("Starting sandbox");
    fireEvent.click(screen.getByTestId("sandbox-setup-booting-open-terminal"));

    expect(openTerminal).toHaveBeenCalledWith(
      { hostId: NEW_HOST, cwd: "/home/sandbox" },
      "user",
    );
  });

  it("repairs the settings on the new host, then resumes the wait", () => {
    listCreatedAwake();
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    mount(vi.fn());

    fireEvent.click(screen.getByTestId("sandbox-setup-retry-applying"));

    expect(mocks.repairHostIds).toContain(NEW_HOST);
    expect(mocks.repairMutate).toHaveBeenCalledTimes(1);
    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      false,
      expect.objectContaining({ taskId: "epic-1" }),
      expect.any(Object),
    );
  });

  describe("the run's settings read", () => {
    function runDeps(): StagedSandboxRunDeps {
      listCreatedAwake();
      stageCreated("applying", { kind: "settings", code: "SBX-0520" });
      mount(vi.fn());
      fireEvent.click(screen.getByTestId("sandbox-setup-retry-applying"));
      const deps = mocks.runStagedSandbox.mock.calls.at(0)?.[3];
      if (deps === undefined) throw new Error("no run started");
      return deps;
    }

    it("never releases the send on a network failure, even with the method absent from a stale manifest", async () => {
      const deps = runDeps();
      mocks.environmentStatus.mockRejectedValue(new Error("socket closed"));

      expect(await deps.readSettings(NEW_HOST)).toBeNull();
    });

    it("does not join a status read begun on the normal key before the wake", async () => {
      const deps = runDeps();
      let releaseOld: (value: string) => void = () => undefined;
      const old = new Promise<string>((resolve) => {
        releaseOld = resolve;
      });
      const oldRead = deps.queryClient.fetchQuery({
        queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
          NEW_HOST,
          "environment.status",
          {},
        ),
        queryFn: () => old,
        staleTime: 0,
      });
      mocks.environmentStatus.mockClear();
      mocks.environmentStatus.mockRejectedValue(unsupportedEnvironmentStatus());

      // The held pre-wake read does not answer for this wake's.
      expect(await deps.readSettings(NEW_HOST)).toBe("unsupported");
      expect(mocks.environmentStatus).toHaveBeenCalledTimes(1);

      releaseOld("old");
      await oldRead;
    });

    it("reads a typed unsupported-method answer as an older host, and a fresh read each time", async () => {
      const deps = runDeps();

      expect(await deps.readSettings(NEW_HOST)).toBe("unsupported");
      expect(await deps.readSettings(NEW_HOST)).toBe("unsupported");
      expect(mocks.environmentStatus).toHaveBeenCalledTimes(2);
    });

    it.each([
      "in flight",
      "answered",
      "other environment",
      "reconnected",
      "superseded",
    ] as const)(
      "shares only the exact post-wake receipt with the mounted consumer (%s)",
      async (mode) => {
        const previousAuth = useAuthStore.getState();
        onTestFinished(() => useAuthStore.setState(previousAuth, true));
        useAuthStore.setState({
          contextMetadata: { userId: "user-1", username: "user-1" },
        });
        const deps = runDeps();
        const entry = sandboxHostEntry(NEW_HOST, null);
        const sandbox = sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: "awake",
          guestConfigured: true,
          phase: "ready",
          lastTransitionAt: 7,
          environmentId: "env-personal",
        });
        mocks.findById.mockImplementation((hostId) =>
          hostId === NEW_HOST ? entry : null,
        );
        observeSandboxSetup([entry], new Set());
        recordSetupRead([sandbox], nextListRead());

        const asked = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<unknown>();
        mocks.environmentStatus.mockImplementation(() => {
          asked.resolve(undefined);
          return answer.promise;
        });
        const runnerRead = deps.readSettings(NEW_HOST);
        await asked.promise;

        if (mode === "answered") {
          answer.resolve(LEGACY_READY_SETTINGS);
          await runnerRead;
        }
        if (mode === "reconnected") {
          observeSandboxSetup(
            [{ ...entry, websocketUrl: "wss://relay-e2.invalid/attach" }],
            new Set(),
          );
          observeSandboxSetup([entry], new Set());
        }
        if (mode === "superseded") {
          await deps.queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(NEW_HOST, "environment.status"),
            refetchType: "none",
          });
        }
        const observed =
          mode === "other environment"
            ? { ...sandbox, environmentId: "env-team" }
            : sandbox;
        const mounted = renderHook(
          () => useSandboxSettingsStatus(observed, true),
          {
            wrapper: ({ children }) => (
              <QueryClientProvider client={deps.queryClient}>
                {children}
              </QueryClientProvider>
            ),
          },
        );
        await act(async () => {
          answer.resolve(LEGACY_READY_SETTINGS);
          await runnerRead;
        });
        await waitFor(() => expect(mounted.result.current.ready).toBe(true));
        expect(mounted.result.current.readyNow()).toBe(true);
        expect(await runnerRead).toBe(
          mode === "reconnected" || mode === "superseded"
            ? null
            : LEGACY_READY_SETTINGS,
        );
        expect(mocks.environmentStatus).toHaveBeenCalledTimes(
          mode === "in flight" || mode === "answered" ? 1 : 2,
        );
      },
    );

    it.each(["E1 -> E2", "E1 -> E2 -> E1"] as const)(
      "discards an in-flight settings answer when host registration moves %s during the read",
      async (transition) => {
        const deps = runDeps();
        const entryE1 = sandboxHostEntry(NEW_HOST, null);
        const entryE2 = {
          ...entryE1,
          websocketUrl: "wss://relay-e2.invalid/attach",
        };
        let liveEntry = entryE1;
        mocks.findById.mockImplementation((hostId) =>
          hostId === NEW_HOST ? liveEntry : null,
        );
        mocks.environmentStatus.mockImplementationOnce(() => {
          if (transition === "E1 -> E2") {
            liveEntry = entryE2;
            observeSandboxSetup([entryE2], new Set());
          } else {
            observeSandboxSetup([entryE2], new Set());
            observeSandboxSetup([entryE1], new Set());
          }
          return Promise.reject(unsupportedEnvironmentStatus());
        });

        expect(await deps.readSettings(NEW_HOST)).toBeNull();
        expect(await deps.readSettings(NEW_HOST)).toBe("unsupported");
      },
    );
  });

  it("does not resume the wait when the guest is configured but the settings did not apply", () => {
    listCreatedAwake();
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    mocks.repairMutate.mockImplementationOnce((_variables, options) => {
      options.onSuccess({ guestConfigured: true, settingsApplied: false });
    });
    mount(vi.fn());

    fireEvent.click(screen.getByTestId("sandbox-setup-retry-applying"));

    expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
  });

  it("offers no Retry applying on a host that did not negotiate the combined retry", () => {
    mocks.retrySupported = false;
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    listCreatedAwake();
    mount(vi.fn());

    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
    expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();
  });

  describe("on a host that negotiated only the guest-only repair", () => {
    function mountLegacy(guestConfigured: boolean | null): void {
      mocks.retrySupported = false;
      mocks.legacySupported = true;
      mocks.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          guestConfigured,
        }),
      ];
      stageCreated("applying", { kind: "settings", code: "SBX-0520" });
      mount(vi.fn());
    }

    it("offers Repair setup for a guest that really failed, on that host, and never resumes the wait", () => {
      mountLegacy(false);

      expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
      fireEvent.click(screen.getByTestId("sandbox-setup-repair-setup"));

      expect(mocks.legacyHostIds).toContain(NEW_HOST);
      expect(mocks.legacyMutate).toHaveBeenCalledTimes(1);
      expect(mocks.repairMutate).not.toHaveBeenCalled();
      expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
    });

    it("hides stale guest repair while offline and preserves Stop", () => {
      observeSandboxSetup([offlineSandboxHost(NEW_HOST)], new Set());
      mountLegacy(false);
      expect(
        screen.getByTestId("sandbox-setup-line").textContent,
      ).not.toContain("didn't apply");
      expect(screen.queryByTestId("sandbox-setup-repair-setup")).toBeNull();
      expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
      expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();
    });

    it.each([
      ["a configured guest", true],
      ["an unknown guest", null],
    ])(
      "offers neither Repair setup nor Retry applying for %s",
      (_name, guestConfigured) => {
        mountLegacy(guestConfigured);

        expect(screen.queryByTestId("sandbox-setup-repair-setup")).toBeNull();
        expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
      },
    );

    it("offers no Repair setup when the failure is a settings stage but the summary is not loaded", () => {
      mocks.retrySupported = false;
      mocks.legacySupported = true;
      mocks.sandboxes = null;
      stageCreated("applying", { kind: "settings", code: "SBX-0520" });
      mount(vi.fn());

      expect(screen.queryByTestId("sandbox-setup-repair-setup")).toBeNull();
    });

    it("never offers Repair setup beside Retry applying on a host that negotiated the combined retry", () => {
      mocks.retrySupported = true;
      mocks.legacySupported = false;
      mocks.sandboxes = [
        sandboxSummaryFixture({ hostId: NEW_HOST, guestConfigured: false }),
      ];
      stageCreated("applying", { kind: "settings", code: "SBX-0520" });
      mount(vi.fn());

      expect(screen.getByTestId("sandbox-setup-retry-applying")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-setup-repair-setup")).toBeNull();
    });
  });

  it("starts nothing when another sandbox was picked while the repair ran", () => {
    listCreatedAwake();
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    let finishRepair: () => void = () => undefined;
    mocks.repairMutate.mockImplementationOnce((_variables, options) => {
      finishRepair = () =>
        options.onSuccess({ guestConfigured: true, settingsApplied: true });
    });
    mount(vi.fn());

    fireEvent.click(screen.getByTestId("sandbox-setup-retry-applying"));
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, {
        kind: "existing",
        hostId: "other-host",
        sandboxId: "sbx-2",
        name: "other",
        configuration: { kind: "personal" },
        verb: "resume",
      });
    });
    finishRepair();

    expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)?.phase).toBe("staged");
  });

  it("retries waking the already-created New sandbox without making a replacement", () => {
    stageCreated("booting", {
      kind: "failed",
      code: "wake",
      step: "booting",
    });
    mount(vi.fn());

    fireEvent.click(screen.getByTestId("sandbox-setup-retry"));

    expect(screen.queryByTestId("sandbox-setup-retry-creation")).toBeNull();
    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      false,
      expect.objectContaining({ taskId: "epic-1" }),
      expect.any(Object),
    );
  });

  it("keeps the staged sandbox and visible remedies when its standalone Stop fails", async () => {
    // Stop is offered once the sandbox is awake and booted.
    stageCreated("applying", null);
    listCreatedAwake();
    mocks.runVerb.mockRejectedValueOnce(new Error("Stop refused"));
    mount(vi.fn());
    fireEvent.click(screen.getByTestId("sandbox-setup-stop"));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain("Couldn't stop api-refactor");
    expect(
      within(failure).getByRole("button", { name: "Retry" }),
    ).toBeDefined();
    const details = within(failure).getByRole("button", { name: "Details" });
    expect(readStagedSandbox(SURFACE)).not.toBeNull();
    fireEvent.click(details);
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-1",
      created: null,
      returnTo: null,
    });
  });

  describe("Stop while a start or resume is under way", () => {
    it("says awake whenever setup offers Stop, through settings and delivery", () => {
      stageCreated("booting", null);
      listCreatedAwake();
      mount(vi.fn());
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      expect(
        screen.getByTestId("sandbox-setup-line-toggle").textContent,
      ).toContain("Starting sandbox");

      for (const step of ["applying", "delivering"] as const) {
        act(() => {
          useStagedSandboxStore.getState().report(SURFACE, {
            step,
            // The awake title also survives the taking-longer threshold.
            startedAt: Date.now() - 300_000,
          });
        });
        expect(screen.getByTestId("sandbox-setup-stop")).toBeDefined();
        const title = screen.getByTestId("sandbox-setup-line-toggle");
        expect(title.textContent).toContain("Sandbox awake");
        expect(title.textContent).not.toContain("Starting");
      }
    });

    it.each(["start", "resume"] as const)(
      "offers Stop again once a list answer newer than a pending %s reads the row awake",
      async (verb) => {
        stageCreated("applying", null);
        listCreatedAwake();
        const client = new QueryClient();
        const answer = Promise.withResolvers<void>();
        const view = render(
          <QueryClientProvider client={client}>
            <Harness surfaceKey={SURFACE} openTerminal={vi.fn()} />
          </QueryClientProvider>,
        );
        act(() => {
          void client
            .getMutationCache()
            .build(client, {
              mutationKey: sandboxMutationKeys.verb("sbx-1"),
              mutationFn: () => answer.promise,
              onMutate: () => ({
                userId: useAuthStore.getState().contextMetadata?.userId ?? null,
              }),
            })
            .execute(verb);
        });
        await waitFor(() => {
          expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
        });
        expect(
          screen.getByTestId("sandbox-setup-line-toggle").textContent,
        ).toContain("Starting sandbox");

        // The verb's reply is still out; a list answer after it reads awake.
        mocks.sandboxesAt = Date.now();
        view.rerender(
          <QueryClientProvider client={client}>
            <Harness surfaceKey={SURFACE} openTerminal={vi.fn()} />
          </QueryClientProvider>,
        );
        expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();
        expect(
          screen.getByTestId("sandbox-setup-line-toggle").textContent,
        ).toContain("Sandbox awake");

        await act(async () => {
          answer.resolve();
          await answer.promise;
        });
      },
    );

    it.each(["stopped", "suspended"] as const)(
      "offers no Stop while the wake runs over a cached %s row",
      (state) => {
        const store = useStagedSandboxStore.getState();
        store.stage(SURFACE, {
          kind: "existing",
          configuration: { kind: "personal" },
          hostId: NEW_HOST,
          sandboxId: "sbx-1",
          name: "api-refactor",
          verb: state === "stopped" ? "start" : "resume",
        });
        store.begin(SURFACE, false, Date.now(), false);
        // What the runner publishes before it awaits the wake.
        store.report(SURFACE, {
          createdSandboxId: "sbx-1",
          createdHostId: NEW_HOST,
          step: "booting",
          stepAt: Date.now(),
          failure: null,
        });
        mocks.sandboxes = [
          sandboxSummaryFixture({ id: "sbx-1", hostId: NEW_HOST, state }),
        ];
        mount(vi.fn());

        expect(screen.getByTestId("sandbox-setup-line")).toBeTruthy();
        expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      },
    );

    it("offers no Stop on an awake row while a Start for it is pending", async () => {
      stageCreated("applying", null);
      listCreatedAwake();
      const client = new QueryClient();
      render(
        <QueryClientProvider client={client}>
          <Harness surfaceKey={SURFACE} openTerminal={vi.fn()} />
        </QueryClientProvider>,
      );
      expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();

      act(() => {
        void client
          .getMutationCache()
          .build(client, {
            mutationKey: sandboxMutationKeys.verb("sbx-1"),
            mutationFn: () => new Promise<never>(() => undefined),
            onMutate: () => ({
              userId: useAuthStore.getState().contextMetadata?.userId ?? null,
            }),
          })
          .execute("start");
      });

      await waitFor(() => {
        expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      });
    });
  });

  it("names the sandbox the send creates and counts as a stopwatch", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "sandbox-ab12",
      wakeString: null,
    });
    mount(vi.fn());

    act(() => {
      latestSend?.intercept(null);
      store.begin(SURFACE, false, Date.now() - 8_000, false);
    });

    expect(
      screen.getByTestId("sandbox-setup-line-toggle").textContent,
    ).toContain("Starting sandbox·sandbox-ab12·0:08");
  });

  it("starts each send under its own idempotency key", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    mount(vi.fn());

    act(() => {
      latestSend?.intercept(null);
    });

    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      true,
      expect.objectContaining({ taskId: "epic-1" }),
      expect.any(Object),
    );
  });
});

describe("useStagedSandboxSend's line after a refusal", () => {
  describe("for credits, from the viewer's balance and the catalogue's smallest shape", () => {
    function viewerWithCredits(totalPlanCredits: number): AuthenticatedUser {
      return userWith(
        userSubscription({
          totalPlanCredits,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );
    }

    function refusalButtons(): string[] {
      return within(screen.getByTestId("sandbox-refusal-line"))
        .getAllByRole("button")
        .map((button) => button.textContent);
    }

    it("offers Add credits, host choice and Cancel at a zero balance", () => {
      mocks.catalogue = LADDER;
      mocks.user = viewerWithCredits(0);
      stageRefused({ kind: "credits", shortfallMc: 120 });
      mount(vi.fn());

      expect(refusalButtons()).toEqual([
        "Add credits ↗",
        "Use This computer",
        "Cancel the message",
      ]);
    });

    it("adds Choose a smaller shape when the balance covers the smallest shape's hour", () => {
      mocks.catalogue = LADDER;
      // $0.20: under the staged shape's hour of credits, over the smallest's $0.12.
      mocks.user = viewerWithCredits(0.2);
      stageRefused({ kind: "credits", shortfallMc: 100 });
      mount(vi.fn());

      expect(refusalButtons()).toEqual([
        "Add credits ↗",
        "Choose a smaller shape",
        "Use This computer",
        "Cancel the message",
      ]);
    });

    it("hides Choose a smaller shape on a 2/4 start with a nondefault disk", () => {
      mocks.catalogue = autoSizingCatalogue();
      mocks.user = viewerWithCredits(0.2);
      stageRefused({ kind: "credits", shortfallMc: 100 });
      const current = readStagedSandbox(SURFACE);
      if (current === null || current.target.kind !== "new") {
        throw new Error("Expected the refused new stage");
      }
      useStagedSandboxStore.getState().setTarget(SURFACE, {
        ...current.target,
        shape: { ...current.target.shape, diskMb: 30_720 },
      });
      mount(vi.fn());

      expect(refusalButtons()).toEqual([
        "Add credits ↗",
        "Use This computer",
        "Cancel the message",
      ]);
    });

    it("offers Choose a smaller shape on a 4/8 start when the balance covers 2/4", () => {
      mocks.catalogue = autoSizingCatalogue();
      mocks.user = viewerWithCredits(0.2);
      stageRefused({ kind: "credits", shortfallMc: 100 });
      const current = readStagedSandbox(SURFACE);
      if (current === null || current.target.kind !== "new") {
        throw new Error("Expected the refused new stage");
      }
      useStagedSandboxStore.getState().setTarget(SURFACE, {
        ...current.target,
        shape: {
          ...current.target.shape,
          cpus: 4,
          memoryMb: 8_192,
          diskMb: 51_200,
        },
      });
      mount(vi.fn());

      expect(refusalButtons()).toEqual([
        "Add credits ↗",
        "Choose a smaller shape",
        "Use This computer",
        "Cancel the message",
      ]);
    });
  });

  it("keeps an unknown credit source generic on a team staged refusal", () => {
    stageRefused({ kind: "credits", creditSource: null, shortfallMc: null });
    const current = readStagedSandbox(SURFACE);
    if (current === null) throw new Error("Expected the refused stage");
    useStagedSandboxStore.setState({
      bySurface: {
        [SURFACE]: {
          ...current,
          target: {
            ...current.target,
            configuration: { kind: "team", teamId: "team-1", teamName: "Acme" },
          },
        },
      },
    });
    mount(vi.fn());
    expect(screen.getByTestId("sandbox-refusal-line").textContent).toContain(
      "Not enough credits to start this sandbox for an hour.",
    );
    expect(
      screen.getByTestId("sandbox-refusal-line").textContent,
    ).not.toContain("allowance");
  });

  it("retries a create whose answer never came under its own key", () => {
    stageRefused({ kind: "unverified" });
    mount(vi.fn());

    fireEvent.click(screen.getByTestId("sandbox-refusal-retry"));

    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      false,
      expect.any(Object),
      expect.any(Object),
    );
  });

  it("names no amount when the refusal named no shortfall", () => {
    stageRefused({ kind: "credits", shortfallMc: null });
    mount(vi.fn());

    const line = screen.getByTestId("sandbox-refusal-line").textContent;
    expect(line).toContain(notEnoughCreditsLine(null));
    expect(line).not.toContain("$0.00");
  });
});

/** A failed line makes no claim about what was or wasn't charged. */
function expectNoFailureCostSentence(text: string): void {
  expect(text).not.toMatch(/you pay while it is awake/i);
  expect(text).not.toContain("Nothing was charged");
  expect(text).not.toContain("Nothing was billed");
}

describe("useStagedSandboxSend's setup line", () => {
  /** The detail as it stands: open already while taking longer or failed. */
  function shownDetail(): string {
    return screen.getByTestId("sandbox-setup-line-detail").textContent;
  }

  it("leaves the hourly quote out of the expanded steps", () => {
    stageCreated("booting", null);
    mount(vi.fn());
    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    expect(shownDetail()).not.toContain("an hour while awake");
  });

  it("says you pay while it is awake once the resume is ticked, in the taking-longer line", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    stageExisting();
    useStagedSandboxStore.getState().report(SURFACE, {
      startedAt: Date.now() - 200_000,
      step: "delivering",
      stepAt: Date.now() - 156_500,
    });
    mount(vi.fn());

    expect(shownDetail()).toContain(
      "Last step: Delivering your message, reported 2:36 ago · your message waits · you pay while it is awake",
    );
  });

  it("still says nothing is billed until it is awake while the wake has not happened", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    stageExisting();
    useStagedSandboxStore.getState().report(SURFACE, {
      startedAt: Date.now() - 200_000,
      step: "booting",
      stepAt: Date.now() - 156_500,
    });
    mount(vi.fn());

    const text = shownDetail();
    expect(text).toContain(
      "Last step: Resuming, reported 2:36 ago · your message waits · nothing is billed until it is awake",
    );
    expect(text).not.toContain("you pay while it is awake");
  });

  it("shows the confirmed capacity wait for a staged sandbox", () => {
    stageExisting();
    mocks.sandboxes = [
      sandboxSummaryFixture({
        id: "sbx-1",
        hostId: NEW_HOST,
        state: "resuming",
        capacityWait: {
          operationId: "550e8400-e29b-41d4-a716-446655440000",
          since: Date.now() - 240_000,
        },
        wakeOperationId: "550e8400-e29b-41d4-a716-446655440000",
        capacityWaitSupported: true,
      }),
    ];
    mount(vi.fn());

    expect(screen.getByText("Waiting for room")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Cancel and keep the draft" }),
    ).toBeDefined();
  });

  it.each(["applying", "delivering"] as const)(
    "says no cost sentence at all when the sandbox failed at %s",
    (step) => {
      stageExisting();
      useStagedSandboxStore.getState().report(SURFACE, {
        step,
        stepAt: Date.now(),
        failure: { kind: "failed", code: "PROVIDER_CREATE_FAILED", step },
      });
      mount(vi.fn());

      expectNoFailureCostSentence(shownDetail());
    },
  );

  it("says no cost sentence for a resume that failed before it woke", () => {
    stageExisting();
    useStagedSandboxStore.getState().report(SURFACE, {
      failure: {
        kind: "failed",
        code: "PROVIDER_CREATE_FAILED",
        step: "booting",
      },
    });
    mount(vi.fn());

    expectNoFailureCostSentence(shownDetail());
  });

  it("says exactly that the message is still pending, and no cost, for a create that failed before it woke", () => {
    stageCreated("creating", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "creating",
    });
    mount(vi.fn());

    const text = shownDetail();
    expect(text).toContain("Your message is still pending.");
    expectNoFailureCostSentence(text);
  });

  it("never prints the id of a region the catalogue does not list in the shape refusal", () => {
    mocks.catalogue = LADDER;
    stageCreated("creating", { kind: "shape" });
    useStagedSandboxStore.getState().setTarget(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "mars-central-9",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "api-refactor",
      wakeString: null,
    });
    mount(vi.fn());

    const line = screen.getByTestId("sandbox-refusal-line").textContent;
    expect(line).toContain("This region doesn't offer 2 vCPU · 4 GB.");
    expect(line).not.toContain("mars-central-9");
  });
});

/** One landing draft's composer: the window's drafts share the surface. */
function DraftComposer(props: {
  readonly draftId: string;
  readonly submit: () => StagedResubmit;
  readonly onSend: (send: StagedSandboxSend) => void;
}) {
  const { onSend } = props;
  const send = useStagedSandboxSend({
    surfaceKey: SURFACE,
    terminal: null,
    taskId: null,
    ownerId: props.draftId,
    claimsSend: false,
    chooseAnotherHostLabel: "Use This computer",
    onChooseModel: undefined,
  });
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: true,
    submit: props.submit,
    prepareHandoff: noPrepare,
    ownerId: props.draftId,
    watchOwner: ownerGoneOnUnmount,
  });
  useEffect(() => {
    onSend(send);
  }, [onSend, send]);
  return <>{send.line}</>;
}

/** A draft's phase 2 still waiting on its new host's catalog. */
function WaitingHandoff(props: {
  readonly draftId: string;
  readonly watchOwner: HandoffOwnerWatch;
}) {
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: false,
    submit: () => true,
    prepareHandoff: noPrepare,
    ownerId: props.draftId,
    watchOwner: props.watchOwner,
  });
  return null;
}

function handoffWaitingOn(draftId: string): void {
  useStagedSandboxStore.getState().stage(SURFACE, {
    kind: "existing",
    hostId: NEW_HOST,
    sandboxId: "sbx-1",
    name: "api-refactor",
    configuration: { kind: "personal" },
    verb: "resume",
  });
  useStagedSandboxStore.getState().report(SURFACE, {
    phase: "handoff",
    createdHostId: NEW_HOST,
    ownerId: draftId,
    sendTaken: true,
  });
}

async function afterCommit(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useStagedSandboxSend's setup line on a start that carries no message", () => {
  /** A terminal ask started the stage; no send took it. */
  function terminalOnly(): void {
    useStagedSandboxStore.getState().report(SURFACE, { openTerminal: true });
  }

  function shownDetail(): string {
    return screen.getByTestId("sandbox-setup-line-detail").textContent;
  }

  /** The step the run last reported, `2:36` ago, long past the taking-longer wait. */
  function takingLonger(step: StagedSandboxStep): void {
    useStagedSandboxStore.getState().report(SURFACE, {
      startedAt: Date.now() - 200_000,
      step,
      stepAt: Date.now() - 156_500,
    });
  }

  function buttonNames(): string[] {
    return screen.getAllByRole("button").map((button) => button.textContent);
  }

  it("names the delivering step Opening your terminal", () => {
    stageCreated("delivering", null);
    terminalOnly();
    mount(vi.fn());
    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

    const text = shownDetail();
    expect(text).toContain("Opening your terminal");
    expect(text).not.toContain("Delivering your message");
  });

  it.each([
    {
      step: "applying",
      terminalOnly: false,
      expected:
        "Last step: Applying Acme's settings, reported 2:36 ago · your message waits · Acme pays while it is awake",
    },
    {
      step: "delivering",
      terminalOnly: false,
      expected:
        "Last step: Delivering your message, reported 2:36 ago · your message waits · Acme pays while it is awake",
    },
    {
      step: "applying",
      terminalOnly: true,
      expected:
        "Last step: Applying Acme's settings, reported 2:36 ago · Acme pays while it is awake",
    },
    {
      step: "delivering",
      terminalOnly: true,
      expected:
        "Last step: Opening your terminal, reported 2:36 ago · Acme pays while it is awake",
    },
    {
      step: "booting",
      terminalOnly: false,
      expected:
        "Last step: Resuming, reported 2:36 ago · your message waits · nothing is billed until it is awake",
    },
  ] as const)(
    "uses team funding copy for a taking-longer $step stage, terminal only: $terminalOnly",
    ({ step, terminalOnly: onlyTerminal, expected }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const now = Date.now();
      useStagedSandboxStore.getState().stage(SURFACE, {
        kind: "existing",
        hostId: NEW_HOST,
        sandboxId: "sbx-1",
        name: "api-refactor",
        configuration: {
          kind: "team",
          teamId: "team-1",
          teamName: "Acme",
        },
        verb: "resume",
      });
      useStagedSandboxStore.getState().begin(SURFACE, false, now, false);
      takingLonger(step);
      if (onlyTerminal) terminalOnly();

      mocks.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: step === "booting" ? "resuming" : "awake",
          environmentId: "env-acme",
          wakePayer: { userId: "another-member", displayName: "Other member" },
        }),
      ];
      mount(vi.fn());

      const detail = shownDetail();
      expect(detail).toContain(expected);
      expect(detail).not.toMatch(/you pay while it is awake/i);
      if (step === "booting")
        expect(detail).not.toContain("Acme pays while it is awake");
    },
  );

  it("drops your message waits from the taking-longer detail", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    stageCreated("delivering", null);
    terminalOnly();
    takingLonger("delivering");
    mount(vi.fn());

    expect(shownDetail()).toContain(
      "Last step: Opening your terminal, reported 2:36 ago · you pay while it is awake",
    );
    expect(shownDetail()).not.toContain("your message waits");
  });

  it("says nothing is pending and offers no Cancel the message after a create that failed before it woke", () => {
    stageCreated("creating", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "creating",
    });
    terminalOnly();
    mount(vi.fn());

    expect(shownDetail()).not.toContain("Your message is still pending.");
    expect(buttonNames()).toContain("Use This computer");
    expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();
  });

  it("cancels a slow start with Cancel, back to staged on the same sandbox", () => {
    stageCreated("booting", null);
    terminalOnly();
    takingLonger("booting");
    mount(vi.fn());

    expect(
      screen.queryByRole("button", { name: "Cancel and keep the draft" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "staged",
      createdSandboxId: "sbx-1",
    });
    expect(mocks.runVerb).not.toHaveBeenCalled();
  });

  it("offers Cancel, not Cancel the message, once the wait ran out", () => {
    stageCreated("applying", { kind: "timed-out", step: "applying" });
    terminalOnly();
    mount(vi.fn());

    expect(buttonNames()).toContain("Cancel");
    expect(
      screen.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();
  });

  it("offers Open terminal, not Open terminal instead, after a failure once the sandbox exists", () => {
    stageCreated("booting", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "booting",
    });
    terminalOnly();
    mount(vi.fn());

    expect(buttonNames()).toContain("Open terminal");
    expect(buttonNames()).not.toContain("Open terminal instead");
  });

  it("keeps Open terminal instead for the same failure on a start that carries a message", () => {
    stageCreated("booting", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "booting",
    });
    useStagedSandboxStore.getState().report(SURFACE, { sendTaken: true });
    mount(vi.fn());

    expect(buttonNames()).toContain("Open terminal instead");
    expect(buttonNames()).not.toContain("Open terminal");
  });

  it("offers Don’t open terminal without a user, preserving the queued wait", () => {
    const previousAuth = useAuthStore.getState();
    onTestFinished(() => useAuthStore.setState(previousAuth, true));
    useAuthStore.getState().setSignedOut();
    mocks.capacityWaitSupported = true;
    stageExisting();
    terminalOnly();
    const queued = sandboxSummaryFixture({
      id: "sbx-1",
      hostId: NEW_HOST,
      state: "resuming",
      capacityWait: {
        operationId: "550e8400-e29b-41d4-a716-446655440000",
        since: Date.now() - 240_000,
      },
      wakeOperationId: "550e8400-e29b-41d4-a716-446655440000",
      capacityWaitSupported: true,
    });
    mocks.sandboxes = [queued];
    mount(vi.fn());

    expect(screen.getByText("Waiting for room")).toBeDefined();
    const withdraw = screen.getByRole("button", {
      name: "Don’t open terminal",
    });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

    expect(
      screen.queryByRole("button", { name: "Cancel and keep the draft" }),
    ).toBeNull();
    fireEvent.click(withdraw);

    expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "staged" });
    expect(mocks.cancelSandboxWake).not.toHaveBeenCalled();
  });

  describe("where the wait can be cancelled", () => {
    const OPERATION_ID = "550e8400-e29b-41d4-a716-446655440000";

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    /** A signed-in window that can cancel the wait of the staged sandbox's queued wake. */
    function mountQueued(start: "terminal" | "message"): QueryClient {
      const previousAuth = useAuthStore.getState();
      onTestFinished(() => {
        useAuthStore.setState(previousAuth, true);
      });
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "user-1", userName: "U", email: "u@example.com" },
          { userId: "user-1", username: "U" },
          [],
        );
      mocks.capacityWaitSupported = true;
      stageExisting();
      useStagedSandboxStore
        .getState()
        .report(
          SURFACE,
          start === "terminal" ? { openTerminal: true } : { sendTaken: true },
        );
      const queued = sandboxSummaryFixture({
        id: "sbx-1",
        hostId: NEW_HOST,
        state: "resuming",
        capacityWait: {
          operationId: OPERATION_ID,
          since: Date.now() - 240_000,
        },
        wakeOperationId: OPERATION_ID,
        capacityWaitSupported: true,
      });
      mocks.sandboxes = [queued];
      const client = new QueryClient();
      // The cancel acts only on a wait its own account's list still shows.
      client.setQueryData(sandboxQueryKeys.list(hostBinding.auth, "user-1"), {
        sandboxes: [queued],
      });
      mocks.listSandboxes.mockImplementation(() =>
        Promise.resolve({
          kind: "ok",
          response: {
            sandboxes: client.getQueryData<{
              readonly sandboxes: SandboxSummary[];
            }>(sandboxQueryKeys.list(hostBinding.auth, "user-1"))
              ?.sandboxes ?? [queued],
          },
        }),
      );
      mountWith(client, SURFACE, vi.fn());
      return client;
    }

    /** Observe this operation's mutation reaching idle after a press. */
    function watchCancelIdle(client: QueryClient): Promise<void> {
      const mutationKey = sandboxMutationKeys.cancelWake(
        "user-1",
        "sbx-1",
        OPERATION_ID,
      );
      const idle = Promise.withResolvers<void>();
      let observed = false;
      const unsubscribe = client.getMutationCache().subscribe(() => {
        if (client.isMutating({ mutationKey, exact: true }) > 0)
          observed = true;
        else if (observed) idle.resolve();
      });
      return idle.promise.finally(unsubscribe);
    }

    async function pressCancel(client: QueryClient): Promise<void> {
      const idle = watchCancelIdle(client);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await idle;
        // The mutation observer schedules its React notification after settlement.
        await vi.advanceTimersByTimeAsync(0);
      });
    }

    /** Hold the next cancel until the test releases it, and signal its start. */
    function holdCancel(): {
      readonly answer: PromiseWithResolvers<SandboxCancelWakeFetchResult>;
      readonly started: Promise<void>;
    } {
      const answer = Promise.withResolvers<SandboxCancelWakeFetchResult>();
      const started = Promise.withResolvers<void>();
      mocks.cancelSandboxWake.mockImplementationOnce(() => {
        started.resolve();
        return answer.promise;
      });
      return { answer, started: started.promise };
    }

    it("draws one Cancel, whose press cancels the wait and returns the start to staged", async () => {
      const client = mountQueued("terminal");

      expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
      expect(screen.queryByTestId("sandbox-setup-cancel")).toBeNull();
      await pressCancel(client);
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "staged" });
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
        "sbx-1",
        OPERATION_ID,
      );
    });

    it("keeps the start and says it couldn't cancel when the cancel fails", async () => {
      mocks.cancelSandboxWake.mockResolvedValue(refusal(500, "provider-error"));
      const client = mountQueued("terminal");
      await pressCancel(client);

      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn't cancel the wait. Try again.",
      );
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
    });

    it.each([
      ["a 409 sandbox_transition_conflict refusal", 409, 1],
      ["a 404 sandbox_not_found refusal", 404, 1],
    ])(
      "keeps the start when the cancel answers %s",
      async (_name, status, sent) => {
        mocks.cancelSandboxWake.mockResolvedValue(
          refusal(
            status,
            status === 409
              ? "sandbox_transition_conflict"
              : "sandbox_not_found",
          ),
        );
        const client = mountQueued("terminal");
        if (status === 409) {
          mocks.listSandboxes.mockResolvedValue({
            kind: "ok",
            response: {
              sandboxes: [
                sandboxSummaryFixture({
                  id: "sbx-1",
                  hostId: NEW_HOST,
                  state: "awake",
                }),
              ],
            },
          });
        }

        await pressCancel(client);

        expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(sent);
        expect(readStagedSandbox(SURFACE)).toMatchObject({
          phase: "creating",
        });
      },
    );

    it("keeps the start and sends no cancel when the cached list shows the wait already over", async () => {
      const client = mountQueued("terminal");
      act(() => {
        client.setQueryData(sandboxQueryKeys.list(hostBinding.auth, "user-1"), {
          sandboxes: [
            sandboxSummaryFixture({
              id: "sbx-1",
              hostId: NEW_HOST,
              state: "awake",
            }),
          ],
        });
      });

      await pressCancel(client);

      expect(mocks.cancelSandboxWake).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
    });

    it.each([
      [
        "a network error result",
        () =>
          mocks.cancelSandboxWake.mockResolvedValue({
            kind: "network-error",
            detail: "offline",
          }),
      ],
      [
        "a rejected call",
        () => mocks.cancelSandboxWake.mockRejectedValue(new Error("offline")),
      ],
    ])(
      "keeps the start and says it couldn't cancel on %s",
      async (_name, script) => {
        script();
        const client = mountQueued("terminal");
        await pressCancel(client);

        expect(screen.getByRole("alert").textContent).toBe(
          "Couldn't cancel the wait. Try again.",
        );
        expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
        expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
      },
    );

    it("sends one cancel for two presses", async () => {
      const held = holdCancel();
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);
      const cancel = screen.getByRole("button", { name: "Cancel" });

      act(() => {
        fireEvent.click(cancel);
        fireEvent.click(cancel);
      });
      await held.started;
      await act(async () => {
        held.answer.resolve({ kind: "ok" });
        await idle;
      });

      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "staged" });
    });

    it("leaves a newer start alone when an older start's cancel answers late", async () => {
      const held = holdCancel();
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);
      const older = readStagedSandbox(SURFACE)?.clientRequestId;

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await held.started;
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      act(() => {
        stageExisting();
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { openTerminal: true });
      });
      const newer = readStagedSandbox(SURFACE)?.clientRequestId;
      expect(newer).not.toBe(older);

      await act(async () => {
        held.answer.resolve({ kind: "ok" });
        await idle;
      });

      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "creating",
        clientRequestId: newer,
      });
    });

    it.each([
      ["before Retry populates wakeOperationId", false],
      ["after Retry populates a new wakeOperationId", false],
      ["before Retry populates wakeOperationId", true],
      ["after Retry populates a new wakeOperationId", true],
    ] as const)(
      "keeps a terminal-only Retry that reuses clientRequestId (%s, press after Retry: %s) when the first wake's cancel settles late",
      async (timing, cancelAfterRetry) => {
        const OPERATION_ID_B = "660e8400-e29b-41d4-a716-446655440001";
        const actual = await vi.importActual<
          typeof import("@/lib/sandboxes/staged-sandbox-run")
        >("@/lib/sandboxes/staged-sandbox-run");
        mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);

        const wakeA = Promise.withResolvers<SandboxWakeOutcome | null>();
        const wakeB = Promise.withResolvers<SandboxWakeOutcome | null>();
        onTestFinished(() => {
          wakeA.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
          wakeB.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
        });
        const startedA = Promise.withResolvers<void>();
        const startedB = Promise.withResolvers<void>();
        mocks.startSandboxWake
          .mockImplementationOnce(() => {
            startedA.resolve();
            return wakeA.promise;
          })
          .mockImplementationOnce(() => {
            startedB.resolve();
            return wakeB.promise;
          });

        const previousAuth = useAuthStore.getState();
        onTestFinished(() => {
          useAuthStore.setState(previousAuth, true);
        });
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-1", userName: "U", email: "u@example.com" },
            { userId: "user-1", username: "U" },
            [],
          );
        mocks.capacityWaitSupported = true;
        useStagedSandboxStore.getState().stage(SURFACE, {
          kind: "existing",
          hostId: NEW_HOST,
          sandboxId: "sbx-1",
          name: "api-refactor",
          configuration: { kind: "personal" },
          verb: "resume",
        });
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { openTerminal: true });

        const queuedA = sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: "resuming",
          capacityWait: {
            operationId: OPERATION_ID,
            since: Date.now() - 240_000,
          },
          wakeOperationId: OPERATION_ID,
          capacityWaitSupported: true,
        });
        mocks.sandboxes = [queuedA];
        mocks.listSandboxes.mockResolvedValue({
          kind: "ok",
          response: { sandboxes: [queuedA] },
        });
        const client = new QueryClient();
        client.setQueryData(sandboxQueryKeys.list(hostBinding.auth, "user-1"), {
          sandboxes: [queuedA],
        });
        mountWith(client, SURFACE, vi.fn());

        const runner = latestRunner;
        if (runner === null)
          throw new Error("Expected a staged sandbox runner");
        act(() => {
          runner(SURFACE, false, { taskId: "epic-1", resume: false });
        });
        await startedA.promise;
        expect(mocks.startSandboxWake).toHaveBeenCalledTimes(1);
        const createKey = readStagedSandbox(SURFACE)?.clientRequestId;
        expect(createKey).not.toBeNull();

        const heldCancel = holdCancel();
        const idle = watchCancelIdle(client);
        const heldRefresh = Promise.withResolvers<void>();
        const invalidating = Promise.withResolvers<void>();
        vi.spyOn(client, "invalidateQueries").mockImplementationOnce(() => {
          invalidating.resolve();
          return heldRefresh.promise;
        });

        async function pressCancelForA() {
          fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
          await heldCancel.started;
          expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
          expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
            "sbx-1",
            OPERATION_ID,
          );
        }
        if (!cancelAfterRetry) await pressCancelForA();

        const resting = sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: "suspended",
          capacityWaitSupported: true,
        });
        act(() => {
          mocks.sandboxes = [resting];
        });
        await act(async () => {
          wakeA.resolve({
            kind: "stopped",
            detail: "capacity-wait-cancelled",
          });
          await wakeA.promise;
          await vi.advanceTimersByTimeAsync(0);
        });

        const retry = screen.getByRole("button", { name: "Retry" });
        fireEvent.click(retry);
        await startedB.promise;
        expect(mocks.startSandboxWake).toHaveBeenCalledTimes(2);
        expect(readStagedSandbox(SURFACE)).toMatchObject({
          phase: "creating",
          clientRequestId: createKey,
          wakeOperationId: null,
        });

        if (cancelAfterRetry) {
          act(() => {
            mocks.sandboxes = [queuedA];
            useStagedSandboxStore
              .getState()
              .report(SURFACE, { stepAt: Date.now() });
          });
          expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBeNull();
          await pressCancelForA();
        }

        if (timing === "after Retry populates a new wakeOperationId") {
          const queuedB = sandboxSummaryFixture({
            id: "sbx-1",
            hostId: NEW_HOST,
            state: "resuming",
            capacityWait: {
              operationId: OPERATION_ID_B,
              since: Date.now() - 10_000,
            },
            wakeOperationId: OPERATION_ID_B,
            capacityWaitSupported: true,
          });
          act(() => {
            mocks.sandboxes = [queuedB];
            useStagedSandboxStore
              .getState()
              .report(SURFACE, { wakeOperationId: OPERATION_ID_B });
          });
          expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBe(
            OPERATION_ID_B,
          );
        } else {
          expect(readStagedSandbox(SURFACE)?.wakeOperationId).toBeNull();
        }

        await act(async () => {
          heldCancel.answer.resolve({ kind: "ok" });
          await invalidating.promise;
        });
        await act(async () => {
          heldRefresh.resolve();
          await idle;
        });

        expect(readStagedSandbox(SURFACE)).toMatchObject({
          phase: "creating",
          clientRequestId: createKey,
        });
      },
    );

    it("keeps the start when the sign-in changes during the post-OK list refresh", async () => {
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);
      const invalidating = Promise.withResolvers<void>();
      const heldRefresh = Promise.withResolvers<void>();
      const invalidate = vi
        .spyOn(client, "invalidateQueries")
        .mockImplementationOnce(() => {
          invalidating.resolve();
          return heldRefresh.promise;
        });

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await invalidating.promise;
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);

      act(() => {
        useAuthStore
          .getState()
          .setSignedIn(
            { userId: "user-2", userName: "U2", email: "u2@example.com" },
            { userId: "user-2", username: "U2" },
            [],
          );
      });

      await act(async () => {
        heldRefresh.resolve();
        await idle;
      });

      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
    });

    it("keeps a start that a message took while its cancel was out", async () => {
      const held = holdCancel();
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await held.started;
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      act(() => {
        useStagedSandboxStore.getState().report(SURFACE, { sendTaken: true });
      });

      await act(async () => {
        held.answer.resolve({ kind: "ok" });
        await idle;
      });

      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "creating",
        sendTaken: true,
      });
    });

    it("leaves the store alone when the surface is gone before the cancel answers", async () => {
      const held = holdCancel();
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await held.started;
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      cleanup();

      await act(async () => {
        held.answer.resolve({ kind: "ok" });
        await idle;
      });

      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
    });

    it("still returns the start to staged when the wait line is gone before the cancel answers", async () => {
      const held = holdCancel();
      const client = mountQueued("terminal");
      const idle = watchCancelIdle(client);

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await held.started;
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      act(() => {
        useStagedSandboxStore
          .getState()
          .report(SURFACE, { failure: { kind: "rested" } });
      });
      // The failure line's Cancel stays; the wait's own is gone.
      expect(
        screen
          .queryAllByRole("button", { name: "Cancel" })
          .filter((button) => !button.hasAttribute("data-testid")),
      ).toHaveLength(0);

      await act(async () => {
        held.answer.resolve({ kind: "ok" });
        await idle;
      });

      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "staged" });
    });

    it("keeps Cancel beside Cancel and keep the draft on a start that carries a message", async () => {
      const client = mountQueued("message");

      expect(buttonNames()).toEqual(
        expect.arrayContaining(["Cancel", "Cancel and keep the draft"]),
      );
      await pressCancel(client);
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
      expect(mocks.cancelSandboxWake).toHaveBeenCalledWith(
        "sbx-1",
        OPERATION_ID,
      );
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "creating" });
      expect(buttonNames()).toEqual(
        expect.arrayContaining(["Cancel", "Cancel and keep the draft"]),
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Cancel and keep the draft" }),
      );
      expect(readStagedSandbox(SURFACE)).toMatchObject({ phase: "staged" });
      expect(mocks.cancelSandboxWake).toHaveBeenCalledTimes(1);
    });
  });

  it("offers no Cancel the message after a credit refusal, and keeps the host choice", () => {
    mocks.user = userWith(
      userSubscription({
        totalPlanCredits: 0,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    stageRefused({ kind: "credits", shortfallMc: 120 });
    terminalOnly();
    mount(vi.fn());

    const line = within(screen.getByTestId("sandbox-refusal-line"));
    expect(
      line.getByRole("button", { name: "Use This computer" }),
    ).toBeDefined();
    expect(
      line.queryByRole("button", { name: "Cancel the message" }),
    ).toBeNull();
  });

  it("takes the task's pin off its sleeping sandbox when another host is chosen", () => {
    const surfaceKey = newConversationSurfaceKey("epic-1");
    const pin = newBotSurfaceKey("epic-1");
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.begin(surfaceKey, false, Date.now(), false);
    store.report(surfaceKey, {
      failure: { kind: "credits", shortfallMc: 120 },
    });
    useSurfaceHostSelectionStore.getState().setSelection(pin, NEW_HOST);
    mountOn(surfaceKey, vi.fn());

    fireEvent.click(screen.getByRole("button", { name: "Use This computer" }));

    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(
      useSurfaceHostSelectionStore.getState().selections[pin],
    ).toBeUndefined();
  });

  it("keeps every message wording once a send took the stage", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    stageCreated("creating", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "creating",
    });
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { openTerminal: true, sendTaken: true });
    mount(vi.fn());

    expect(shownDetail()).toContain("Your message is still pending.");
    expect(buttonNames()).toContain("Cancel the message");

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        step: "delivering",
        failure: null,
        startedAt: Date.now() - 200_000,
        stepAt: Date.now() - 156_500,
      });
    });

    expect(shownDetail()).toContain(
      "Last step: Delivering your message, reported 2:36 ago · your message waits · you pay while it is awake",
    );
    expect(buttonNames()).toContain("Cancel and keep the draft");
  });

  describe("on the task's New terminal picker", () => {
    const PICKER = tabSurfaceKey("new-terminal", "tab-1");

    /** The picker's Open terminal takes the stage as a send with no message. */
    function stagePicker(
      step: StagedSandboxStep,
      failure: StagedSandboxFailure | null,
    ): void {
      stageCreatedOn(PICKER, step, failure);
      useStagedSandboxStore.getState().report(PICKER, { sendTaken: true });
    }

    it("names the delivering step Opening your terminal", () => {
      stagePicker("delivering", null);
      mountOn(PICKER, vi.fn());
      fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

      const text = shownDetail();
      expect(text).toContain("Opening your terminal");
      expect(text).not.toContain("Delivering your message");
    });

    it("says no message waits when the settings did not apply, and offers no Cancel the message", () => {
      listCreatedAwake();
      stagePicker("applying", { kind: "settings", code: "SBX-0520" });
      mountOn(PICKER, vi.fn());

      expect(shownDetail()).not.toContain(
        "Your message waits until they apply.",
      );
      expect(buttonNames()).toContain("Use This computer");
      expect(
        screen.queryByRole("button", { name: "Cancel the message" }),
      ).toBeNull();
    });
  });
});

describe("useStagedSandboxSend when its sandbox rested on its own", () => {
  function listCreated(state: "suspended" | "awake" | "stopped"): void {
    mocks.sandboxes = [
      sandboxSummaryFixture({ id: "sbx-1", hostId: NEW_HOST, state }),
    ];
  }

  it("goes back to staged with its key and target kept, and draws no setup line", async () => {
    stageCreated("applying", { kind: "timed-out", step: "applying" });
    const clientRequestId = readStagedSandbox(SURFACE)?.clientRequestId;
    listCreated("suspended");
    mount(vi.fn());

    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.phase).toBe("staged");
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      clientRequestId,
      target: { kind: "new", name: "api-refactor" },
      failure: null,
    });
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "you pay while it is awake",
    );
  });

  it("keeps waiting while the same sandbox is awake", () => {
    stageCreated("applying", { kind: "timed-out", step: "applying" });
    listCreated("awake");
    mount(vi.fn());

    expect(readStagedSandbox(SURFACE)?.phase).toBe("creating");
    expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
  });

  it("does not cancel a wake under way at the booting step", () => {
    stageCreated("booting", null);
    listCreated("suspended");
    mount(vi.fn());

    expect(readStagedSandbox(SURFACE)?.phase).toBe("creating");
  });

  // The other page's effect runs first, and the list shows the rest before the
  // Stop is answered.
  it("says which sandbox was stopped when the Start page without the press ends the stage", async () => {
    const draftId = "draft-a";
    const previousAuth = useAuthStore.getState();
    onTestFinished(() => useAuthStore.setState(previousAuth, true));
    // The opening keeps its drafts only for a signed-in owner.
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "user-1", email: "" },
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    const stopFollowing = followStartPageOpenings();
    onTestFinished(() => {
      stopFollowing();
      clearOpeningSends();
      resetLandingDraftsForTests();
    });
    stageCreated("applying", null);
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { ownerId: draftId, sendTaken: true });
    sendStartPage(draftId, composerDoc("fix the login bug"));
    listCreated("awake");
    const stopAnswer = Promise.withResolvers<SandboxVerbOutcome>();
    mocks.runVerb.mockReturnValueOnce(stopAnswer.promise);
    const client = new QueryClient();
    const pages = () => (
      <QueryClientProvider client={client}>
        <div data-testid="page-without-press">
          <Harness surfaceKey={SURFACE} openTerminal={vi.fn()} />
        </div>
        <div data-testid="page-pressed">
          <Harness surfaceKey={SURFACE} openTerminal={vi.fn()} />
        </div>
      </QueryClientProvider>
    );
    const view = render(pages());

    fireEvent.click(
      within(screen.getByTestId("page-pressed")).getByTestId(
        "sandbox-setup-stop",
      ),
    );
    // Stop stays drawn while it is pending: wait for the pages to hear of it.
    await act(
      () => new Promise<void>((done) => notifyManager.schedule(() => done())),
    );
    expect(client.isMutating()).toBe(1);
    listCreated("stopped");
    view.rerender(pages());

    expect(readStartPageOpening(draftId)?.phase).toEqual({
      kind: "ended",
      line: stoppedSandboxLine("api-refactor", false),
    });
    await act(async () => {
      stopAnswer.resolve({ kind: "settled", state: "stopped" });
      await stopAnswer.promise;
    });
  });
});

describe("useStagedSandboxSend's handoff", () => {
  it("drops a handoff whose sending draft is gone as it unmounts, and keeps one across a remount", async () => {
    handoffWaitingOn("draft-a");
    const view = render(
      <>
        <WaitingHandoff
          key="mount-1"
          draftId="draft-a"
          watchOwner={ownerGoneOnUnmount}
        />
        <WaitingHandoff
          key="other"
          draftId="draft-b"
          watchOwner={ownerGoneOnUnmount}
        />
      </>,
    );

    view.rerender(
      <>
        <WaitingHandoff
          key="mount-2"
          draftId="draft-a"
          watchOwner={ownerGoneOnUnmount}
        />
        <WaitingHandoff
          key="other"
          draftId="draft-b"
          watchOwner={ownerGoneOnUnmount}
        />
      </>,
    );
    await afterCommit();
    expect(readStagedSandbox(SURFACE)?.phase).toBe("handoff");

    // Its tab closed; another draft's is still open.
    view.rerender(
      <WaitingHandoff
        key="other"
        draftId="draft-b"
        watchOwner={ownerGoneOnUnmount}
      />,
    );
    await afterCommit();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps a handoff whose draft is unmounted but still open, until the draft closes", async () => {
    handoffWaitingOn("draft-a");
    const draftA: { close: (() => void) | null } = { close: null };
    const watchDraftA: HandoffOwnerWatch = (onGone) => {
      draftA.close = onGone;
      return () => {
        draftA.close = null;
      };
    };
    const view = render(
      <WaitingHandoff draftId="draft-a" watchOwner={watchDraftA} />,
    );

    // Another draft took the start page.
    view.rerender(
      <WaitingHandoff draftId="draft-b" watchOwner={ownerGoneOnUnmount} />,
    );
    await afterCommit();
    expect(readStagedSandbox(SURFACE)?.phase).toBe("handoff");

    act(() => {
      draftA.close?.();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("resubmits only the draft that sent, though every draft shares the stage", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    const submitA = vi.fn(() => true);
    const submitB = vi.fn(() => true);
    let sendA: StagedSandboxSend | null = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftComposer
          draftId="draft-a"
          submit={submitA}
          onSend={(send) => {
            sendA = send;
          }}
        />
        <DraftComposer
          draftId="draft-b"
          submit={submitB}
          onSend={() => undefined}
        />
      </QueryClientProvider>,
    );

    act(() => {
      sendA?.intercept(null);
      useStagedSandboxStore.getState().report(SURFACE, {
        createdHostId: NEW_HOST,
        phase: "handoff",
      });
    });

    expect(submitA).toHaveBeenCalledTimes(1);
    expect(submitB).not.toHaveBeenCalled();
  });

  it("hands off the sending draft's action, not a Start another draft pressed while it booted", () => {
    // The whole handoff in one millisecond: the resubmit must not wait on the
    // clock moving.
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_791_100_000_000);
    onTestFinished(() => clock.mockRestore());
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    const submitA = vi.fn(() => true);
    const submitB = vi.fn(() => true);
    let sendA: StagedSandboxSend | null = null;
    let sendB: StagedSandboxSend | null = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftComposer
          draftId="draft-a"
          submit={submitA}
          onSend={(send) => {
            sendA = send;
          }}
        />
        <DraftComposer
          draftId="draft-b"
          submit={submitB}
          onSend={(send) => {
            sendB = send;
          }}
        />
      </QueryClientProvider>,
    );

    act(() => {
      sendA?.intercept(null);
      // Phase 1 is under way.
      useStagedSandboxStore.getState().begin(SURFACE, false, Date.now(), false);
    });
    let takenFromB = false;
    act(() => {
      takenFromB = sendB?.intercept(null) ?? false;
    });

    // B's Start runs nowhere, and the stage still holds A's send.
    expect(takenFromB).toBe(true);
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      ownerId: "draft-a",
    });

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        createdHostId: NEW_HOST,
        phase: "handoff",
      });
    });

    expect(submitA).toHaveBeenCalledTimes(1);
    expect(submitB).not.toHaveBeenCalled();
  });
});

describe("useStagedSandboxSend on a boot a terminal ask started", () => {
  it("hands off the first send made while it boots, without starting a second run", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    useStagedSandboxStore.getState().report(SURFACE, { openTerminal: true });
    useStagedSandboxStore.getState().begin(SURFACE, false, Date.now(), false);
    const submit = vi.fn(() => true);
    let send: StagedSandboxSend | null = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftComposer
          draftId="draft-a"
          submit={submit}
          onSend={(next) => {
            send = next;
          }}
        />
      </QueryClientProvider>,
    );

    let taken = false;
    act(() => {
      taken = send?.intercept(null) ?? false;
    });
    expect(taken).toBe(true);
    expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      ownerId: "draft-a",
      sendTaken: true,
      openTerminal: true,
    });

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        createdHostId: NEW_HOST,
        phase: "handoff",
      });
    });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe("useStagedSandboxSend's refused resubmit", () => {
  it("keeps the stage, the sandbox and the draft when the new host cannot run Traycer Inference, and says why", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    const submit = vi.fn(() => false);
    let send: StagedSandboxSend | null = null;
    function Refusing() {
      const result = useStagedSandboxSend({
        surfaceKey: SURFACE,
        terminal: null,
        taskId: null,
        ownerId: null,
        claimsSend: false,
        chooseAnotherHostLabel: "Use This computer",
        onChooseModel: undefined,
      });
      useStagedSandboxHandoff({
        surfaceKey: SURFACE,
        resolvedHostId: NEW_HOST,
        canSubmit: true,
        submit,
        prepareHandoff: noPrepare,
        ownerId: null,
        watchOwner: ownerGoneOnUnmount,
      });
      useEffect(() => {
        send = result;
      }, [result]);
      return <>{result.line}</>;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Refusing />
      </QueryClientProvider>,
    );

    act(() => {
      send?.intercept(null);
      useStagedSandboxStore.getState().report(SURFACE, {
        createdSandboxId: "sbx-1",
        createdHostId: NEW_HOST,
        phase: "handoff",
      });
    });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(useStagedSandboxStore.getState().bySurface[SURFACE]).toMatchObject({
      phase: "handoff",
      failure: { kind: "no-provider" },
    });
    expect(screen.getByTestId("sandbox-refusal-line").textContent).toContain(
      "The selected agent can't run on api-refactor.",
    );
    expect(screen.getByTestId("sandbox-refusal-details")).toBeDefined();

    const openForHarness = vi.fn();
    const unregister = registerActiveModelPicker({
      toggle: () => undefined,
      openForHarness,
      getSelectionSummary: () => null,
    });
    onTestFinished(unregister);
    fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
    expect(openForHarness).toHaveBeenCalledExactlyOnceWith("traycer");

    // The person's next send is their own, on the host the surface is on.
    let taken = true;
    act(() => {
      taken = send?.intercept(null) ?? true;
    });
    expect(taken).toBe(false);
    expect(useStagedSandboxStore.getState().bySurface[SURFACE]).toBeUndefined();
  });
});

/**
 * Stages a New sandbox, sends, waits for the create to fail as `failure`,
 * then sends again: the two creates' idempotency keys.
 */
async function sendAgainAfter(
  answer: SandboxCreateFetchResult | "network-error",
  retryAgain: boolean,
): Promise<ReadonlyArray<string | null>> {
  if (answer === "network-error") {
    mocks.createSandbox.mockRejectedValue(new Error("offline"));
  } else {
    mocks.createSandbox.mockResolvedValue(answer);
  }
  const actual = await vi.importActual<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >("@/lib/sandboxes/staged-sandbox-run");
  mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);
  useStagedSandboxStore.getState().stage(SURFACE, {
    kind: "new",
    configuration: { kind: "personal" },
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    },
    name: "api-refactor",
    wakeString: null,
  });
  mount(vi.fn());

  act(() => {
    latestSend?.intercept(null);
  });
  await waitFor(() => {
    expect(readStagedSandbox(SURFACE)?.failure).not.toBeNull();
  });
  if (retryAgain) {
    let intercepted = false;
    act(() => {
      intercepted = latestSend?.intercept(null) ?? false;
    });
    await waitFor(() => {
      expect(mocks.createSandbox).toHaveBeenCalledTimes(2);
    });
    expect(intercepted).toBe(true);
  }
  return mocks.createSandbox.mock.calls.map(
    ([request]) => request.clientRequestId,
  );
}

describe("useStagedSandboxSend's send after a failed create", () => {
  it.each([
    ["401", { kind: "unauthorized" }, false],
    [
      "503 environment_unavailable",
      refusal(503, "environment_unavailable"),
      false,
    ],
    ["503 BACKEND_PRESSURE", refusal(503, "BACKEND_PRESSURE"), false],
    [
      "409 sandbox_transition_conflict",
      refusal(409, "sandbox_transition_conflict"),
      false,
    ],
    ["500 INTERNAL_ERROR", refusal(500, "INTERNAL_ERROR"), false],
    ["network error", "network-error", false],
    [
      "402 insufficient_credit with an unverified balance",
      {
        ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
        reason: "unverified",
      },
      true,
    ],
    [
      "402 insufficient_credit denied",
      refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
      true,
    ],
    ["400 shape_not_offered", refusal(400, "shape_not_offered"), true],
    ["503 provider_unavailable", refusal(503, "provider_unavailable"), true],
    ["404 sandbox_not_found", refusal(404, "sandbox_not_found"), true],
    ["502 provider_failed", refusal(502, "provider_failed"), true],
  ] as const)(
    "uses the right next create key after %s",
    async (_name, answer, fresh) => {
      const [first, second] = await sendAgainAfter(answer, true);

      expect(second === first).toBe(!fresh);
    },
  );

  it("offers Add credits and no Retry after a credit refusal", async () => {
    await sendAgainAfter(
      refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
      false,
    );

    expect(screen.getByTestId("sandbox-refusal-add-credits")).toBeDefined();
    expect(screen.queryByTestId("sandbox-refusal-retry")).toBeNull();
  });

  it("makes a new create after the sandbox the last one made failed", () => {
    stageCreated("booting", {
      kind: "failed",
      code: "PROVIDER_CREATE_FAILED",
      step: "booting",
    });
    const failed = readStagedSandbox(SURFACE)?.clientRequestId;
    const keys: (string | null)[] = [];
    mocks.runStagedSandbox.mockImplementation((surfaceKey, fresh) => {
      keys.push(
        useStagedSandboxStore
          .getState()
          .begin(surfaceKey, fresh, Date.now(), false),
      );
      return Promise.resolve();
    });
    mount(vi.fn());

    act(() => {
      latestSend?.intercept(null);
    });

    expect(failed).toBeDefined();
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toBe(failed);
  });

  it("repeats the same create after an accepted sandbox froze for credits while it settled", () => {
    // Accepted, then frozen on its way up: the same failure a refusal
    // reports, after a billed create.
    stageCreated("booting", { kind: "credits", shortfallMc: null });
    const accepted = readStagedSandbox(SURFACE)?.clientRequestId;
    const keys: (string | null)[] = [];
    mocks.runStagedSandbox.mockImplementation((surfaceKey, fresh) => {
      keys.push(
        useStagedSandboxStore
          .getState()
          .begin(surfaceKey, fresh, Date.now(), false),
      );
      return Promise.resolve();
    });
    mount(vi.fn());

    act(() => {
      latestSend?.intercept(null);
    });

    expect(accepted).toBeDefined();
    expect(keys).toEqual([accepted]);
  });
});

describe("startStagedTerminal", () => {
  const FAILED: StagedSandboxFailure = {
    kind: "failed",
    code: "PROVIDER_CREATE_FAILED",
    step: "booting",
  };
  it.each([
    { stage: "on its way", failure: null, kind: "taken", starts: null },
    { stage: "failed", failure: FAILED, kind: "taken", starts: true },
    {
      stage: "refused for credits",
      failure: { kind: "credits", shortfallMc: 100 } as const,
      kind: "taken",
      starts: true,
    },
    // Stopped short under a key that may have an accepted create behind it:
    // taken as Keep waiting or Retry takes it, never left to the fallback host.
    {
      stage: "timed out",
      failure: { kind: "timed-out", step: "booting" } as const,
      kind: "taken",
      starts: false,
    },
    {
      stage: "unverified",
      failure: { kind: "unverified" } as const,
      kind: "taken",
      starts: false,
    },
  ])(
    "on a create $stage: $kind, starting a run: $starts",
    ({ failure, kind, starts }) => {
      stageCreated("booting", failure);
      if (failure?.kind === "credits") {
        // Refused before anything was created.
        useStagedSandboxStore.getState().report(SURFACE, {
          createdSandboxId: null,
          createdHostId: null,
        });
      }
      const start = vi.fn();

      expect(startStagedTerminal(SURFACE, start).kind).toBe(kind);

      expect(start.mock.calls).toEqual(starts === null ? [] : [[starts]]);
      expect(readStagedSandbox(SURFACE)?.openTerminal).toBe(true);
    },
  );

  it("wakes again under the same key for a terminal asked after a wake that failed", () => {
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    store.begin(SURFACE, false, Date.now(), false);
    store.report(SURFACE, {
      failure: { kind: "failed", code: "wake", step: "booting" },
    });
    const start = vi.fn();

    expect(startStagedTerminal(SURFACE, start).kind).toBe("taken");
    expect(start.mock.calls).toEqual([[false]]);
  });

  it("takes the ask on a stage nothing ran for yet, starting its first run", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "existing",
      hostId: NEW_HOST,
      sandboxId: "sbx-1",
      name: "api-refactor",
      configuration: { kind: "personal" },
      verb: "resume",
    });
    const start = vi.fn();

    expect(startStagedTerminal(SURFACE, start).kind).toBe("taken");
    expect(start.mock.calls).toEqual([[true]]);
  });

  it("opens the terminal on a sandbox that is up with settings that did not apply", () => {
    stageCreated("applying", { kind: "settings", code: "settings" });
    const start = vi.fn();

    expect(startStagedTerminal(SURFACE, start)).toEqual({
      kind: "awake",
      hostId: NEW_HOST,
    });
    expect(start).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)?.openTerminal).toBe(false);
  });

  it("leaves the ask to the caller while the stage hands off", () => {
    stageCreated("delivering", null);
    useStagedSandboxStore.getState().report(SURFACE, { phase: "handoff" });

    expect(startStagedTerminal(SURFACE, vi.fn()).kind).toBe("not-taken");
  });
});

describe("openLandingStagedTerminal", () => {
  beforeEach(() => {
    useLandingPanelStore.getState().clearTerminalRequest();
  });

  it("takes the ask on a staged sandbox as its first run, folderless and nameless, without a task", () => {
    useStagedSandboxStore.getState().stage(SURFACE, {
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
    });
    const runner = vi.fn();

    expect(openLandingStagedTerminal(SURFACE, SURFACE, runner)).toEqual({
      kind: "taken",
    });

    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith(SURFACE, true, {
      taskId: null,
      resume: false,
    });
    expect(readStagedSandbox(SURFACE)?.openTerminal).toBe(true);
    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
  });

  it("opens the start page's terminal on a sandbox that is up with settings that did not apply, and pins the surface to it", () => {
    stageCreated("applying", { kind: "settings", code: "settings" });
    const runner = vi.fn();

    expect(openLandingStagedTerminal(SURFACE, SURFACE, runner)).toEqual({
      kind: "awake",
      hostId: NEW_HOST,
    });

    expect(runner).not.toHaveBeenCalled();
    expect(useLandingPanelStore.getState().terminalRequest).toEqual({
      surfaceKey: SURFACE,
      hostId: NEW_HOST,
      landingPageId: null,
    });
    expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
      NEW_HOST,
    );
  });

  it("pins the window, not the draft's own surface, for a sandbox staged under a draft's own key", () => {
    const ownKey = landingDraftOwnSurfaceKey("draft-1");
    const windowKey = "composer:window";
    useStagedSandboxStore.getState().stage(ownKey, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "api-refactor",
      wakeString: null,
    });
    useStagedSandboxStore.getState().begin(ownKey, false, Date.now(), false);
    useStagedSandboxStore.getState().report(ownKey, {
      createdSandboxId: "sbx-1",
      createdHostId: NEW_HOST,
      step: "applying",
      stepAt: Date.now(),
      failure: { kind: "settings", code: "settings" },
    });
    const runner = vi.fn();

    expect(openLandingStagedTerminal(ownKey, windowKey, runner)).toEqual({
      kind: "awake",
      hostId: NEW_HOST,
    });

    const { selections } = useSurfaceHostSelectionStore.getState();
    expect(selections[windowKey]).toBe(NEW_HOST);
    expect(selections[ownKey]).toBeUndefined();
    expect(useLandingPanelStore.getState().terminalRequest).toEqual({
      surfaceKey: windowKey,
      hostId: NEW_HOST,
      landingPageId: null,
    });
  });

  it.each([
    {
      state: "stopped",
      verb: "start",
      rowFailureCode: SANDBOX_START_SLOT_UNAVAILABLE,
      returnedFailureCode: SANDBOX_START_SLOT_UNAVAILABLE,
      expected: "No room to start this sandbox right now. Its files are safe.",
    },
    {
      state: "suspended",
      verb: "resume",
      rowFailureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
      returnedFailureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
      expected: "No room to start this sandbox right now. Its files are safe.",
    },
    {
      state: "suspended",
      verb: "resume",
      rowFailureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
      returnedFailureCode: "resume:provider-timeout",
      expected: "Couldn't resume api-refactor",
    },
  ] as const)(
    "renders the current $verb refusal ($returnedFailureCode) with a client clock ahead of the row",
    async ({ state, verb, rowFailureCode, returnedFailureCode, expected }) => {
      const actual = await vi.importActual<
        typeof import("@/lib/sandboxes/staged-sandbox-run")
      >("@/lib/sandboxes/staged-sandbox-run");
      mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);
      const clientNow = Date.now();
      mocks.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state,
          failureCode: rowFailureCode,
          lastTransitionAt: clientNow - 5 * 60 * 1000,
        }),
      ];
      mocks.sandboxesAt = clientNow;
      mocks.startSandboxWake.mockResolvedValue({
        kind: "failed",
        detail: "Test wake stopped",
        failureCode: returnedFailureCode,
      });
      useStagedSandboxStore.getState().stage(SURFACE, {
        kind: "existing",
        hostId: NEW_HOST,
        sandboxId: "sbx-1",
        name: "api-refactor",
        configuration: { kind: "personal" },
        verb,
      });
      mount(vi.fn());
      const runner = latestRunner;
      if (runner === null)
        throw new Error("expected the staged sandbox runner");

      expect(openLandingStagedTerminal(SURFACE, SURFACE, runner).kind).toBe(
        "taken",
      );

      await waitFor(() => {
        expect(mocks.startSandboxWake).toHaveBeenCalledWith(
          expect.any(QueryClient),
          expect.any(Object),
          NEW_HOST,
          "open-terminal",
        );
        expect(readStagedSandbox(SURFACE)?.failure).toMatchObject({
          kind: "failed",
          code: "wake",
        });
      });
      await waitFor(() => {
        expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
          expected,
        );
      });
      if (returnedFailureCode !== rowFailureCode) {
        expect(
          screen.getByTestId("sandbox-setup-line").textContent,
        ).not.toContain(
          "No room to start this sandbox right now. Its files are safe.",
        );
      }
    },
  );
});

/** A modal tab's composer: its line, its send and its phase 2. */
function TabComposer(props: {
  readonly tabId: string;
  readonly submit: () => boolean;
  readonly prepare?: (hostId: string) => void;
}) {
  const send = useStagedSandboxSend({
    surfaceKey: SURFACE,
    terminal: null,
    taskId: null,
    ownerId: props.tabId,
    claimsSend: true,
    chooseAnotherHostLabel: "Use This computer",
    onChooseModel: undefined,
  });
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: true,
    submit: props.submit,
    prepareHandoff: props.prepare ?? noPrepare,
    ownerId: props.tabId,
    watchOwner: ownerGoneOnUnmount,
  });
  return <>{send.line}</>;
}

function answerAppliedSettings() {
  mocks.environmentStatus.mockResolvedValue({
    principal: { kind: "personal" },
    reachability: "connected",
    bindingGeneration: 1,
    desiredRevision: 1,
    receivedRevision: 1,
    appliedRevision: 1,
    receiptAgeMs: 0,
    remoteAccess: "on",
    planes: { records: "moved", broker: "moved", room: "moved" },
    pendingUploads: [],
    setup: null,
    items: [],
  });
}

async function recoverSavedSetup(intent: "draft" | "send" | "terminal") {
  const actual = await vi.importActual<
    typeof import("@/lib/sandboxes/staged-sandbox-run")
  >("@/lib/sandboxes/staged-sandbox-run");
  mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);
  answerAppliedSettings();
  stageCreated("applying", { kind: "settings", code: "SBX-0520" });
  useStagedSandboxStore.getState().report(SURFACE, {
    ownerId: "tab-a",
    draftStart: true,
    createAttempt: { budgetMs: 60_000, startedAt: Date.now() - 120_000 },
    sendTaken: intent === "send",
    openTerminal: intent === "terminal",
  });
  const original = readStagedSandbox(SURFACE);
  if (!original) throw new Error("Expected a saved stage");
  expect(preparingDraft(original)).toBe(intent === "draft");
  const submit = vi.fn(() => true);
  const prepare = vi.fn(() => {
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      ownerId: original.ownerId,
      clientRequestId: original.clientRequestId,
      createdSandboxId: original.createdSandboxId,
      createdHostId: original.createdHostId,
      failure: null,
    });
  });
  const client = new QueryClient();
  const row = sandboxSummaryFixture({
    id: "sbx-1",
    hostId: NEW_HOST,
    guestConfigured: true,
    phase: "ready",
  });
  const online = sandboxHostEntry(NEW_HOST, null);
  mocks.sandboxes = [{ ...row, guestConfigured: false }];
  mocks.findById.mockReturnValue({ ...online, version: null });
  mocks.listSandboxes.mockImplementation(() =>
    Promise.resolve({
      kind: "ok" as const,
      response: { sandboxes: [row] },
    }),
  );
  observeSandboxSetup([offlineSandboxHost(NEW_HOST)], new Set());
  const page = () => (
    <QueryClientProvider client={client}>
      <TabComposer tabId="tab-b" submit={submit} />
      <TabComposer tabId="tab-a" submit={submit} prepare={prepare} />
    </QueryClientProvider>
  );
  const view = render(page());
  act(() => observeSandboxSetup([online], new Set()));
  expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
  expect(screen.queryByTestId("sandbox-setup-retry")).toBeNull();
  const response = { sandboxes: [row] };
  await client.fetchQuery(
    sandboxListQueryOptions(
      {
        listSandboxes: () => Promise.resolve({ kind: "ok" as const, response }),
      },
      useAuthStore.getState().contextMetadata?.userId ?? null,
      true,
    ),
  );
  mocks.setupAnswer = response;
  view.rerender(page());
  await afterCommit();
  return { prepare, submit, original };
}

it("offline evidence resumes only draft preparation once after the create deadline without submitting", async () => {
  const { prepare, submit } = await recoverSavedSetup("draft");
  await waitFor(() =>
    expect(
      prepare,
      "draft stuck after matching setup success",
    ).toHaveBeenCalledTimes(1),
  );
  expect(prepare).toHaveBeenCalledWith(NEW_HOST);
  expect(submit).not.toHaveBeenCalled();
  expect(mocks.runStagedSandbox).toHaveBeenCalledTimes(1);
  expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
    SURFACE,
    false,
    { taskId: null, resume: true },
    expect.any(Object),
  );
  expect(mocks.createSandbox).not.toHaveBeenCalled();
  expect(mocks.startSandboxWake).not.toHaveBeenCalled();
  expect(readStagedSandbox(SURFACE)).toBeNull();
});

it.each(["send", "terminal"] as const)(
  "leaves the recovered %s for explicit Retry",
  async (intent) => {
    const { prepare, submit, original } = await recoverSavedSetup(intent);
    expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)).toBe(original);
    expect(screen.getAllByTestId("sandbox-setup-retry")).toHaveLength(2);
    expect(screen.queryByTestId("sandbox-setup-retry-applying")).toBeNull();
  },
);

describe("useStagedSandboxSend after the sending tab is gone", () => {
  it("hands off another tab's Retry once the tab whose send failed closed", async () => {
    stageCreated("creating", { kind: "unverified" });
    useStagedSandboxStore.getState().report(SURFACE, {
      createdSandboxId: null,
      createdHostId: null,
      ownerId: "tab-a",
      sendTaken: true,
    });
    const submitA = vi.fn(() => true);
    const submitB = vi.fn(() => true);
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <TabComposer tabId="tab-a" submit={submitA} />
      </QueryClientProvider>,
    );
    view.rerender(
      <QueryClientProvider client={client}>
        <TabComposer tabId="tab-b" submit={submitB} />
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      ownerId: null,
      sendTaken: false,
    });

    fireEvent.click(screen.getByTestId("sandbox-refusal-retry"));
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      ownerId: "tab-b",
      sendTaken: true,
    });
    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      false,
      expect.any(Object),
      expect.any(Object),
    );

    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: null,
        createdHostId: NEW_HOST,
        phase: "handoff",
      });
    });
    expect(submitB).toHaveBeenCalledTimes(1);
    expect(submitA).not.toHaveBeenCalled();
  });
});

describe("useStagedSandboxSend after the start page draft that sent is closed", () => {
  it("sends the staged 30 GB disk to the create boundary for a growing start", async () => {
    const actual = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);
    mocks.catalogue = autoSizingCatalogue();
    mocks.createSandbox.mockResolvedValue(
      refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
    );
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 4,
        memoryMb: 8_192,
        diskMb: 30_720,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "api-refactor",
      wakeString: null,
    });
    mount(vi.fn());

    act(() => {
      latestSend?.intercept(null);
    });

    await waitFor(() => expect(mocks.createSandbox).toHaveBeenCalledOnce());
    expect(mocks.createSandbox.mock.calls[0]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8_192,
      diskMb: 30_720,
    });
  });

  it("brings the sandbox up on another draft's Retry of a create whose answer never came and leaves that draft's text to it", async () => {
    const actual = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    mocks.runStagedSandbox.mockImplementation(actual.runStagedSandbox);
    answerAppliedSettings();
    const sandbox = sandboxSummaryFixture({
      id: "sbx-1",
      hostId: NEW_HOST,
      phase: "ready",
    });
    mocks.createSandbox
      .mockRejectedValueOnce(new Error("bridge refused"))
      .mockResolvedValue({
        kind: "ok",
        accepted: {
          sandboxId: "sbx-1",
          hostId: NEW_HOST,
          sandbox: { ...sandbox, state: "creating" },
        },
      });
    mocks.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [{ ...sandbox, state: "awake", guestConfigured: true }],
      },
    });
    mocks.findById.mockImplementation((hostId) => ({
      hostId,
      label: "api-refactor",
      kind: "remote",
      websocketUrl: "ws://sbx-host.test",
      version: null,
      transportDialability: "dialable",
    }));
    useStagedSandboxStore.getState().stage(SURFACE, {
      kind: "new",
      configuration: { kind: "personal" },
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "api-refactor",
      wakeString: null,
    });
    const submitA = vi.fn(() => true);
    const submitB = vi.fn(() => true);
    const sends: { a: StagedSandboxSend | null; b: StagedSandboxSend | null } =
      { a: null, b: null };
    const client = new QueryClient();
    const draftB = (submit: () => boolean) => (
      <QueryClientProvider client={client}>
        <DraftComposer
          draftId="draft-b"
          submit={submit}
          onSend={(send) => {
            sends.b = send;
          }}
        />
      </QueryClientProvider>
    );
    const view = render(
      <QueryClientProvider client={client}>
        <DraftComposer
          draftId="draft-a"
          submit={submitA}
          onSend={(send) => {
            sends.a = send;
          }}
        />
      </QueryClientProvider>,
    );

    act(() => {
      sends.a?.intercept(null);
    });
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)?.failure?.kind).toBe("unverified");
    });
    // A closes; a fresh draft B opens on the start page.
    view.rerender(draftB(submitB));
    await afterCommit();

    // B presses Retry and the sandbox comes up.
    fireEvent.click(screen.getByTestId("sandbox-refusal-retry"));
    await waitFor(() => {
      expect(readStagedSandbox(SURFACE)).toBeNull();
    });

    expect(useSurfaceHostSelectionStore.getState().selections[SURFACE]).toBe(
      NEW_HOST,
    );
    // B types on: its text is its own to send, on the pinned sandbox.
    const typing = vi.fn(() => true);
    view.rerender(draftB(typing));
    await afterCommit();
    expect(sends.b?.intercept(null)).toBe(false);
    expect(submitA).not.toHaveBeenCalled();
    expect(submitB).not.toHaveBeenCalled();
    expect(typing).not.toHaveBeenCalled();
  });
});

describe("useStagedSandboxSend's resubmit while its images are read", () => {
  it("holds the handoff until the create goes out, through a remount, and offers Retry for one that stopped short", async () => {
    handoffWaitingOn("draft-a");
    const answers: Array<(sent: boolean) => void> = [];
    const submit = vi.fn(
      (): StagedResubmit =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
    );
    const client = new QueryClient();
    const composer = (key: string) => (
      <QueryClientProvider client={client}>
        <DraftComposer
          key={key}
          draftId="draft-a"
          submit={submit}
          onSend={() => undefined}
        />
      </QueryClientProvider>
    );
    const view = render(composer("first"));

    expect(submit).toHaveBeenCalledTimes(1);
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: null,
    });
    // The draft's page goes away and comes back while the images are read.
    view.rerender(composer("second"));
    await afterCommit();
    expect(submit).toHaveBeenCalledTimes(1);

    await act(async () => {
      answers[0]?.(false);
      await Promise.resolve();
    });
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      failure: { kind: "not-sent" },
    });

    fireEvent.click(screen.getByTestId("sandbox-refusal-send-again"));
    expect(submit).toHaveBeenCalledTimes(2);
    await act(async () => {
      answers[1]?.(true);
      await Promise.resolve();
    });
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps a handoff without landing admission and offers Retry when its async submit rejects", async ({
    signal,
  }) => {
    handoffWaitingOn("draft-a");
    const answer = Promise.withResolvers<boolean>();
    const observedRejection = answer.promise.catch(() => undefined);
    const submit = vi.fn(() => answer.promise);
    const client = new QueryClient();
    let cleanupError: unknown = null;
    const abort = (): void => {
      try {
        cleanup();
      } catch (error: unknown) {
        cleanupError ??= error;
      } finally {
        answer.reject(new Error("synthetic interrupted submit"));
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    onTestFinished(async () => {
      signal.removeEventListener("abort", abort);
      try {
        abort();
        await observedRejection;
        if (cleanupError !== null)
          throw new Error("staged handoff cleanup failed", {
            cause: cleanupError,
          });
      } finally {
        client.clear();
      }
    });
    signal.throwIfAborted();
    render(
      <QueryClientProvider client={client}>
        <DraftComposer
          draftId="draft-a"
          submit={submit}
          onSend={() => undefined}
        />
      </QueryClientProvider>,
    );
    expect(submit).toHaveBeenCalledTimes(1);
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      ownerId: "draft-a",
      failure: null,
    });
    await act(async () => {
      answer.reject(new Error("synthetic submit rejection"));
      await observedRejection;
    });
    signal.throwIfAborted();
    expect(readStagedSandbox(SURFACE)).toMatchObject({
      phase: "handoff",
      ownerId: "draft-a",
      failure: { kind: "not-sent" },
    });
    expect(screen.getByTestId("sandbox-refusal-send-again")).toBeDefined();
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

/** A draft whose resubmit waits for the account to admit it, as the landing's does. */
function AdmittedDraftComposer(props: {
  readonly draftId: string;
  readonly submit: () => StagedResubmit;
}) {
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: true,
    submit: props.submit,
    prepareHandoff: () => true,
    ownerId: props.draftId,
    watchOwner: ownerGoneOnUnmount,
    admissionStatus: "signed-in",
  });
  return null;
}

describe("useStagedSandboxSend's resubmit timing line", () => {
  /** After this page loaded, so a wait measured from it is this page's own. */
  const HANDED_OFF_AT = Math.ceil(performance.timeOrigin) + 60_000;
  const BEFORE_LOAD = Math.floor(performance.timeOrigin) - 1_000;

  /** The hand-off was at `handedOffAt`, on a clock only the test moves. */
  function timingRig(handedOffAt: number) {
    let now = HANDED_OFF_AT;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const info = vi.spyOn(appLogger, "info");
    onTestFinished(() => {
      clock.mockRestore();
      info.mockRestore();
    });
    handoffWaitingOn("draft-a");
    const store = useStagedSandboxStore.getState();
    store.begin(SURFACE, false, now, false);
    store.report(SURFACE, {
      phase: "handoff",
      createdHostId: NEW_HOST,
      ownerId: "draft-a",
      sendTaken: true,
      step: "delivering",
      stepAt: handedOffAt,
    });
    return {
      spend: (ms: number) => {
        now += ms;
      },
      lines: () =>
        info.mock.calls
          .filter(([message]) => message === "[sandbox-delivery] resubmit")
          .map(([, fields]) => fields),
    };
  }

  it.each([
    {
      name: "with its wait from the hand-off",
      handedOffAt: HANDED_OFF_AT,
      waitedMs: 500,
    },
    {
      name: "with no wait for a hand-off from before this page loaded",
      handedOffAt: BEFORE_LOAD,
      waitedMs: null,
    },
  ])("times a sent resubmit $name", async ({ handedOffAt, waitedMs }) => {
    const { spend, lines } = timingRig(handedOffAt);
    const answer = Promise.withResolvers<boolean>();
    const submit = vi.fn(() => answer.promise);
    spend(500);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftComposer
          draftId="draft-a"
          submit={submit}
          onSend={() => undefined}
        />
      </QueryClientProvider>,
    );
    expect(submit).toHaveBeenCalledTimes(1);

    spend(700);
    await act(async () => {
      answer.resolve(true);
      await answer.promise;
    });

    expect(lines()).toEqual([
      { retry: false, sent: true, waitedMs, sendMs: 700 },
    ]);
  });

  it("times a Retry with no wait, the time before the press being the person's", async () => {
    const previousAuth = useAuthStore.getState();
    const previousTarget = boundAccountPreferences();
    const binding = await createRealSignInBinding();
    const client = new QueryClient();
    onTestFinished(() => {
      cleanup();
      client.clear();
      binding.dispose();
      bindAccountPreferences(previousTarget);
      useAuthStore.setState(previousAuth, true);
    });
    bindAccountPreferences({
      accountId: "user-a",
      legacyEmail: "user-a@example.com",
    });
    const { spend, lines } = timingRig(HANDED_OFF_AT);
    const submit = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    render(
      <HostRuntimeContext.Provider value={binding.binding}>
        <QueryClientProvider client={client}>
          <AuthDraftComposer
            draftId="draft-a"
            auth={binding.auth}
            submit={submit}
          />
        </QueryClientProvider>
      </HostRuntimeContext.Provider>,
    );
    const retry = await screen.findByTestId("sandbox-refusal-send-again");

    spend(3_600_000);
    fireEvent.click(retry);

    await waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines()[1]).toEqual({
      retry: true,
      sent: true,
      waitedMs: null,
      sendMs: 0,
    });
  });

  it("times Send again as a Retry on a composer that captures no authority for it", async () => {
    const { spend, lines } = timingRig(HANDED_OFF_AT);
    const submit = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DraftComposer
          draftId="draft-a"
          submit={submit}
          onSend={() => undefined}
        />
      </QueryClientProvider>,
    );
    const retry = await screen.findByTestId("sandbox-refusal-send-again");

    spend(3_600_000);
    fireEvent.click(retry);

    await waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines()[1]).toEqual({
      retry: true,
      sent: true,
      waitedMs: null,
      sendMs: 0,
    });
  });

  it("logs a resubmit that rejects under landing admission as not sent", async () => {
    const { lines } = timingRig(HANDED_OFF_AT);
    const answer = Promise.withResolvers<boolean>();
    const submit = vi.fn(() => answer.promise);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdmittedDraftComposer draftId="draft-a" submit={submit} />
      </QueryClientProvider>,
    );
    expect(submit).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer.reject(new Error("synthetic submit rejection"));
      await answer.promise.catch(() => undefined);
    });

    expect(lines()).toEqual([expect.objectContaining({ sent: false })]);
    // Admission keeps the hand-off unpainted: only the line records it.
    expect(readStagedSandbox(SURFACE)).toMatchObject({ failure: null });
  });
});

describe("stagedSandboxFallbackName", () => {
  it("keeps a name from a long first word within the create's 191 characters", () => {
    expect(stagedSandboxFallbackName(`${"a".repeat(300)} fix`)).toBe(
      "a".repeat(191),
    );
  });
});

/** Real auth/store handoff; the submit result represents an external action. */
function AuthDraftComposer(props: {
  readonly draftId: string;
  readonly auth: AuthService;
  readonly submit: (
    retry: StagedRetryAuthority | null,
    current: () => boolean,
    issueCurrent: () => boolean,
  ) => StagedResubmit;
}) {
  const status = useAuthStore((state) => state.status);
  const profile = useAuthStore((state) => state.profile);
  const takePress = useWritePress();
  const send = useStagedSandboxSend({
    surfaceKey: SURFACE,
    terminal: null,
    taskId: null,
    ownerId: props.draftId,
    claimsSend: false,
    chooseAnotherHostLabel: "Use This computer",
    captureRetryAuthority: () => {
      const press = takePress();
      const lifetime = captureStagedHandoffLifetime();
      const accountId = signedInUserId();
      const removal = props.auth.captureLocalCredentialRemoval();
      if (accountId === null || removal === null) return null;
      return {
        auth: props.auth,
        signIn: press.signIn,
        press,
        accountId,
        lifetime,
        removal,
        issueCurrent: () =>
          !writePressEnded(press) &&
          accountWriteLifetimeCurrent(lifetime) &&
          signedInUserId() === accountId &&
          props.auth.localCredentialIssueCurrent(removal),
        current: () =>
          !writePressEnded(press) &&
          accountWriteLifetimeCurrent(lifetime) &&
          signedInUserId() === accountId &&
          props.auth.isCommittedLocalIdentityAdmitted(accountId),
      };
    },
    onChooseModel: undefined,
  });
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: true,
    submit: props.submit,
    prepareHandoff: () => true,
    ownerId: props.draftId,
    watchOwner: ownerGoneOnUnmount,
    admissionAuth: props.auth,
    admissionStatus: status,
    admissionWake: profile,
  });
  return <>{send.line}</>;
}

describe("auth-owned staged handoff outcomes", () => {
  it.for(["removed", "retained"] as const)(
    "keeps a stale handoff withheld until its real local-session result is %s",
    async (scenario, { signal }) => {
      const stop = Promise.withResolvers<void>();
      const interrupted = (): void => stop.resolve();
      signal.addEventListener("abort", interrupted, { once: true });
      const wait = async <T,>(work: Promise<T>): Promise<T> => {
        signal.throwIfAborted();
        const result = await Promise.race([
          work.then((value) => ({ kind: "value" as const, value })),
          stop.promise.then(() => ({ kind: "aborted" as const })),
        ]);
        if (result.kind === "aborted") throw signal.reason;
        signal.throwIfAborted();
        return result.value;
      };
      let signIn: RealSignInBinding | null = null;
      const previousAuth = useAuthStore.getState();
      const previousTarget = boundAccountPreferences();
      const fetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "fetch",
      );
      const client = new QueryClient();
      const allowFirst = Promise.withResolvers<void>();
      const allowSecond = Promise.withResolvers<void>();
      const allowRead = Promise.withResolvers<void>();
      const operations: Array<Promise<boolean>> = [];
      const extraWork: Array<Promise<unknown>> = [];
      const submissions: Array<Promise<unknown>> = [];
      let releaseSubmits = (): void => undefined;
      let verificationWake: Promise<void> | null = null;
      let factForCleanup: LocalCredentialRemovalFact | null = null;
      let acquisitionFinished = false;
      let acquisitionFailed = false;
      let acquisitionError: unknown = null;
      let restore: (() => void) | null = null;
      let cleanupError: unknown = null;
      const release = (): void => {
        allowFirst.resolve();
        allowSecond.resolve();
        allowRead.resolve();
        releaseSubmits();
      };
      const abort = (): void => {
        try {
          cleanup();
        } catch (error: unknown) {
          cleanupError ??= error;
        } finally {
          release();
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      onTestFinished(async () => {
        signal.removeEventListener("abort", abort);
        abort();
        const errors: unknown[] = [];
        try {
          const drain = (async () => {
            await Promise.allSettled([
              ...operations,
              ...extraWork,
              ...submissions,
            ]);
            const wake = verificationWake ?? factForCleanup?.pending ?? null;
            if (wake !== null) await wake;
          })();
          const drained = await Promise.race([
            drain.then(() => true),
            stop.promise.then(() => false),
          ]);
          if (!drained)
            errors.push(new Error("auth handoff cleanup drain incomplete"));
        } catch (error: unknown) {
          errors.push(error);
        }
        if (!acquisitionFinished)
          errors.push(new Error("auth handoff acquisition did not complete"));
        if (acquisitionFailed)
          errors.push(
            new Error("auth handoff acquisition failed", {
              cause: acquisitionError,
            }),
          );
        if (cleanupError !== null) errors.push(cleanupError);
        for (const finish of [
          () => restore?.(),
          () => client.clear(),
          () => signIn?.dispose(),
          () => bindAccountPreferences(previousTarget),
          () => useAuthStore.setState(previousAuth, true),
          () => {
            if (fetchDescriptor === undefined)
              Reflect.deleteProperty(globalThis, "fetch");
            else Object.defineProperty(globalThis, "fetch", fetchDescriptor);
          },
        ]) {
          try {
            finish();
          } catch (error: unknown) {
            errors.push(error);
          }
        }
        signal.removeEventListener("abort", interrupted);
        if (errors.length > 0)
          throw new AggregateError(errors, "auth handoff cleanup incomplete");
      });
      if (signal.aborted) {
        interrupted();
        abort();
      }
      signal.throwIfAborted();
      const acquisition = createRealSignInBinding().then(
        (acquired) => {
          acquisitionFinished = true;
          if (signal.aborted) {
            acquired.dispose();
            acquisitionFailed = true;
            acquisitionError = signal.reason;
            throw signal.reason;
          }
          signIn = acquired;
          return acquired;
        },
        (error: unknown) => {
          acquisitionFinished = true;
          acquisitionFailed = true;
          acquisitionError = error;
          throw error;
        },
      );
      extraWork.push(acquisition);
      const binding = await wait(acquisition);
      bindAccountPreferences({
        accountId: "user-a",
        legacyEmail: "user-a@example.com",
      });
      expect(boundAccountPreferences()?.accountId).toBe("user-a");
      expect(useAuthStore.getState().profile?.userId).toBe("user-a");
      const auth = binding.auth;
      const runnerHost = binding.runnerHost;
      handoffWaitingOn("draft-a");
      const old = Promise.withResolvers<boolean | "stale">();
      const next = Promise.withResolvers<boolean | "stale">();
      submissions.push(old.promise, next.promise);
      releaseSubmits = () => {
        old.resolve("stale");
        next.resolve(false);
      };
      const retried = Promise.withResolvers<{
        readonly authority: StagedRetryAuthority | null;
        readonly current: boolean;
        readonly issueCurrent: boolean;
      }>();
      const started = Promise.withResolvers<{
        readonly current: () => boolean;
        readonly issueCurrent: () => boolean;
      }>();
      const submit = vi
        .fn<
          (
            retry: StagedRetryAuthority | null,
            current: () => boolean,
            issueCurrent: () => boolean,
          ) => StagedResubmit
        >()
        .mockImplementationOnce((_authority, current, issueCurrent) => {
          started.resolve({ current, issueCurrent });
          return old.promise;
        })
        .mockImplementationOnce((authority, current, issueCurrent) => {
          retried.resolve({
            authority,
            current: current(),
            issueCurrent: issueCurrent(),
          });
          return next.promise;
        });
      render(
        <HostRuntimeContext.Provider value={binding.binding}>
          <QueryClientProvider client={client}>
            <AuthDraftComposer draftId="draft-a" auth={auth} submit={submit} />
          </QueryClientProvider>
        </HostRuntimeContext.Provider>,
      );
      expect(submit).toHaveBeenCalledTimes(1);
      const originalPredicates = await wait(started.promise);
      expect(originalPredicates.current()).toBe(true);
      expect(originalPredicates.issueCurrent()).toBe(true);
      const lifetime = captureStagedHandoffLifetime();
      const original = readStagedSandbox(SURFACE);
      if (original === null) throw new Error("the original handoff is missing");
      const lineage = stagedSandboxLineage(original);
      const expectOriginalReady = (): void => {
        const stage = readStagedSandbox(SURFACE);
        if (stage === null) throw new Error("the original handoff disappeared");
        expect(stagedSandboxLineage(stage)).toBe(lineage);
        expect(stage).toMatchObject({
          phase: "handoff",
          ownerId: "draft-a",
          failure: null,
        });
        expect(accountWriteLifetimeCurrent(lifetime)).toBe(true);
        expect(auth.isCommittedLocalIdentityAdmitted("user-a")).toBe(true);
      };
      const oldPress = auth.chosenSignIn();
      const fact = auth.captureLocalCredentialRemoval();
      if (fact === null) throw new Error("A has no captured session fact");
      factForCleanup = fact;
      const signInWork = auth.signIn();
      extraWork.push(signInWork);
      await wait(signInWork);
      act(() => runnerHost.deviceFlow.emitResult({ kind: "error" }));
      signal.throwIfAborted();
      expect(auth.getLastError()).toBe("sign-in-failed");
      expect(useAuthStore.getState().profile?.userId).toBe("user-a");
      expect(auth.signInCurrent(oldPress)).toBe(false);
      expect(originalPredicates.current()).toBe(false);
      expect(originalPredicates.issueCurrent()).toBe(false);

      const store = runnerHost.tokenStore;
      const descriptor = Object.getOwnPropertyDescriptor(
        store,
        "retiresAccountsInMain",
      );
      Object.defineProperty(store, "retiresAccountsInMain", {
        configurable: true,
        value: true,
      });
      const watcher = vi
        .spyOn(runnerHost, "notifyTokenStoreChanged")
        .mockImplementation(() => undefined);
      const actualDelete = store.deleteIfAccount.bind(store);
      const actualGet = store.get.bind(store);
      const entered = Promise.withResolvers<void>();
      const secondEntered = Promise.withResolvers<void>();
      const readEntered = Promise.withResolvers<void>();
      const deleteKind = Promise.withResolvers<"deleted" | "kept" | "absent">();
      let holdRead = false;
      const getSpy = vi.spyOn(store, "get").mockImplementation(async () => {
        if (holdRead) {
          holdRead = false;
          readEntered.resolve();
          await allowRead.promise;
        }
        return actualGet();
      });
      const deleteSpy = vi
        .spyOn(store, "deleteIfAccount")
        .mockImplementationOnce(async (accountId, token) => {
          entered.resolve();
          await allowFirst.promise;
          if (scenario === "retained") {
            holdRead = true;
            throw new Error("synthetic deletion failure");
          }
          const answer = await actualDelete(accountId, token);
          deleteKind.resolve(answer.kind);
          return answer;
        })
        .mockImplementationOnce(async () => {
          secondEntered.resolve();
          await allowSecond.promise;
          throw new Error("synthetic later deletion failure");
        });
      restore = () => {
        deleteSpy.mockRestore();
        getSpy.mockRestore();
        watcher.mockRestore();
        if (descriptor === undefined)
          Reflect.deleteProperty(store, "retiresAccountsInMain");
        else Object.defineProperty(store, "retiresAccountsInMain", descriptor);
      };
      act(() => {
        operations.push(auth.signOut());
      });
      await wait(entered.promise);
      if (scenario === "removed") {
        act(() => {
          operations.push(auth.signOut());
        });
        expect(deleteSpy).toHaveBeenCalledTimes(1);
      }
      const pending = fact.pending;
      if (pending === null)
        throw new Error("the deletion did not hold the fact");
      await act(async () => {
        old.resolve("stale");
        await old.promise;
      });
      signal.throwIfAborted();
      expectOriginalReady();
      expect(screen.queryByTestId("sandbox-refusal-send-again")).toBeNull();
      expect(submit).toHaveBeenCalledTimes(1);
      act(() => allowFirst.resolve());
      const first = operations.at(0);
      if (first === undefined)
        throw new Error("the first sign-out was not started");
      if (scenario === "removed") {
        expect(await wait(first)).toBe(true);
        expect(await wait(deleteKind.promise)).toBe("deleted");
        await wait(secondEntered.promise);
        expect(fact.outcome).toBe("removed");
        expect(fact.pending).toBeNull();
        await wait(pending);
        expectOriginalReady();
        expect(screen.queryByTestId("sandbox-refusal-send-again")).toBeNull();
        act(() => allowSecond.resolve());
        const second = operations.at(1);
        if (second === undefined)
          throw new Error("the second sign-out was not started");
        expect(await wait(second)).toBe(false);
        expect(fact.outcome).toBe("removed");
        expect(await wait(actualGet())).toBeNull();
        expectOriginalReady();
        expect(screen.queryByTestId("sandbox-refusal-send-again")).toBeNull();
        expect(submit).toHaveBeenCalledTimes(1);
      } else {
        await wait(readEntered.promise);
        expect(await wait(first)).toBe(false);
        verificationWake = fact.pending;
        if (verificationWake === null)
          throw new Error("the retention read is not pending");
        expectOriginalReady();
        expect(screen.queryByTestId("sandbox-refusal-send-again")).toBeNull();
        act(() => allowRead.resolve());
        await wait(verificationWake);
        expect(fact.outcome).toBe("retained");
        expect(fact.pending).toBeNull();
        const failureShown = Promise.withResolvers<void>();
        const observeFailure = (): void => {
          if (readStagedSandbox(SURFACE)?.failure?.kind === "not-sent")
            failureShown.resolve();
        };
        onTestFinished(useStagedSandboxStore.subscribe(observeFailure));
        observeFailure();
        await wait(failureShown.promise);
        expect(submit).toHaveBeenCalledTimes(1);
        const retryButton = Promise.withResolvers<HTMLElement>();
        const observeButton = (): void => {
          const button = document.querySelector<HTMLElement>(
            '[data-testid="sandbox-refusal-send-again"]',
          );
          if (button !== null) retryButton.resolve(button);
        };
        const observer = new MutationObserver(observeButton);
        observer.observe(document.body, { childList: true, subtree: true });
        onTestFinished(() => observer.disconnect());
        observeButton();
        fireEvent.click(await wait(retryButton.promise));
        const retry = await wait(retried.promise);
        expect(retry.authority).not.toBeNull();
        expect(retry.authority?.press.signIn?.isCurrent()).toBe(true);
        expect(retry.current).toBe(true);
        expect(retry.issueCurrent).toBe(true);
        expect(submit).toHaveBeenCalledTimes(2);
        await act(async () => {
          next.resolve(true);
          await next.promise;
        });
        signal.throwIfAborted();
        expect(readStagedSandbox(SURFACE)).toBeNull();
      }
    },
  );
});

describe("useStagedSandboxSend's preparation", () => {
  function PrepareHarness() {
    const send = useStagedSandboxSend({
      surfaceKey: SURFACE,
      terminal: { epicId: "epic-1", open: vi.fn() },
      taskId: "epic-1",
      ownerId: "draft-1",
      claimsSend: false,
      chooseAnotherHostLabel: "Use This computer",
      onChooseModel: undefined,
    });
    useEffect(() => {
      latestSend = send;
    }, [send]);
    return <>{send.line}</>;
  }

  function stageNew(configuration: StageConfiguration): void {
    useStagedSandboxStore
      .getState()
      .stage(SURFACE, { ...STAGED_NEW_TARGET, configuration });
  }

  function preparation(): StagedSandboxSend["preparation"] {
    if (latestSend === null) throw new Error("the hook did not mount");
    return latestSend.preparation;
  }

  function mountPrepare(): void {
    mocks.catalogue = LADDER;
    mocks.user = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PrepareHarness />
      </QueryClientProvider>,
    );
  }

  it("runs the staged runner once with the task for a priced, funded personal sandbox", () => {
    stageNew({ kind: "personal" });
    mountPrepare();

    const prepared = preparation();
    if (prepared === null) throw new Error("a funded personal stage prepares");
    expect(prepared.costLine).toContain("uses your credits");
    act(() => prepared.run(false));

    expect(mocks.runStagedSandbox).toHaveBeenCalledTimes(1);
    expect(mocks.runStagedSandbox).toHaveBeenCalledWith(
      SURFACE,
      false,
      { taskId: "epic-1", resume: false },
      expect.any(Object),
    );
  });

  it("offers no preparation for a team's configuration", () => {
    stageNew({ kind: "team", teamId: "team-1", teamName: "acme" });
    mountPrepare();

    expect(preparation()).toBeNull();
  });
});

describe("useStagedSandboxHandoff for a sandbox started from a draft", () => {
  const submit = vi.fn(() => true);

  function stageDraftHandoff(): void {
    useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
    useStagedSandboxStore.getState().report(SURFACE, {
      phase: "handoff",
      createdHostId: NEW_HOST,
      ownerId: "draft-1",
      draftStart: true,
      sendTaken: false,
      openTerminal: false,
      failure: null,
    });
  }

  function DraftHandoff(props: {
    readonly prepareHandoff: (hostId: string) => void | boolean;
  }) {
    useStagedSandboxHandoff({
      surfaceKey: SURFACE,
      resolvedHostId: NEW_HOST,
      canSubmit: true,
      submit,
      prepareHandoff: props.prepareHandoff,
      ownerId: "draft-1",
      watchOwner: ownerGoneOnUnmount,
    });
    return null;
  }

  beforeEach(() => {
    submit.mockClear();
  });

  it("prepares the draft for the new host and clears the stage without resubmitting", () => {
    const prepareHandoff = vi.fn<(hostId: string) => void>();
    stageDraftHandoff();
    render(<DraftHandoff prepareHandoff={prepareHandoff} />);

    expect(prepareHandoff).toHaveBeenCalledWith(NEW_HOST);
    expect(submit).not.toHaveBeenCalled();
    expect(readStagedSandbox(SURFACE)).toBeNull();
  });

  it("keeps the stage while preparing is refused, and clears it without resubmitting once an updated callback prepares", () => {
    const refuse = vi.fn<(hostId: string) => boolean>(() => false);
    const accept = vi.fn<(hostId: string) => boolean>(() => true);
    stageDraftHandoff();
    const view = render(<DraftHandoff prepareHandoff={refuse} />);

    expect(refuse).toHaveBeenCalledWith(NEW_HOST);
    expect(readStagedSandbox(SURFACE)?.phase).toBe("handoff");

    view.rerender(<DraftHandoff prepareHandoff={accept} />);

    expect(accept).toHaveBeenCalledWith(NEW_HOST);
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });
});
