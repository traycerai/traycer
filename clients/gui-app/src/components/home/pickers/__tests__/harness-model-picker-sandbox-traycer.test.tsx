/**
 * A sandbox refusal's "Choose a model" on a host that has Traycer off: the
 * picker opens on what sandboxes run, and Traycer's rows come from the cloud's
 * Traycer catalog, never from the picker host's own harness list, which has
 * no Traycer models to give. Choosing one picks Traycer and that model.
 *
 * This renders the whole `HarnessModelPicker` with the host-backed hooks
 * mocked at their boundaries, as `team-sandbox-harness-rail.test.tsx` does,
 * and opens it the way the refusal does.
 */
import { isMac } from "@/lib/keybindings/platform";
import { matchDigitAction } from "@/lib/keybindings/dispatch";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { useComposerPackGate } from "@/components/home/hooks/use-composer-pack-gate";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import type { TraycerProfileScope } from "@traycer/protocol/host/traycer-account-profile";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  within,
  render,
  screen,
} from "@testing-library/react";
import { Fragment, type Key, type ReactNode } from "react";
import type {
  HarnessOption,
  ModelOption,
} from "@/components/home/data/landing-options";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { resetPaneActivationFocusIntentsForTests } from "@/components/epic-canvas/pane-activation";

interface CatalogHarness extends HarnessOption {
  readonly models: ReadonlyArray<ModelOption>;
  readonly modelsLoading: boolean;
  readonly modelsError: Error | null;
}

interface QueryActivity {
  readonly enabled: boolean;
  readonly subscribed: boolean;
}

interface MockHostClient {
  readonly id: string;
  getActiveHostId(): string | null;
  getActiveHost(): { readonly websocketUrl: string | null } | null;
}

const mocks = vi.hoisted(() => ({
  computer: null as AccountHost | null,
  scope: undefined as TraycerProfileScope | undefined,
  owner: { kind: "team", id: "team-a" },
  harnesses: [] as HarnessOption[],
  catalogHarnesses: [] as CatalogHarness[],
  /** The harness list's own failure, as a computer that sleeps leaves it. */
  catalogHarnessesError: null as Error | null,
  modelsByHarness: new Map<string, ReadonlyArray<ModelOption>>(),
  /** Every harness whose models the picker asked its HOST for. */
  hostModelReads: new Set<string>(),
  /** Harnesses whose `listModels` the host refuses (Traycer off there). */
  hostModelsRefused: new Set<string>(),
  /** Hosts the directory reads as unreachable. */
  unreachableHosts: new Set<string>(),
  cloud: {
    data: undefined as ReadonlyArray<ModelOption> | undefined,
    isPending: false,
    error: null as Error | null,
    enabled: [] as boolean[],
  },
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: [] }),
}));
vi.mock("@/hooks/sandboxes/use-on-team-sandbox", () => ({
  useHostOwner: (id: string | null) => (id === null ? null : mocks.owner),
  useHostOwnerTeamId: (): string | null => null,
}));

vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));

vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

// The cloud's Traycer catalog, `GET /api/traycer/models`.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: (enabled: boolean) => {
    mocks.cloud.enabled.push(enabled);
    return {
      data: mocks.cloud.data,
      isPending: mocks.cloud.isPending,
      error: mocks.cloud.error,
    };
  },
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/hooks/rate-limits/use-profile-usage-comparison", () => ({
  useProfileUsageComparison: (args: {
    readonly runTargetHostId: string | null;
  }) => ({ hostId: args.runTargetHostId, isReady: true, entries: new Map() }),
}));

vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  useProvidersEnsurePackForClient: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: (activity: QueryActivity) => ({
    data: activity.enabled ? { providers: [] } : undefined,
    isPending: false,
    isError: false,
    isFetching: false,
  }),
  useProvidersListForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => {
    if (client === null) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        isFetching: false,
      };
    }
    return {
      data: activity.enabled
        ? { providers: [], traycerProfileScope: mocks.scope }
        : undefined,
      isPending: false,
      isError: false,
      error: null,
      isFetching: false,
    };
  },
}));

