import {
  beginSandboxRead,
  observeSandboxOperations,
} from "@/stores/sandboxes/unconfirmed-sandbox-operations";
import { appliedSettings } from "@/lib/sandboxes/__tests__/applied-settings";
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
import { sandboxMutationKeys } from "@/lib/query-keys";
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
  useMutation,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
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
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  SandboxCreateFetchResult,
  SandboxFetchResult,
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
  readStagedSandbox,
  stagedSandboxLineage,
  useStagedSandboxStore,
  type HandoffOwnerWatch,
  type StagedSandboxFailure,
  type StagedSandboxStep,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import type {
  StagedRunRequest,
  StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxSummaryFixture,
  sandboxOperationFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingScalarNoRatesCatalogue,
} from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";
import {
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { notEnoughCreditsLine } from "@/lib/sandboxes/sandbox-strings";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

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
  /** The setup line reads the catalogue for the selected shape. */
  getSandboxCatalogue:
    vi.fn<
      (
        context: SandboxCatalogueReadinessRequest | null,
      ) => Promise<SandboxCatalogueFetchResult>
    >(),
  /** The control plane's sandbox list, read while a create settles. */
  listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
  getSandbox: vi.fn<(sandboxId: string) => Promise<SandboxFetchResult>>(),
  /** The sandbox list rows the setup line prices a resting sandbox from. */
  sandboxes: null as SandboxSummary[] | null,
  /** When the listed rows answered; `0` is an answer older than any verb. */
  sandboxesAt: 0,
  /** The account's host directory, which names the new host once it dials. */
  findById: vi.fn<(hostId: string) => HostDirectoryEntry | null>(),
  repairHostIds: [] as string[],
  retrySupported: true,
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
      caller: { client: QueryClient; signal: AbortSignal },
      binding: unknown,
      hostId: string,
      gesture: SandboxVerbGesture | null,
    ) => Promise<SandboxWakeOutcome | null>
  >(() => Promise.resolve({ kind: "failed", detail: "Test wake stopped" })),
}));

vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: () => ({
    request: (method: string) =>
      method === "environment.status"
        ? mocks.environmentStatus()
        : Promise.reject(new Error(`unexpected ${method}`)),
  }),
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
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    auth: {
      ...({
        getAccountGeneration: () => 0,
        createSandbox: mocks.createSandbox,
        listSandboxes: mocks.listSandboxes,
        getSandboxCatalogue: mocks.getSandboxCatalogue,
        getTeamEnvironment: () =>
          Promise.reject(new Error("Unexpected team environment request")),
        runSandboxVerb: () =>
          Promise.reject(new Error("Unexpected sandbox lifecycle request")),
      } satisfies StagedSandboxRunDeps["auth"] &
        Pick<AuthService, "getSandboxCatalogue">),
      // An unanswered Stop's Check again reads the sandbox the list omits.
      getSandbox: mocks.getSandbox,
    },
    directory: { refresh: () => Promise.resolve(), findById: mocks.findById },
  }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: mocks.user }),
}));
// The setup line reads readiness through the real catalogue query options.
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
            data: { sandboxes: mocks.sandboxes },
            dataUpdatedAt: mocks.sandboxesAt,
          },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: (sandboxId: string) =>
    useMutation({
      mutationKey: sandboxMutationKeys.verb(sandboxId),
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

/** The new sandbox {@link stageCreated} stages. */
const CREATED_TARGET: Extract<StagedSandboxTarget, { kind: "new" }> = {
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
};

function stageCreated(
  step: StagedSandboxStep,
  failure: StagedSandboxFailure | null,
): void {
  stageCreatedOn(CREATED_TARGET, step, failure);
}

function stageCreatedOn(
  target: StagedSandboxTarget,
  step: StagedSandboxStep,
  failure: StagedSandboxFailure | null,
): void {
  const store = useStagedSandboxStore.getState();
  store.stage(SURFACE, target);
  store.begin(SURFACE, false, Date.now(), false);
  store.report(SURFACE, {
    createdSandboxId: "sbx-1",
    createdHostId: NEW_HOST,
    step,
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

function Harness(props: {
  readonly openTerminal: (
    target: TerminalLaunchTarget,
    provenance: NestedFocusProvenance,
  ) => void;
}) {
  const send = useStagedSandboxSend({
    surfaceKey: SURFACE,
    terminal: { epicId: "epic-1", open: props.openTerminal },
    taskId: "epic-1",
    ownerId: null,
    claimsSend: false,
    chooseAnotherHostLabel: "Use This computer",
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness openTerminal={openTerminal} />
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
  mocks.sandboxes = null;
  mocks.sandboxesAt = 0;
  localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  mocks.runStagedSandbox.mockReset();
  mocks.runStagedSandbox.mockImplementation(() => Promise.resolve());
  mocks.createSandbox.mockReset();
  mocks.listSandboxes.mockReset();
  mocks.getSandbox.mockReset();
  mocks.getSandbox.mockRejectedValue(new Error("Unexpected sandbox read"));
  mocks.getSandboxCatalogue.mockReset();
  mocks.getSandboxCatalogue.mockImplementation(() =>
    Promise.resolve({ kind: "ok", catalogue: mocks.catalogue ?? LADDER }),
  );
  mocks.findById.mockReset();
  mocks.repairMutate.mockClear();
  mocks.repairHostIds.length = 0;
  mocks.retrySupported = true;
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
  latestSend = null;
  latestRunner = null;
});

describe("useStagedSandboxSend's setup line", () => {
  it("opens a folderless terminal on the new host from the Booting step", () => {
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

  it("keeps Cancel and the host choice beside an unanswered Stop without offering Stop again", () => {
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    useStagedSandboxStore.getState().report(SURFACE, { sendTaken: true });
    listCreatedAwake();
    const client = new QueryClient();
    observeSandboxOperations(
      client,
      useAuthStore.getState().contextMetadata?.userId ?? null,
      [
        sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: "awake",
          operation: sandboxOperationFixture({
            state: "awake",
            evidence: { verb: "stop", result: "unproved", cause: null },
          }),
        }),
      ],
      beginSandboxRead(),
    );
    render(
      <QueryClientProvider client={client}>
        <Harness openTerminal={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Cannot confirm yet")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-open-terminal")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-retry-applying")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-cancel")).toBeDefined();
    expect(
      screen.getByTestId("sandbox-setup-choose-another-host"),
    ).toBeDefined();
    expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
  });

  it("reads a sandbox the list omits when Check again checks an unanswered Stop", async () => {
    stageCreated("applying", { kind: "settings", code: "SBX-0520" });
    useStagedSandboxStore.getState().report(SURFACE, { sendTaken: true });
    listCreatedAwake();
    const client = new QueryClient();
    observeSandboxOperations(
      client,
      useAuthStore.getState().contextMetadata?.userId ?? null,
      [
        sandboxSummaryFixture({
          id: "sbx-1",
          hostId: NEW_HOST,
          state: "awake",
          operation: sandboxOperationFixture({
            state: "awake",
            evidence: { verb: "stop", result: "unproved", cause: null },
          }),
        }),
      ],
      beginSandboxRead(),
    );
    mocks.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    mocks.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: sandboxSummaryFixture({
        id: "sbx-1",
        hostId: NEW_HOST,
        state: "stopped",
      }),
    });
    render(
      <QueryClientProvider client={client}>
        <Harness openTerminal={vi.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    await waitFor(() => expect(mocks.getSandbox).toHaveBeenCalledWith("sbx-1"));
    await waitFor(() =>
      expect(screen.queryByText("Cannot confirm yet")).toBeNull(),
    );
    expect(mocks.runVerb).not.toHaveBeenCalled();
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
    expect(
      within(failure).getByRole("button", { name: "Details" }),
    ).toBeDefined();
    expect(readStagedSandbox(SURFACE)).not.toBeNull();
  });

  describe("Stop while a start or resume is under way", () => {
    it("keeps Stop available through settings and delivery", () => {
      stageCreated("booting", null);
      listCreatedAwake();
      mount(vi.fn());
      expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
      expect(
        screen.getByTestId("sandbox-setup-line-toggle").textContent,
      ).toContain("Waiting for the sandbox…");

      for (const step of ["applying", "delivering"] as const) {
        act(() => {
          useStagedSandboxStore.getState().report(SURFACE, {
            step,
            startedAt: Date.now() - 300_000,
          });
        });
        expect(screen.getByTestId("sandbox-setup-stop")).toBeDefined();
        const title = screen.getByTestId("sandbox-setup-line-toggle");
        expect(title.textContent).toContain(
          step === "applying"
            ? "Applying settings…"
            : "Waiting for the sandbox…",
        );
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
            <Harness openTerminal={vi.fn()} />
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
        ).toContain("Applying settings…");

        // The verb's reply is still out; a list answer after it reads awake.
        mocks.sandboxesAt = Date.now();
        view.rerender(
          <QueryClientProvider client={client}>
            <Harness openTerminal={vi.fn()} />
          </QueryClientProvider>,
        );
        expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();
        expect(
          screen.getByTestId("sandbox-setup-line-toggle").textContent,
        ).toContain("Applying settings…");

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
          <Harness openTerminal={vi.fn()} />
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

  it("keeps the waiting line unchanged for hours while creating", () => {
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
    vi.useFakeTimers();
    try {
      mount(vi.fn());

      act(() => {
        latestSend?.intercept(null);
        store.begin(SURFACE, false, Date.now(), false);
      });

      expect(
        screen.getByTestId("sandbox-setup-line-toggle").textContent,
      ).toContain("Waiting for the sandbox…");
      act(() => {
        vi.advanceTimersByTime(4 * 60 * 60 * 1000);
      });
      const title = screen.getByTestId("sandbox-setup-line-toggle").textContent;
      expect(title).toContain("Waiting for the sandbox…");
      expect(title).not.toMatch(/longer|\d+:\d+/);
      expect(screen.queryByText("Keep waiting")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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
  /** A create the server refused before making anything. */
  function stageRefused(failure: StagedSandboxFailure): void {
    stageRefusedOn(CREATED_TARGET, failure);
  }

  function stageRefusedOn(
    target: StagedSandboxTarget,
    failure: StagedSandboxFailure,
  ): void {
    stageCreatedOn(target, "creating", failure);
    useStagedSandboxStore.getState().report(SURFACE, {
      createdSandboxId: null,
      createdHostId: null,
    });
  }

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
      stageRefusedOn(
        {
          ...CREATED_TARGET,
          shape: { ...CREATED_TARGET.shape, diskMb: 30_720 },
        },
        { kind: "credits", shortfallMc: 100 },
      );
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
      stageRefusedOn(
        {
          ...CREATED_TARGET,
          shape: {
            ...CREATED_TARGET.shape,
            cpus: 4,
            memoryMb: 8_192,
            diskMb: 51_200,
          },
        },
        { kind: "credits", shortfallMc: 100 },
      );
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

  it("checks a create whose answer never came under its own key", () => {
    stageRefused({ kind: "unconfirmed" });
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
  expect(text).not.toContain("Compute is charged while it is awake.");
  expect(text).not.toContain("Nothing was charged");
  expect(text).not.toContain("Nothing was billed");
}

describe("useStagedSandboxSend's setup line prices and names what it stages", () => {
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

  function detail(): string {
    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    return screen.getByTestId("sandbox-setup-line-detail").textContent;
  }

  /** The detail opens automatically on failure. */
  function shownDetail(): string {
    return screen.getByTestId("sandbox-setup-line-detail").textContent;
  }

  it.each([
    {
      size: "fixed",
      state: "suspended" as const,
      row: { priceMcPerHour: { awakeMc: 210, suspendedMc: 4, stoppedMc: 2 } },
      line: "$0.21",
    },
    {
      // A 2/4 start on the 50 GB default disk, last awake at 4/8.
      size: "grown",
      state: "suspended" as const,
      row: {
        cpus: 2,
        memoryMb: 4_096,
        diskMb: 51_200,
        grows: { cpus: 16, memoryMb: 65_536 },
        priceMcPerHour: {
          awakeMc: 263,
          suspendedMc: 7,
          stoppedMc: 7,
          offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
        },
      },
      line: "$0.14–$1.44",
    },
  ])(
    "prices a resting sandbox of a $size size from its list row, exactly",
    ({ row, line, state }) => {
      mocks.sandboxes = [
        sandboxSummaryFixture({
          id: "sbx-distractor",
          state: "suspended",
          priceMcPerHour: { awakeMc: 210, suspendedMc: 4, stoppedMc: 2 },
        }),
        sandboxSummaryFixture({ id: "sbx-1", state, ...row }),
      ];
      stageExisting();
      mount(vi.fn());

      const text = detail();
      expect(text).toContain(`${line} an hour while awake · uses your credits`);
      expect(text).not.toContain("Billed by the hour");
      expect(text).not.toContain("from $");
    },
  );

  it("shows the 200 GB range on a staged create's setup line", () => {
    mocks.catalogue = autoSizingCatalogue();
    stageCreatedOn(
      {
        ...CREATED_TARGET,
        shape: {
          ...CREATED_TARGET.shape,
          cpus: 4,
          memoryMb: 8_192,
          diskMb: 204_800,
          region: "us-east",
        },
      },
      "booting",
      null,
    );
    mount(vi.fn());

    expect(detail()).toContain(
      "$0.28–$1.47 an hour while awake · uses your credits",
    );
  });

  it("uses a selected alternate region's rates on the staged setup line", () => {
    const [provider] = autoSizingCatalogue().providers;
    const [east] = provider.regions;
    mocks.catalogue = autoSizingCatalogueWithRegions([
      east,
      autoSizingAlternateRegion(),
    ]);
    stageCreatedOn(
      {
        ...CREATED_TARGET,
        shape: {
          ...CREATED_TARGET.shape,
          cpus: 4,
          memoryMb: 8_192,
          diskMb: 204_800,
          region: "us-west",
        },
      },
      "booting",
      null,
    );
    mount(vi.fn());

    expect(detail()).toContain(
      "$0.32–$1.64 an hour while awake · uses your credits",
    );
  });

  it("shows a scalar exact quote without unit rates or an offer on a staged create", () => {
    mocks.catalogue = autoSizingScalarNoRatesCatalogue();
    stageCreated("booting", null);
    mount(vi.fn());

    expect(detail()).toContain("$0.14 an hour while awake · uses your credits");
  });

  it("says the hour is billed, unpriced, when the row names no rate", () => {
    mocks.sandboxes = [
      sandboxSummaryFixture({ id: "sbx-1", priceMcPerHour: null }),
    ];
    stageExisting();
    mount(vi.fn());

    expect(detail()).toContain("Billed by the hour while awake");
  });

  it.each(["applying", "delivering"] as const)(
    "says no cost sentence at all when the sandbox failed at %s",
    (step) => {
      stageExisting();
      useStagedSandboxStore.getState().report(SURFACE, {
        step,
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
    stageCreatedOn(
      {
        ...CREATED_TARGET,
        shape: { ...CREATED_TARGET.shape, region: "mars-central-9" },
      },
      "creating",
      { kind: "shape" },
    );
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

describe("useStagedSandboxSend when its sandbox rested on its own", () => {
  function listCreated(
    state: "suspended" | "stopped" | "released" | "awake",
  ): void {
    mocks.sandboxes = [
      sandboxSummaryFixture({ id: "sbx-1", hostId: NEW_HOST, state }),
    ];
  }

  it.each(["applying", "woken"] as const)(
    "goes back to staged with its key and target kept when the sandbox rests during %s",
    async (step) => {
      stageCreated(step, null);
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
      expect(document.body.textContent).not.toContain("compute is charged");
    },
  );

  it("keeps the draft and ends the wait when the run finds a rest before the list catches up", async () => {
    stageCreated("booting", { kind: "rested" });
    const key = readStagedSandbox(SURFACE)?.clientRequestId;
    listCreated("awake");
    mount(vi.fn());
    await waitFor(() =>
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "staged",
        clientRequestId: key,
        createdSandboxId: "sbx-1",
        failure: null,
      }),
    );
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    expect(screen.queryByText("Waiting for the sandbox…")).toBeNull();
    expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
  });

  it.each(["suspended", "stopped", "released"] as const)(
    "hands the draft back when its wake lands at rest, %s",
    async (state) => {
      stageCreated("booting", { kind: "rested" });
      listCreated(state);
      mount(vi.fn());

      await waitFor(() => {
        expect(readStagedSandbox(SURFACE)?.phase).toBe("staged");
      });
      expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    },
  );

  it("keeps waiting while the same sandbox is awake", () => {
    stageCreated("applying", null);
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
    // taken as Check again or Retry takes it, never left to the fallback host.
    {
      stage: "timed out",
      failure: { kind: "unconfirmed" } as const,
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
      press: true,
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
      expected:
        "No room to start this sandbox right now. Try again in a few minutes.",
    },
    {
      state: "suspended",
      verb: "resume",
      rowFailureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
      returnedFailureCode: SANDBOX_RESUME_SLOT_UNAVAILABLE,
      expected:
        "No room to start this sandbox right now. Try again in a few minutes.",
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
        const wake = mocks.startSandboxWake.mock.calls[0];
        expect(wake[0].signal).toBeInstanceOf(AbortSignal);
        expect(wake.slice(2)).toEqual([NEW_HOST, "open-terminal"]);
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
          "No room to start this sandbox right now. Try again in a few minutes.",
        );
      }
    },
  );
});

/** A modal tab's composer: its line, its send and its phase 2. */
function TabComposer(props: {
  readonly tabId: string;
  readonly submit: () => boolean;
}) {
  const send = useStagedSandboxSend({
    surfaceKey: SURFACE,
    terminal: null,
    taskId: null,
    ownerId: props.tabId,
    claimsSend: true,
    chooseAnotherHostLabel: "Use This computer",
  });
  useStagedSandboxHandoff({
    surfaceKey: SURFACE,
    resolvedHostId: NEW_HOST,
    canSubmit: true,
    submit: props.submit,
    prepareHandoff: noPrepare,
    ownerId: props.tabId,
    watchOwner: ownerGoneOnUnmount,
  });
  return <>{send.line}</>;
}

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
    mocks.environmentStatus.mockResolvedValue(appliedSettings);
    const sandbox = sandboxSummaryFixture({ id: "sbx-1", hostId: NEW_HOST });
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
      expect(readStagedSandbox(SURFACE)?.failure?.kind).toBe("unconfirmed");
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

describe("a press while the browser refuses to store anything", () => {
  const REFUSALS = [
    {
      name: "a write that throws",
      setItem: () => {
        throw new Error("denied");
      },
    },
    {
      name: "full storage",
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    },
    { name: "a write that reads back empty", setItem: () => undefined },
  ];

  const RESTING_TARGET: StagedSandboxTarget = {
    kind: "existing",
    hostId: NEW_HOST,
    sandboxId: "sbx-1",
    name: "api-refactor",
    configuration: { kind: "personal" },
    verb: "resume",
  };

  // The toast queue outlives a test's DOM.
  afterEach(async () => {
    toast.dismiss();
    await waitFor(() =>
      expect(screen.queryByText("Couldn't save your draft.")).toBeNull(),
    );
  });

  function refuseStorage(setItem: () => void): void {
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(setItem);
    onTestFinished(() => spy.mockRestore());
  }

  async function expectOneNotice(): Promise<void> {
    expect(
      await screen.findAllByText("Couldn't save your draft."),
    ).toHaveLength(1);
    expect(
      screen.getAllByText("Copy your message before closing this window."),
    ).toHaveLength(1);
  }

  it.each([false, true])(
    "keeps another tab's private and ordinary drafts through a refused Open (pending edit %s)",
    async (pendingEdit) => {
      const drafts = useLandingDraftStore.getState();
      const id = drafts.createDraft(null);
      useLandingDraftStore.setState({ activeDraftId: id });
      const olderWindow = useLandingDraftStore.getState();
      const other = drafts.createDraft(null);
      const privateDraft = drafts.createDraft(null);
      drafts.setDraftIntro(privateDraft, {
        kind: "task",
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 5,
        accountId: null,
        hostId: null,
      });
      const name = persistKey(STORE_KEYS.landingDraft);
      const saved = [name, name + ":device-only"].map(
        (key) => [key, localStorage.getItem(key)] as const,
      );
      useLandingDraftStore.setState(olderWindow);
      for (const [key, value] of saved) {
        if (value === null) throw new Error("expected both kinds of drafts");
        localStorage.setItem(key, value);
      }
      if (pendingEdit) {
        const runtime = draftRuntimeRegistry.getOrHydrate(id);
        if (runtime === null)
          throw new Error("expected the composer to be open");
        runtime.setSnapshot(
          {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "an edit" }],
              },
            ],
          },
          null,
        );
      }
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      const real = localStorage.setItem.bind(localStorage);
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (key.startsWith(persistKey(STORE_KEYS.stagedSandboxSend)))
            throw new DOMException("full", "QuotaExceededError");
          real(key, value);
        });
      try {
        expect(startStagedTerminal(SURFACE, vi.fn()).kind).toBe("refused");
      } finally {
        refused.mockRestore();
      }
      await useLandingDraftStore.persist.rehydrate();
      const restored = useLandingDraftStore.getState().drafts;
      expect(restored.find((row) => row.id === privateDraft)?.intro?.kind).toBe(
        "task",
      );
      expect(restored.some((row) => row.id === other)).toBe(true);
      if (pendingEdit)
        expect(
          JSON.stringify(restored.find((row) => row.id === id)?.content),
        ).toContain("an edit");
    },
  );

  it.each([
    ["gained", true],
    ["lost", false],
  ])(
    "moves the Open draft's only copy to match the intro it %s since storage last saw it",
    async (_change, private_) => {
      const drafts = useLandingDraftStore.getState();
      const id = drafts.createDraft(null);
      useLandingDraftStore.setState({ activeDraftId: id });
      const intro = {
        kind: "task" as const,
        environment: {
          id: "personal",
          bucket: "personal" as const,
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 5,
        accountId: null,
        hostId: null,
      };
      if (!private_) drafts.setDraftIntro(id, intro);
      const name = persistKey(STORE_KEYS.landingDraft);
      const keys = [name, name + ":device-only"];
      const stale = keys.map(
        (key) => [key, localStorage.getItem(key)] as const,
      );
      drafts.setDraftIntro(id, private_ ? intro : null);
      for (const [key, value] of stale)
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      const real = localStorage.setItem.bind(localStorage);
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (key.startsWith(persistKey(STORE_KEYS.stagedSandboxSend)))
            throw new DOMException("full", "QuotaExceededError");
          real(key, value);
        });
      try {
        expect(startStagedTerminal(SURFACE, vi.fn()).kind).toBe("refused");
      } finally {
        refused.mockRestore();
      }
      const stored = (key: string): boolean =>
        (localStorage.getItem(key) ?? "").includes(`"id":"${id}"`);
      expect([stored(name), stored(name + ":device-only")]).toEqual([
        !private_,
        private_,
      ]);
      await useLandingDraftStore.persist.rehydrate();
      const restored = useLandingDraftStore
        .getState()
        .drafts.find((row) => row.id === id);
      expect(restored?.intro?.kind).toBe(private_ ? "task" : undefined);
    },
  );

  it.each([
    ["gained", true],
    ["lost", false],
  ])(
    "keeps the Open draft's only copy when the write to the key matching the intro it %s is dropped",
    async (_change, private_) => {
      const drafts = useLandingDraftStore.getState();
      const id = drafts.createDraft(null);
      useLandingDraftStore.setState({ activeDraftId: id });
      const intro = {
        kind: "task" as const,
        environment: {
          id: "personal",
          bucket: "personal" as const,
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 5,
        accountId: null,
        hostId: null,
      };
      if (!private_) drafts.setDraftIntro(id, intro);
      const name = persistKey(STORE_KEYS.landingDraft);
      const destination = private_ ? name + ":device-only" : name;
      const stale = [name, name + ":device-only"].map(
        (key) => [key, localStorage.getItem(key)] as const,
      );
      drafts.setDraftIntro(id, private_ ? intro : null);
      for (const [key, value] of stale)
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      const real = localStorage.setItem.bind(localStorage);
      const dropped = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (key === destination) return;
          real(key, value);
        });
      try {
        expect(startStagedTerminal(SURFACE, vi.fn()).kind).toBe("refused");
      } finally {
        dropped.mockRestore();
      }
      await useLandingDraftStore.persist.rehydrate();
      expect(
        useLandingDraftStore.getState().drafts.some((row) => row.id === id),
      ).toBe(true);
    },
  );

  describe.each(REFUSALS)("with $name", ({ setItem }) => {
    it("keeps a Send on a staged sandbox in the composer and starts nothing", async () => {
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      mount(vi.fn());
      render(<Toaster />);
      refuseStorage(setItem);

      let taken = false;
      act(() => {
        taken = latestSend?.intercept(null) ?? false;
      });

      expect(taken).toBe(true);
      expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "staged",
        sendTaken: false,
      });
      await expectOneNotice();
    });

    it("refuses a restored Open terminal and opens nothing", async () => {
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      render(<Toaster />);
      refuseStorage(setItem);
      const start = vi.fn();

      expect(startStagedTerminal(SURFACE, start)).toEqual({ kind: "refused" });

      expect(start).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)?.openTerminal).toBe(false);
      await expectOneNotice();
    });

    it("refuses a restored wake's Retry and starts no wake, keeping the stage's key", async () => {
      useStagedSandboxStore.getState().stage(SURFACE, RESTING_TARGET);
      const key = useStagedSandboxStore
        .getState()
        .begin(SURFACE, false, Date.now(), false);
      useStagedSandboxStore.getState().report(SURFACE, {
        failure: { kind: "failed", code: "wake", step: "booting" },
      });
      mount(vi.fn());
      render(<Toaster />);
      refuseStorage(setItem);

      fireEvent.click(screen.getByRole("button", { name: /retry/i }));

      expect(mocks.runStagedSandbox).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        clientRequestId: key,
        failure: { kind: "failed", code: "wake" },
      });
      await expectOneNotice();
    });
  });
});

describe("a fresh New sandbox Send when the browser keeps only small writes", () => {
  const MESSAGE = "fix the login bug and keep every other test green. ".repeat(
    4,
  );
  const DRAFT_CONTENT = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: MESSAGE }] },
    ],
  };
  const REFUSALS = [
    {
      name: "only fits the draft before the debounced edit",
      refuses: (key: string) =>
        key.includes(persistKey(STORE_KEYS.landingDraft)),
      how: "old-row-only",
    },
    {
      name: "quota-fails every draft and stage record",
      refuses: (key: string) => key.length > 0,
      how: "throw",
    },
    {
      name: "silently drops only the draft record",
      refuses: (key: string) =>
        key.includes(persistKey(STORE_KEYS.landingDraft)),
      how: "silent",
    },
    {
      name: "silently drops only the stage record",
      refuses: (key: string) =>
        key.includes(persistKey(STORE_KEYS.stagedSandboxSend)),
      how: "silent",
    },
  ] as const;

  function draftNotices(): number {
    return toast
      .getHistory()
      .filter(
        (entry) =>
          "title" in entry && entry.title === "Couldn't save your draft.",
      ).length;
  }

  it.each(REFUSALS)(
    "keeps the draft and creates nothing when storage $name",
    async ({ refuses, how }) => {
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
      const drafts = useLandingDraftStore.getState();
      const draftId = drafts.createDraft(null);
      drafts.setDraftContent(
        draftId,
        { type: "doc", content: [{ type: "paragraph" }] },
        null,
      );
      const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
      if (runtime === null) throw new Error("expected a live draft");
      let draftSend: StagedSandboxSend | null = null;
      render(
        <QueryClientProvider client={new QueryClient()}>
          <DraftComposer
            draftId={draftId}
            submit={() => true}
            onSend={(send) => {
              draftSend = send;
            }}
          />
        </QueryClientProvider>,
      );
      const real = localStorage.setItem.bind(localStorage);
      const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          // Small writes are kept; only a real record is refused.
          if (value.length < 100 || !refuses(key)) {
            real(key, value);
            return;
          }
          if (how === "old-row-only") {
            const stored = localStorage.getItem(key);
            if (stored !== null && value.length <= stored.length + 100) {
              real(key, value);
              return;
            }
          }
          if (how !== "silent")
            throw new DOMException("full", "QuotaExceededError");
        });
      let taken = false;
      const noticesBefore = draftNotices();
      try {
        // Send can follow the paste before its debounced write.
        runtime.setSnapshot(DRAFT_CONTENT, null);
        act(() => {
          taken = draftSend?.intercept(null) ?? false;
        });
        await waitFor(() => expect(draftNotices() - noticesBefore).toBe(1));
      } finally {
        spy.mockRestore();
      }

      expect(taken).toBe(true);
      expect(mocks.createSandbox).not.toHaveBeenCalled();
      expect(mocks.startSandboxWake).not.toHaveBeenCalled();
      expect(readStagedSandbox(SURFACE)).toMatchObject({
        phase: "staged",
        sendTaken: false,
      });
      expect(
        useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
          ?.content,
      ).toEqual(DRAFT_CONTENT);
    },
  );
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
