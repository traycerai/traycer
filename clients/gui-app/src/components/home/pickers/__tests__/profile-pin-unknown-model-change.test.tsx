/**
 * A chat pinned to an account the host's settled list neither lists, aliases
 * nor reports removed keeps that pin through model and rail clicks; only an
 * explicit account row replaces it.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  Fragment,
  useEffect,
  useSyncExternalStore,
  type Key,
  type ReactNode,
} from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type {
  HarnessOption,
  ModelOption,
} from "@/components/home/data/landing-options";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";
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
  harnesses: [] as HarnessOption[],
  catalogHarnesses: [] as CatalogHarness[],
  modelsByHarness: new Map<string, ReadonlyArray<ModelOption>>(),
  onTeamSandbox: { current: false },
  providers: [] as ProviderCliState[],
  // `false`: the providers list has not answered yet.
  providersAnswered: true,
  providersVersion: 0,
  providersListeners: new Set<() => void>(),
}));

function useProvidersVersion(): void {
  useSyncExternalStore(
    (listener) => {
      mocks.providersListeners.add(listener);
      return () => mocks.providersListeners.delete(listener);
    },
    () => mocks.providersVersion,
  );
}

// Mocked: its host-options read needs the runner-host provider.
vi.mock("@/components/home/pickers/terminal-account-first-mention", () => ({
  TerminalAccountFirstMention: () => null,
}));

vi.mock("@/hooks/sandboxes/use-on-team-sandbox", () => ({
  useHostOwnerTeamId: (): string | null =>
    mocks.onTeamSandbox.current ? "t1" : null,
  useSandboxHostConfiguration: (): null => null,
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
  useProvidersList: (activity: QueryActivity) => {
    useProvidersVersion();
    return {
      data:
        activity.enabled && mocks.providersAnswered
          ? { providers: mocks.providers }
          : undefined,
      isPending: false,
      isError: false,
      isFetching: false,
    };
  },
  useProvidersListForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => {
    useProvidersVersion();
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
      data:
        activity.enabled && mocks.providersAnswered
          ? { providers: mocks.providers }
          : undefined,
      isPending: false,
      isError: false,
      error: null,
      isFetching: false,
    };
  },
}));

// The seed's account is resolved by the real `useResolvedSeededProfileId`
// from the same list the picker reads.
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQuery: (args: {
      readonly options: { readonly enabled: boolean } | null | undefined;
    }) => {
      useProvidersVersion();
      const enabled =
        args.options !== null &&
        args.options !== undefined &&
        args.options.enabled;
      return {
        data:
          enabled && mocks.providersAnswered
            ? { providers: mocks.providers, native: null, removedProfiles: [] }
            : undefined,
      };
    },
  };
});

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
  useHostDirectoryEntryForHostId: (hostId: string | null) =>
    hostId === null
      ? null
      : {
          hostId,
          kind: "local" as const,
          label: "Local host",
          websocketUrl: "ws://127.0.0.1:0",
          version: null,
          transportDialability: "dialable" as const,
          owner: null,
        },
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

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: (hostId: string) => ({
    status: "reachable",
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

// Read only when a sandbox refusal opens it; nothing here does.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({
    data: undefined,
    error: null,
    isPending: false,
  }),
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
      harnessesError: null,
      modelsLoading: false,
    };
  },
  useRefreshHarnessCatalogForClient: () => () => Promise.resolve(),
}));

import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";

const HOST_ID = "host-a";

const claude: HarnessOption = {
  id: "claude",
  label: "Claude",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
  authStatus: "authenticated",
};

function model(slug: string): ModelOption {
  return {
    harnessId: "claude",
    slug,
    label: slug,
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

function installUnknownPinList(): void {
  const models = [model("claude-main"), model("claude-other")];
  mocks.harnesses = [claude];
  mocks.catalogHarnesses = [
    { ...claude, models, modelsLoading: false, modelsError: null },
  ];
  mocks.modelsByHarness = new Map([["claude", models]]);
  mocks.providers = [
    providerState({
      providerId: "claude-code",
      authStatus: "authenticated",
      profiles: [
        legacyProfile({
          profileId: "ambient",
          label: "Terminal",
          kind: "ambient",
          enabled: true,
          authStatus: "authenticated",
        }),
        legacyProfile({
          profileId: "loc-new",
          label: "Work",
          kind: "managed",
          enabled: true,
          authStatus: "authenticated",
        }),
      ],
    }),
  ];
}

/** Delivers a providers list and re-renders every reader of it. */
async function deliverProviders(profiles: ProviderProfile[]): Promise<void> {
  await act(() => {
    mocks.providers = [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles,
      }),
    ];
    mocks.providersAnswered = true;
    mocks.providersVersion += 1;
    for (const listener of mocks.providersListeners) listener();
    return Promise.resolve();
  });
}