vi.mock("@/hooks/providers/use-providers-set-profile-enabled-mutation", () => ({
  useProviderProfileEnablementPending: () => () => false,
  useProvidersSetProfileEnabledForClient: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null): MockHostClient => ({
    id: hostId ?? "default",
    getActiveHostId: () => hostId ?? "default",
    getActiveHost: () => ({ websocketUrl: "ws://127.0.0.1:59998/stream" }),
  }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: MockHostClient | null) => {
    const hostId = client?.getActiveHostId() ?? null;
    return {
      hostId,
      requestContextUserId: "user-1",
      isReady: hostId !== null,
      hasRpcEndpoint: true,
      canExecute: hostId !== null,
    };
  },
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: (hostId: string) => ({
    status: mocks.unreachableHosts.has(hostId) ? "unreachable" : "reachable",
    hostLabel: hostId,
    unavailability: null,
    basis: "directory",
    hostKind: "local",
  }),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "local",
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "local",
        kind: "local",
        label: "Local host",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:0",
      },
    ],
  }),
}));

// jsdom has no layout, so the virtualised list renders no rows: render them all.
vi.mock("react-virtuoso", () => ({
  Virtuoso: (props: {
    readonly id: string | undefined;
    readonly role: string | undefined;
    readonly totalCount: number | undefined;
    readonly computeItemKey:
      | ((index: number, item: undefined) => Key)
      | undefined;
    readonly itemContent:
      | ((index: number, item: undefined) => ReactNode)
      | undefined;
  }) => (
    <div id={props.id} role={props.role}>
      {Array.from({ length: props.totalCount ?? 0 }, (_unused, index) => (
        <Fragment key={props.computeItemKey?.(index, undefined) ?? index}>
          {props.itemContent?.(index, undefined)}
        </Fragment>
      ))}
    </div>
  ),
}));

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  harnessCatalogEntryNeedsRefresh: () => true,
  useGuiHarnessesQueryForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => {
    if (client === null) {
      return { data: undefined, isPending: true, isError: false, error: null };
    }
    return {
      data: activity.enabled ? { harnesses: mocks.harnesses } : undefined,
      isPending: false,
      isError: false,
      error: null,
    };
  },
  useGuiHarnessModelsQueryForClient: (
    client: MockHostClient | null,
    harnessId: string,
    _workingDirectory: string | null,
    activity: QueryActivity,
  ) => {
    if (client === null) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        refetch: () => Promise.resolve({ data: undefined }),
      };
    }
    if (activity.enabled) mocks.hostModelReads.add(harnessId);
    if (mocks.hostModelsRefused.has(harnessId)) {
      return {
        data: undefined,
        isPending: false,
        isError: true,
        error: new Error("PROVIDER_DISABLED"),
        refetch: () => Promise.resolve({ data: undefined }),
      };
    }
    return {
      data: activity.enabled
        ? { harnessId, models: mocks.modelsByHarness.get(harnessId) ?? [] }
        : undefined,
      isPending: false,
      isError: false,
      error: null,
      refetch: () => Promise.resolve({ data: undefined }),
    };
  },
  useGuiHarnessCommandsQuery: (
    _client: unknown,
    harnessId: string,
    _workingDirectories: ReadonlyArray<string>,
    activity: QueryActivity,
  ) => ({
    data: activity.enabled ? { harnessId, commands: [] } : undefined,
    isPending: false,
    error: null,
    refetch: () => Promise.resolve({ data: undefined }),
  }),
  useGuiHarnessCatalogForClient: (
    client: MockHostClient | null,
    _workingDirectory: string | null,
    activity: QueryActivity,
  ) => {
    if (client === null) {
      return {
        harnesses: [],
        harnessesLoading: false,
        harnessesError: null,
        modelsLoading: false,
      };
    }
    return {
      harnesses: activity.enabled ? mocks.catalogHarnesses : [],
      harnessesLoading: false,
      harnessesError: mocks.catalogHarnessesError,
      modelsLoading: false,
    };
  },
  useRefreshHarnessCatalogForClient: () => () => Promise.resolve(),
}));

import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { ComposerCallContext } from "@/components/layout/voice/composer-call-context";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  openActiveModelPickerForHarness,
  resetActiveModelPickerForTests,
} from "@/lib/commands/active-model-picker-registry";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AsleepSandboxContext } from "@/lib/host/asleep-sandbox-context";

const HOST_ID = "host-a";

function harnessOption(
  id: HarnessOption["id"],
  label: string,
  available: boolean,
): HarnessOption {
  return {
    id,
    label,
    enabled: available,
    available,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: [...ALL_PERMISSION_MODES],
    nativeAutoJudge: false,
    availabilityPending: false,
    sandboxCredentialMode: "placeholder",
    sandboxCredentialNote: null,
  };
}

function model(
  harnessId: HarnessOption["id"],
  slug: string,
  label: string,
): ModelOption {
  return {
    harnessId,
    slug,
    label,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    deprecationNotice: null,
    metadata: {},
  };
}

const CLOUD_MODELS: ReadonlyArray<ModelOption> = [
  model("traycer", "traycer:claude-sonnet-5-5", "Claude Sonnet 5.5"),
  model("traycer", "traycer:gpt-6-1", "GPT 6.1"),
];

/** This computer: Codex ready, Traycer turned off, so it lists no Traycer model. */
function installHostWithTraycerOff(): void {
  const entries: ReadonlyArray<{
    readonly option: HarnessOption;
    readonly models: ReadonlyArray<ModelOption>;
  }> = [
    {
      option: harnessOption("codex", "Codex", true),
      models: [model("codex", "codex-main", "codex-main")],
    },
    { option: harnessOption("traycer", "Traycer", false), models: [] },
  ];
  mocks.harnesses = entries.map((entry) => entry.option);
  mocks.catalogHarnesses = entries.map((entry) => ({
    ...entry.option,
    models: entry.models,
    modelsLoading: false,
    modelsError: null,
  }));
  mocks.modelsByHarness = new Map(
    entries.map((entry) => [entry.option.id, entry.models]),
  );
}