const terminalRow = legacyProfile({
  profileId: "ambient",
  label: "Terminal",
  kind: "ambient",
  enabled: true,
  authStatus: "authenticated",
});
const workRow = legacyProfile({
  profileId: "loc-new",
  label: "Work",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
});

interface RenderedPicker {
  readonly store: ComposerToolbarStore;
  readonly emitted: ChatRunSettings[];
  readonly rerender: () => void;
}

function renderPicker(profileId: string): RenderedPicker {
  const emitted: RenderedPicker["emitted"] = [];
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "unknown-pin-model-change-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-main",
        profileId,
      },
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: (settings: ChatRunSettings) => {
      emitted.push(settings);
    },
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST_ID,
  });
  const ui = (
    <SurfaceActivityProvider active>
      <TooltipProvider delayDuration={0}>
        <HarnessModelPicker
          withUltracode={false}
          labelDisplay="responsive"
          store={store}
          maxModeContext={{ kind: "none" }}
          withServiceTier={false}
          withReasoning
          disabled={false}
          registerActivation={false}
          createProfileHostId={null}
          runTargetHostId={null}
          profileAdmission={null}
          terminalLoginSurface={null}
          embedding={null}
        />
      </TooltipProvider>
    </SurfaceActivityProvider>
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { store, emitted, rerender: () => view.rerender(ui) };
}

async function openPicker(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^claude-main/ }));
  await screen.findByRole("textbox", { name: /^Search/ });
}

describe("a chat pinned to an account the list does not resolve", () => {
  const unknownProfileLabel = "Unavailable";
  beforeEach(() => {
    installUnknownPinList();
    mocks.onTeamSandbox.current = false;
    useComposerHarnessMemoryStore.getState().resetForTests();
  });
  afterEach(() => {
    cleanup();
    resetPaneActivationFocusIntentsForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
  });

  it("a different model row keeps the pinned account", async () => {
    const { store, emitted } = renderPicker("rec-old");
    await openPicker();

    fireEvent.click(screen.getByRole("option", { name: /claude-other/ }));

    expect(store.getState().selection).toMatchObject({
      modelSlug: "claude-other",
      profileId: "rec-old",
    });
    expect(emitted.length).toBeGreaterThan(0);
    for (const emission of emitted) {
      expect(emission.profileId).toBe("rec-old");
    }
  });

  it("the Claude rail entry keeps the pinned account", async () => {
    const { store, emitted } = renderPicker("rec-old");
    await openPicker();

    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(store.getState().selection.profileId).toBe("rec-old");
    for (const emission of emitted) {
      expect(emission.profileId).toBe("rec-old");
    }
  });

  it("an explicit account row still commits that account", async () => {
    const { store } = renderPicker("rec-old");
    await openPicker();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^Claude profile:/ }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Work/ }));

    expect(store.getState().selection.profileId).toBe("loc-new");
  });

  it("shows the unavailable label without naming another account", async () => {
    renderPicker("rec-old");
    await openPicker();
    const trigger = screen.getByRole("button", {
      name: `Claude profile: ${unknownProfileLabel}`,
    });
    expect(trigger.textContent).toContain(unknownProfileLabel);
    expect(trigger.getAttribute("aria-label")).toBe(
      `Claude profile: ${unknownProfileLabel}`,
    );
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { current: true })).toBeNull();
  });

  it("keeps an unresolved named pin visible when the settled provider has no rows", async () => {
    mocks.providers = [
      providerState({
        providerId: "claude-code",
        authStatus: "authenticated",
        profiles: [],
      }),
    ];
    renderPicker("rec-old");
    await openPicker();

    expect(
      screen.getByRole("button", {
        name: `Claude profile: ${unknownProfileLabel}`,
      }),
    ).toBeDefined();
    const modelTrigger = screen.getByRole("button", { name: /^claude-main/ });
    fireEvent.pointerOver(modelTrigger);
    expect(await screen.findByText("Unavailable")).toBeDefined();
  });
});