const SANDBOX_HOST_ID = "sbx-t1-host";
const STAGED_SURFACE = "landing:window-1";
const STAGED_TARGET: StagedSandboxTarget = {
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

/** The person's Traycer pick, as the composer is seeded with it. */
const TRAYCER_PICK: ChatRunSettings = {
  ultracode: false,
  harnessId: "traycer",
  model: "traycer:claude-sonnet-5-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

/** A pick on a provider only the sandbox itself lists models for. */
const CLAUDE_PICK: ChatRunSettings = {
  ...TRAYCER_PICK,
  harnessId: "claude",
  model: "claude-opus",
};

const CODEX_PICK: ChatRunSettings = {
  ...TRAYCER_PICK,
  harnessId: "codex",
  model: "codex-main",
};

const OLD_MAC_NOTICE =
  "Old Mac runs an older Traycer. Update Traycer there to use it from here.";

/** The computers list, naming every computer as one below the minimum version. */
function listOldMac(): void {
  onTestFinished(resetHostConnectionRegistryForTest);
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => ({
        ...mockRemoteHostEntry,
        hostId,
        label: "Old Mac",
        version: "1.5.4",
      }),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

/**
 * A composer's own toolbar store, fed by the real hook, under the real picker:
 * the send runs on a sandbox that either is staged on this surface or rests
 * under this chat, or on the computer itself.
 */
function SandboxComposerPicker(props: {
  readonly hostId: string;
  readonly target: "staged" | "resting" | "computer";
  readonly pick: ChatRunSettings;
}): ReactNode {
  const store = useComposerToolbarStore(
    null,
    fallbackSeedSource(props.pick, null),
    null,
    {
      hostClient: mocks.computer?.client ?? null,
      hostId: props.hostId,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: props.target === "staged" ? STAGED_SURFACE : null,
      sendsToRestingSandbox: props.target === "resting",
      ...(props.target === "resting"
        ? { restingConfiguration: { kind: "personal" as const } }
        : {}),
    },
  );
  return (
    <HarnessModelPicker
      withUltracode={false}
      labelDisplay="responsive"
      store={store}
      maxModeContext={{ kind: "none" }}
      withServiceTier={false}
      withReasoning
      disabled={false}
      registerActivation
      createProfileHostId={null}
      runTargetHostId={props.hostId}
      profileAdmission={null}
      terminalLoginSurface={null}
      embedding={null}
    />
  );
}

function renderSandboxComposerPicker(
  hostId: string,
  target: "staged" | "resting" | "computer",
  pick: ChatRunSettings,
): void {
  render(
    <SurfaceActivityProvider active>
      <TooltipProvider delayDuration={0}>
        <SandboxComposerPicker hostId={hostId} target={target} pick={pick} />
      </TooltipProvider>
    </SurfaceActivityProvider>,
  );
}

describe("a Traycer pick sent to a sandbox, labelled and listed from the cloud catalog", () => {
  beforeEach(() => {
    installHostWithTraycerOff();
    mocks.catalogHarnessesError = null;
    mocks.hostModelReads.clear();
    mocks.hostModelsRefused = new Set(["traycer"]);
    mocks.unreachableHosts = new Set();
    mocks.cloud.data = CLOUD_MODELS;
    mocks.cloud.isPending = false;
    mocks.cloud.error = null;
    mocks.cloud.enabled = [];
    useStagedSandboxStore.setState({ bySurface: {} });
    useComposerHarnessMemoryStore.getState().resetForTests();
  });
  afterEach(() => {
    cleanup();
    mocks.hostModelsRefused = new Set();
    mocks.unreachableHosts = new Set();
    useStagedSandboxStore.setState({ bySurface: {} });
    resetActiveModelPickerForTests();
    resetPaneActivationFocusIntentsForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
  });

  // OBS 10: the Start page with a sandbox staged, on a host with Traycer off.
  it("names a staged sandbox's Traycer model on the chip while the picker host refuses Traycer", async () => {
    useStagedSandboxStore.getState().stage(STAGED_SURFACE, STAGED_TARGET);

    renderSandboxComposerPicker(HOST_ID, "staged", TRAYCER_PICK);

    expect(
      await screen.findByRole("button", { name: /^Claude Sonnet 5\.5/ }),
    ).toBeTruthy();
    expect(screen.queryByText("Select model")).toBeNull();
    expect(mocks.hostModelReads.has("traycer")).toBe(false);
  });

  it("names a resting chat's Traycer model, and lists the cloud's rows rather than calling the sandbox offline", async () => {
    mocks.unreachableHosts = new Set([SANDBOX_HOST_ID]);

    renderSandboxComposerPicker(SANDBOX_HOST_ID, "resting", TRAYCER_PICK);

    fireEvent.click(
      await screen.findByRole("button", { name: /^Claude Sonnet 5\.5/ }),
    );
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.queryByText(`${SANDBOX_HOST_ID} is offline`)).toBeNull();
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      expect.stringContaining("Claude Sonnet 5.5"),
      expect.stringContaining("GPT 6.1"),
    ]);
  });

  it("waits on the cloud's rows for a resting chat, never calling the sandbox offline", async () => {
    mocks.unreachableHosts = new Set([SANDBOX_HOST_ID]);
    mocks.cloud.data = undefined;
    mocks.cloud.isPending = true;

    renderSandboxComposerPicker(SANDBOX_HOST_ID, "resting", TRAYCER_PICK);
    act(() => {
      expect(openActiveModelPickerForHarness("traycer", null)).toBe(true);
    });
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.getByText("Loading models")).toBeTruthy();
    expect(screen.queryByText(`${SANDBOX_HOST_ID} is offline`)).toBeNull();
  });

  it("names a resting chat's own model with no list to read, and says when models are listed", async () => {
    mocks.unreachableHosts = new Set([SANDBOX_HOST_ID]);
    mocks.harnesses = [];
    mocks.catalogHarnesses = [];
    mocks.catalogHarnessesError = new Error("HOST_UNAVAILABLE");

    renderSandboxComposerPicker(SANDBOX_HOST_ID, "resting", CLAUDE_PICK);

    fireEvent.click(
      await screen.findByRole("button", { name: /^claude-opus/ }),
    );
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.queryByText("Select model")).toBeNull();
    expect(screen.queryByText("Couldn't load providers")).toBeNull();
    expect(
      screen.getByText("Models are listed once this sandbox is running."),
    ).toBeTruthy();
  });

  it("says when a sandbox on its way lists its models, and why refresh is off", async () => {
    const sentence = "Models are listed once this sandbox is running.";
    // Seen a moment ago, so still dialable.
    mocks.harnesses = [];
    mocks.catalogHarnesses = [];

    render(
      <AsleepSandboxContext
        value={{
          hostId: SANDBOX_HOST_ID,
          name: "test-box",
          listsFromIt: true,
          start: null,
        }}
      >
        <SurfaceActivityProvider active>
          <TooltipProvider delayDuration={0}>
            <SandboxComposerPicker
              hostId={SANDBOX_HOST_ID}
              target="resting"
              pick={CLAUDE_PICK}
            />
          </TooltipProvider>
        </SurfaceActivityProvider>
      </AsleepSandboxContext>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^claude-opus/ }),
    );
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.getByText(sentence)).toBeTruthy();
    const refresh = screen.getByRole("button", { name: /refresh/i });
    expect(refresh.getAttribute("aria-label")).toContain(sentence);
    expect(refresh.hasAttribute("disabled")).toBe(true);
  });

  it.each([
    {
      list: "only the sandbox has",
      pick: CLAUDE_PICK,
      listed: false,
      starts: 1,
    },
    { list: "Traycer cloud has", pick: TRAYCER_PICK, listed: true, starts: 0 },
  ])(
    "starts the sleeping sandbox only for a list $list, and only once opened",
    async ({ pick, listed, starts }) => {
      if (!listed) {
        mocks.harnesses = [];
        mocks.catalogHarnesses = [];
      }
      const start = vi.fn<() => void>();

      render(
        <AsleepSandboxContext
          value={{
            hostId: SANDBOX_HOST_ID,
            name: "test-box",
            listsFromIt: true,
            start,
          }}
        >
          <SurfaceActivityProvider active>
            <TooltipProvider delayDuration={0}>
              <SandboxComposerPicker
                hostId={SANDBOX_HOST_ID}
                target="resting"
                pick={pick}
              />
            </TooltipProvider>
          </SurfaceActivityProvider>
        </AsleepSandboxContext>,
      );
      const chip = await screen.findByRole("button", {
        name: listed ? /^Claude Sonnet 5\.5/ : /^claude-opus/,
      });
      expect(start).not.toHaveBeenCalled();

      fireEvent.click(chip);
      await screen.findByRole("textbox", { name: /^Search/ });

      expect(start).toHaveBeenCalledTimes(starts);
    },
  );

  it.each([
    { list: "fails", data: undefined, error: new Error("cloud list failed") },
    { list: "is empty", data: [], error: null },
  ])(
    "starts no sleeping sandbox for a Traycer picker when the cloud's list $list",
    async ({ data, error }) => {
      mocks.cloud.data = data;
      mocks.cloud.error = error;
      const start = vi.fn<() => void>();

      render(
        <AsleepSandboxContext
          value={{
            hostId: SANDBOX_HOST_ID,
            name: "test-box",
            listsFromIt: true,
            start,
          }}
        >
          <SurfaceActivityProvider active>
            <TooltipProvider delayDuration={0}>
              <ComposerCallContext
                value={{
                  epicId: "epic-1",
                  chatId: "existing-chat",
                  hostId: SANDBOX_HOST_ID,
                }}
              >
                <SandboxComposerPicker
                  hostId={SANDBOX_HOST_ID}
                  target="resting"
                  pick={TRAYCER_PICK}
                />
              </ComposerCallContext>
            </TooltipProvider>
          </SurfaceActivityProvider>
        </AsleepSandboxContext>,
      );
      act(() => {
        expect(
          openActiveModelPickerForHarness(
            "traycer",
            "chat:epic-1:existing-chat",
          ),
        ).toBe(true);
      });
      await screen.findByRole("textbox", { name: /^Search/ });

      expect(start).not.toHaveBeenCalled();
    },
  );

  it("keeps the models and their refresh on a connected computer that runs an older Traycer", async () => {
    listOldMac();
    onTestFinished(resetNegotiatedManifests);
    recordNegotiatedHostMethods(HOST_ID, BASE_COMPUTER_METHODS);

    renderSandboxComposerPicker(HOST_ID, "computer", CODEX_PICK);
    fireEvent.click(await screen.findByRole("button", { name: /^codex-main/ }));
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.queryByText(OLD_MAC_NOTICE)).toBeNull();
    expect(
      screen.getByRole("button", { name: /refresh/i }).hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([expect.stringContaining("codex-main")]);
  });

  it("says that a computer needs an update instead of failing to load its providers", async () => {
    listOldMac();
    mocks.harnesses = [];
    mocks.catalogHarnesses = [];
    mocks.catalogHarnessesError = new Error("Host update needed");

    renderSandboxComposerPicker(HOST_ID, "computer", CLAUDE_PICK);
    fireEvent.click(await screen.findByRole("button", { name: /model/i }));
    await screen.findByRole("textbox", { name: /^Search/ });

    expect(screen.queryByText("Couldn't load providers")).toBeNull();
    expect(screen.getByText(OLD_MAC_NOTICE)).toBeTruthy();
  });
});