const SEED_CLIENT = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: () => null,
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-seed",
    handlers: {},
  }),
}).createRequester({
  hostId: HOST_ID,
  label: HOST_ID,
  kind: "local",
  websocketUrl: `ws://127.0.0.1:0/${HOST_ID}`,
  version: "0.0.0-mock",
  transportDialability: "dialable",
});

const seeded = { store: null as ComposerToolbarStore | null };

/** The picker under the real toolbar hook, seeded the way a fork dialog seeds it. */
function SeededPicker(props: {
  readonly pin: string;
  readonly onStore: (store: ComposerToolbarStore) => void;
}): ReactNode {
  const store = useComposerToolbarStore(
    null,
    {
      kind: "fallback",
      client: SEED_CLIENT,
      settings: {
        ultracode: false,
        harnessId: "claude",
        model: "claude-main",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: props.pin,
      },
    },
    null,
    {
      hostClient: SEED_CLIENT,
      hostId: HOST_ID,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
    },
  );
  const { onStore } = props;
  useEffect(() => {
    onStore(store);
  }, [onStore, store]);
  return (
    <HarnessModelPicker
      withUltracode={false}
      labelDisplay="responsive"
      store={store}
      maxModeContext={{ kind: "none" }}
      withServiceTier={false}
      withReasoning
      disabled={false}
      registerActivation={false}
      createProfileHostId={null}
      runTargetHostId={null}
      profileAdmission={null}
      terminalLoginSurface={null}
      embedding={null}
    />
  );
}

function seededStore(): ComposerToolbarStore {
  if (seeded.store === null) throw new Error("no picker mounted");
  return seeded.store;
}

function renderSeededPicker(pin: string): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <SurfaceActivityProvider active>
        <TooltipProvider delayDuration={0}>
          <SeededPicker
            pin={pin}
            onStore={(store) => {
              seeded.store = store;
            }}
          />
        </TooltipProvider>
      </SurfaceActivityProvider>
    </QueryClientProvider>,
  );
}

describe("a seed pin the list resolves while the picker is open", () => {
  beforeEach(async () => {
    installUnknownPinList();
    mocks.onTeamSandbox.current = false;
    useComposerHarnessMemoryStore.getState().resetForTests();
    seeded.store = null;
    // The first answer lists Terminal only: the seed's `loc-new` is unresolved.
    await deliverProviders([terminalRow]);
  });
  afterEach(() => {
    cleanup();
    resetPaneActivationFocusIntentsForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    mocks.providersAnswered = true;
  });

  async function openOnTerminalThenResolveSeed(): Promise<void> {
    renderSeededPicker("loc-new");
    expect(seededStore().getState().selection.profileId).toBeNull();
    await openPicker();
    await deliverProviders([terminalRow, workRow]);
    await waitFor(() => {
      expect(seededStore().getState().selection.profileId).toBe("loc-new");
    });
  }

  it("P1: a model click keeps the account the seed followed to", async () => {
    await openOnTerminalThenResolveSeed();
    fireEvent.click(screen.getByRole("option", { name: /claude-other/ }));
    expect(seededStore().getState().selection).toMatchObject({
      modelSlug: "claude-other",
      profileId: "loc-new",
    });
    expect(
      screen.getByRole("button", { name: "Claude profile: Work" }),
    ).toBeDefined();
  });

  it("P1: a re-click of the Claude rail entry keeps the account the seed followed to", async () => {
    await openOnTerminalThenResolveSeed();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    expect(seededStore().getState().selection.profileId).toBe("loc-new");
  });
});

describe("a pinned account before the providers list has answered", () => {
  beforeEach(() => {
    installUnknownPinList();
    mocks.onTeamSandbox.current = false;
    useComposerHarnessMemoryStore.getState().resetForTests();
  });
  afterEach(() => {
    cleanup();
    resetPaneActivationFocusIntentsForTests();
    useComposerHarnessMemoryStore.getState().resetForTests();
    mocks.providersAnswered = true;
  });

  it("P2: shows no account trigger and names no account on the chip", async () => {
    mocks.providersAnswered = false;
    renderPicker("rec-old");
    await openPicker();

    expect(
      screen.queryByRole("button", { name: /^Claude profile:/ }),
    ).toBeNull();
    const chipName = screen
      .getByRole("button", { name: /^claude-main/ })
      .getAttribute("aria-label");
    expect(chipName).toContain("claude-main");
    expect(chipName).not.toMatch(/Unavailable|Terminal|Work/);
  });
});