describe("Traycer payers in the composer", () => {
  beforeEach(() => {
    const prior = useAuthStore.getState();
    const computer = createAccountHost({});
    mocks.computer = computer;
    mocks.scope = "personal-and-seats";
    const option = harnessOption("traycer", "Traycer", true);
    mocks.harnesses = [option];
    mocks.catalogHarnesses = [
      {
        ...option,
        models: CLOUD_MODELS,
        modelsLoading: false,
        modelsError: null,
      },
    ];
    mocks.modelsByHarness = new Map([["traycer", CLOUD_MODELS]]);
    installPayers(computer.hostId, birch);
    onTestFinished(() => {
      computer.queryClient.clear();
      useAuthStore.setState(prior);
      mocks.computer = null;
      mocks.scope = undefined;
    });
  });
  afterEach(() => {
    cleanup();
    resetActiveModelPickerForTests();
    resetPaneActivationFocusIntentsForTests();
  });
  function computer() {
    if (!mocks.computer) throw new Error("missing computer");
    return mocks.computer;
  }
  function composer(profileId: string | null, surface: "chat" | "new") {
    const { client, hostId } = computer();
    const settings = { ...TRAYCER_PICK, profileId };
    return renderHook(() => {
      const store = useComposerToolbarStore(
        null,
        surface === "chat"
          ? { kind: "authoritative", settings }
          : fallbackSeedSource(settings, client),
        null,
        {
          hostClient: client,
          hostId,
          defaultsSignedOutAccount: surface === "new",
          chatLineCarriesAutoMode: null,
          ultracodeCarried: false,
          stagedSurfaceKey: null,
          sendsToRestingSandbox: false,
        },
      );
      const gate = useComposerPackGate(
        store,
        { hostId, client },
        "traycer",
        true,
      );
      return { store, gate };
    });
  }
  async function openPicker(profileId: string | null) {
    renderSandboxComposerPicker(computer().hostId, "computer", {
      ...TRAYCER_PICK,
      profileId,
    });
    fireEvent.click(screen.getByRole("button", { name: /^Claude Sonnet/ }));
    await screen.findByRole("textbox", { name: /^Search/ });
  }
  async function openAccounts(label: string) {
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Paid by: " + label }),
      { button: 0, ctrlKey: false },
    );
    return within(await screen.findByRole("menu"));
  }

  it("offers only Personal and seated teams without sign-in controls", async () => {
    await openPicker(null);
    const menu = await openAccounts("Birch");
    expect(
      menu
        .getAllByRole("menuitem")
        .map((row) => row.getAttribute("aria-label") ?? row.textContent)
        .sort(),
    ).toEqual(["Atlas", "Birch", "Keyboard shortcuts", "Personal"]);
    expect(
      menu.queryByRole("button", {
        name: /sign in|add |rename|delete|folder|sync|manage profiles|controls/i,
      }),
    ).toBeNull();
    fireEvent.click(menu.getByRole("menuitem", { name: /^Atlas/ }));
    expect(screen.getByRole("button", { name: "Paid by: Atlas" })).toBeTruthy();
  });
  it("offers just the owning team on a team computer", async () => {
    mocks.scope = "owner-team";
    await openPicker(null);
    const menu = await openAccounts("Atlas");
    expect(
      menu
        .getAllByRole("menuitem")
        .map((row) => row.getAttribute("aria-label") ?? row.textContent),
    ).toEqual(["Atlas", "Keyboard shortcuts"]);
  });
  it("hides the account picker on an older computer", async () => {
    recordNegotiatedHostManifest(computer().hostId, {
      "providers.list": { major: 10, minor: 25 },
    });
    mocks.scope = undefined;
    await openPicker(null);
    expect(screen.queryByRole("button", { name: /^Paid by:/ })).toBeNull();
    expect(composer(null, "chat").result.current.gate.blocked).toBe(false);
  });
  it.each(["older", "unknown"])(
    "offers accounts in a sleeping sandbox only when compatible or unknown (%s)",
    async (version) => {
      if (version === "older")
        recordNegotiatedHostManifest(SANDBOX_HOST_ID, {
          "providers.list": { major: 10, minor: 25 },
        });
      renderSandboxComposerPicker(SANDBOX_HOST_ID, "resting", TRAYCER_PICK);
      fireEvent.click(
        await screen.findByRole("button", { name: /^Claude Sonnet/ }),
      );
      await screen.findByRole("textbox", { name: /^Search/ });
      if (version === "older")
        expect(screen.queryByRole("button", { name: /^Paid by:/ })).toBeNull();
      else
        expect(
          (await openAccounts("Birch")).getByRole("menuitem", {
            name: /^Atlas/,
          }),
        ).toBeTruthy();
    },
  );
  it("holds Send only for unnamed chats while the account list is loading", () => {
    mocks.scope = undefined;
    expect(composer(null, "chat").result.current.gate.blocked).toBe(true);
    expect(
      composer("traycer:team:team-a", "chat").result.current.gate.blocked,
    ).toBe(false);
  });
  it("keeps an unavailable team visible and blocks Send without exposing its id", async () => {
    const removed = "traycer:team:no-seat";
    const { result } = composer(removed, "chat");
    expect(result.current.gate).toMatchObject({
      blocked: true,
      hint: "Choose another account to continue.",
    });
    expect(result.current.store.getState().selection.profileId).toBe(removed);
    await openPicker(removed);
    const menu = await openAccounts("Team");
    expect(document.body.textContent).not.toContain("no-seat");
    fireEvent.click(menu.getByRole("menuitem", { name: "Keyboard shortcuts" }));
    const row = menu.getByRole("menuitem", { name: /^Team/ });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("Choose another account to continue.");
    expect(within(row).queryByTestId(/^model-profile-digit-/)).toBeNull();
    const memory = () =>
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness;
    const before = memory();
    fireEvent.click(row);
    const digit = (n: number) =>
      matchDigitAction(
        new KeyboardEvent("keydown", {
          code: "Digit" + n,
          metaKey: isMac(),
          ctrlKey: !isMac(),
          shiftKey: true,
        }),
      );
    act(() => {
      expect(digit(4)?.run()).toBe(false);
    });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(memory()).toEqual(before);
    for (const [index, name] of ["Personal", "Atlas", "Birch"].entries()) {
      expect(
        within(
          menu.getByRole("menuitem", { name: new RegExp("^" + name) }),
        ).getByTestId("model-profile-digit-" + (index + 1)),
      ).toBeTruthy();
    }
    act(() => {
      expect(digit(2)?.run()).toBe(true);
    });
    expect(screen.getByRole("button", { name: "Paid by: Atlas" })).toBeTruthy();
  });
  it("disables the named payer while its roster loads", async () => {
    mocks.scope = undefined;
    await openPicker("traycer:team:no-seat");
    const menu = await openAccounts("Team");
    const row = menu.getByRole("menuitem", { name: /^Team/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("Loading accounts");
  });
  it("uses a composer pick before its seed, then explicit memory, eligible Settings and Personal", () => {
    const memory = useComposerHarnessMemoryStore.getState();
    const first = composer(null, "new");
    expect(first.result.current.store.getState().selection.profileId).toBe(
      "traycer:team:team-b",
    );
    act(() =>
      first.result.current.store.getState().setPermission("full_access"),
    );
    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness
        .traycer,
    ).toBeUndefined();
    first.unmount();
    act(() => {
      useAccountContextStore.setState({
        accountContext: { type: "TEAM", teamId: "no-seat" },
      });
    });
    const fresh = composer(null, "new");
    expect(fresh.result.current.store.getState().selection.profileId).toBe(
      "traycer:personal",
    );
    act(() =>
      memory.recordExplicitProfilePick("traycer", "traycer:team:team-a"),
    );
    expect(fresh.result.current.store.getState().selection.profileId).toBe(
      "traycer:team:team-a",
    );
    const seeded = composer("traycer:team:team-b", "new").result.current.store;
    expect(seeded.getState().selection.profileId).toBe("traycer:team:team-b");
    act(() => commitProfileSelection(seeded, "traycer:personal"));
    expect(seeded.getState().selection.profileId).toBe("traycer:personal");
    expect(fresh.result.current.store.getState().selection.profileId).toBe(
      "traycer:personal",
    );
  });
});
