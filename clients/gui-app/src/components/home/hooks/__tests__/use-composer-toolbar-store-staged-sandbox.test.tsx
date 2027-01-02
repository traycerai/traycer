import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import type { ComposerControls } from "@/lib/commands/composer-controls-registry";
import type { FocusedComposerKind } from "@/lib/commands/types";

// What the host the composer sits on can run, and what the sandbox catalogue
// offers. By default the host reports the person's Codex pick unavailable and
// Claude runnable.
const host = vi.hoisted(() => {
  const available = (claude: boolean, codex: boolean) => ({
    harnesses: [
      { id: "claude", available: claude, modes: ["gui", "tui"] },
      { id: "codex", available: codex, modes: ["gui", "tui"] },
      { id: "traycer", available: true, modes: ["gui"] },
    ],
  });
  return {
    available,
    harnesses: available(true, false),
    sandboxCatalogueReady: false,
    /** The cloud's Traycer catalogue: `undefined` while it loads. */
    cloudTraycer: undefined as
      | ReadonlyArray<{ readonly slug: string }>
      | undefined,
    /** The cloud read failed (no data, not pending). */
    cloudError: false,
    /** The cloud read's fetch state: in flight, paused offline, or not running. */
    cloudFetchStatus: "fetching",
    /** Codex's model list on the host, by slug. */
    codexSlugs: ["gpt-6-astra"] as ReadonlyArray<string>,
    /** Whether the host has answered Traycer's models. */
    traycerHostLoaded: true,
  };
});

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
const CLAUDE_MODELS = { models: [modelOption("claude", "sonnet-5.5")] };
// Stable per answer, like a query's data.
let codexCache: {
  readonly from: ReadonlyArray<string>;
  readonly list: { readonly models: ReadonlyArray<ModelOption> };
} | null = null;
function codexModels() {
  if (codexCache?.from !== host.codexSlugs)
    codexCache = {
      from: host.codexSlugs,
      list: {
        models: host.codexSlugs.map((slug) => modelOption("codex", slug)),
      },
    };
  return codexCache.list;
}
let cloudCache: {
  readonly from: ReadonlyArray<{ readonly slug: string }>;
  readonly options: ReadonlyArray<ModelOption>;
} | null = null;
function cloudModelOptions(): ReadonlyArray<ModelOption> | undefined {
  const cloud = host.cloudTraycer;
  if (cloud === undefined) return undefined;
  if (cloudCache?.from !== cloud)
    cloudCache = {
      from: cloud,
      options: cloud.map((m) => modelOption("traycer", m.slug)),
    };
  return cloudCache.options;
}
// The host's own Traycer list: it does not hold the person's saved model.
const TRAYCER_HOST_MODELS = {
  models: [modelOption("traycer", "traycer-default")],
};

// The store reads the provider rows for the model providers a person hid
// from the pickers. Nothing here turns that on, so the rows stay absent and
// the catalog these cases assert on is the whole one.
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: [] },
    isError: false,
  }),
}));
// The cloud's Traycer catalog, read only for a Traycer pick sent to a sandbox.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  // The query's own shape: a read that has not answered is pending, whether
  // it is in flight or paused offline; one that failed is an error.
  useSandboxTraycerModels: () => {
    const data = cloudModelOptions();
    return {
      data,
      isPending: data === undefined && !host.cloudError,
      isFetching: host.cloudFetchStatus === "fetching",
      fetchStatus: host.cloudFetchStatus,
      isError: host.cloudError,
    };
  },
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({ data: host.harnesses }),
  useGuiHarnessModelsQueryForClient: (
    _client: HostClient<HostRpcRegistry> | null,
    harnessId: string,
  ) => {
    if (harnessId === "claude") return { data: CLAUDE_MODELS };
    if (harnessId === "traycer")
      return { data: host.traycerHostLoaded ? TRAYCER_HOST_MODELS : undefined };
    return { data: codexModels() };
  },
}));

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: host.sandboxCatalogueReady ? { providers: [] } : undefined,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
const directory = vi.hoisted(() => ({
  entry: null as HostDirectoryEntry | null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-registry")
      >();
    return {
      ...actual,
      readHostDirectoryEntry: (hostId: string) =>
        directory.entry ?? actual.readHostDirectoryEntry(hostId),
    };
  },
);
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({ signInUrl: "https://billing.test" }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    refetch: () => Promise.resolve({ data: null, isError: false }),
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: (
    _kind: FocusedComposerKind | null,
    _controls: ComposerControls,
    _hostClient: HostClient<HostRpcRegistry> | null,
  ) => undefined,
}));

vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

// The reads the sandbox default agent makes: which providers Personal holds an
// account for, and whether that answer is in.
const accounts = vi.hoisted(() => ({
  reading: false,
  providers: [] as ReadonlyArray<string>,
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    resolved: true,
    environmentId: "env-personal",
  }),
}));
vi.mock("@/hooks/environment/use-provider-environment-items", () => ({
  useEnvironmentItemsByIdQuery: () => ({
    data: [],
    isFetching: accounts.reading,
  }),
}));
vi.mock("@/components/settings/hosts/tabs/host-provider-standing", () => ({
  useHostProviderExistingAuth: () => ({
    fetchingFor: () => false,
    hasExistingAuth: (providerId: string) =>
      accounts.providers.includes(providerId),
  }),
}));

import { act, cleanup, waitFor } from "@testing-library/react";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  atlas,
  birch,
  installPayers,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import {
  renderHookWithQueryClient,
  renderWithQueryClient,
} from "@/components/composer/__tests__/composer-query-wrapper";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { useSandboxDefaultAgent } from "@/hooks/sandboxes/use-sandbox-default-agent";
import { setWebApp } from "@/lib/mobile-app";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import type { ModelOption } from "@/components/home/data/landing-options";
import { useStagedSendSignInCheck } from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { pickedRunSettings } from "@/lib/sandboxes/pending-sandbox-send";
import { CHECKING_SANDBOX_MODELS } from "@/lib/sandboxes/sandbox-strings";
import {
  chipModelName,
  type ComposerToolbarStoreState,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import {
  pressedCreateAccount,
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";

import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";

const HOST_ID = "laptop-host";
const SURFACE = "landing:window-1";

function buildTestHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
  });
  return spine.createRequester(entry);
}

const HOST_CLIENT = buildTestHostClient(HOST_ID);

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

function newTarget(os: "linux" | "windows", cpus: number): StagedSandboxTarget {
  return {
    kind: "new",
    configuration: { kind: "personal" },
    shape: {
      os,
      cpus,
      memoryMb: cpus * 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: null,
    },
    name: "",
    wakeString: null,
  };
}

/** A sandbox of the person's own, as their computer list names it. */
function personalSandboxEntry(hostId: string): HostDirectoryEntry {
  return {
    ...listedComputerEntry(hostId, "box", "connectable"),
    owner: { kind: "user", id: "user-1" },
    sandbox: {
      state: "awake",
      frozen: false,
      profile: null,
      ownerTeamName: null,
      ownerTeamId: null,
    },
  } as HostDirectoryEntry;
}

/** What the chip shows. */
function chip(state: ComposerToolbarStoreState) {
  return {
    harnessId: state.selection.harnessId,
    model: state.selection.modelSlug,
    reasoningEffort: state.reasoning,
  };
}

/** What a staged send carries to its task. */
function sent(state: ComposerToolbarStoreState) {
  const settings = pickedRunSettings(state);
  return {
    harnessId: settings.harnessId,
    model: settings.model,
    reasoningEffort: settings.reasoningEffort,
  };
}

const toolbarScope = {
  hostClient: HOST_CLIENT,
  hostId: HOST_ID,
  chatLineCarriesAutoMode: null,
  ultracodeCarried: false,
  stagedSurfaceKey: SURFACE,
  sendsToRestingSandbox: false,
};

function renderLandingToolbar(
  onSettingsChange: ((settings: ChatRunSettings) => void) | null,
  pick: ChatRunSettings,
) {
  return renderHookWithQueryClient(() =>
    useComposerToolbarStore(
      "landing",
      fallbackSeedSource(pick, HOST_CLIENT),
      onSettingsChange,
      toolbarScope,
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  useStagedSandboxStore.setState({ bySurface: {}, chatAccounts: {} });
  host.harnesses = host.available(true, false);
  host.sandboxCatalogueReady = false;
  host.cloudTraycer = undefined;
  host.cloudError = false;
  host.cloudFetchStatus = "fetching";
  host.codexSlugs = ["gpt-6-astra"];
  host.traycerHostLoaded = true;
  useComposerHarnessMemoryStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
});

const CLAUDE_SHOWN = {
  harnessId: "claude",
  model: "sonnet-5.5",
  reasoningEffort: "low",
};

function useChatToolbar(settings: ChatRunSettings) {
  return useComposerToolbarStore(
    null,
    { kind: "authoritative", settings },
    null,
    toolbarScope,
  );
}

function RetainedDraft() {
  useChatToolbar(PICK);
  return null;
}

describe("a composer with a sandbox staged (E19)", () => {
  it("charges a staged sandbox to the visible Traycer chat until the composer switches to Codex", () => {
    installPayers(HOST_ID, { type: "PERSONAL" });
    host.harnesses = host.available(true, true);
    host.cloudTraycer = [{ slug: "traycer-default" }];
    const settings: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "traycer-default",
      profileId: "traycer:team:team-a",
    };
    const { result } = renderHookWithQueryClient(() =>
      useChatToolbar(settings),
    );
    const payer = () => {
      const stage = readStagedSandbox(SURFACE);
      if (!stage) throw new Error("missing stage");
      return pressedCreateAccount(stage);
    };
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    expect(payer()).toEqual(atlas);
    renderWithQueryClient(
      <PaneVisibilityContext value={false}>
        <RetainedDraft />
      </PaneVisibilityContext>,
    );
    expect(payer()).toEqual(atlas);
    act(() => commitProfileSelection(result.current, "traycer:team:team-b"));
    // A pick elsewhere changes the default without moving the open chat.
    act(() =>
      useComposerHarnessMemoryStore
        .getState()
        .recordExplicitProfilePick("traycer", "traycer:team:team-a"),
    );
    expect(payer()).toEqual(birch);
    act(() => commitSelection(result.current, "codex", PICK.model, undefined));
    expect(payer()).toEqual(atlas);
  });

  it("keeps the shown reroute through every shape, and writes no other store", async () => {
    const onSettingsChange = vi.fn<(settings: ChatRunSettings) => void>();
    const { result } = renderLandingToolbar(onSettingsChange, PICK);
    const store = result.current;

    // No stage: this host cannot run Codex, so the chip shows Claude.
    await waitFor(() => expect(chip(store.getState())).toEqual(CLAUDE_SHOWN));
    // A stage on another surface keeps nothing here.
    act(() => {
      useStagedSandboxStore
        .getState()
        .stage("landing:window-2", newTarget("linux", 2));
    });
    expect(chip(store.getState()).harnessId).toBe("claude");

    const emitsBefore = onSettingsChange.mock.calls.length;
    const memoryBefore = useComposerHarnessMemoryStore.getState().byHost;

    // The New row: the pick on screen is the person's, and the send carries it.
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().values.selection.harnessId).toBe("claude"),
    );
    expect(chip(store.getState())).toEqual(CLAUDE_SHOWN);
    expect(sent(store.getState())).toEqual(CLAUDE_SHOWN);

    // The shape sheet's Use: Windows, a bigger size. The pick stays put.
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("windows", 4));
    });
    expect(chip(store.getState())).toEqual(CLAUDE_SHOWN);
    expect(sent(store.getState())).toEqual(CLAUDE_SHOWN);

    // Adopting the pick is this composer's own: neither the per-host
    // last-run settings nor the harness memory heard of it.
    expect(onSettingsChange).toHaveBeenCalledTimes(emitsBefore);
    expect(useComposerHarnessMemoryStore.getState().byHost).toBe(memoryBefore);
  });

  it("keeps a pick the host can run, untouched", async () => {
    host.harnesses = host.available(true, true);
    const { result } = renderLandingToolbar(null, PICK);
    const store = result.current;
    const codex = {
      harnessId: "codex",
      model: "gpt-6-astra",
      reasoningEffort: "low",
    };
    await waitFor(() => expect(chip(store.getState())).toEqual(codex));
    const values = store.getState().values;

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });

    await waitFor(() =>
      expect(store.getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(store.getState().values).toBe(values);
    expect(chip(store.getState())).toEqual(codex);
    expect(sent(store.getState())).toEqual(codex);
  });

  it("returns to the host's decision when the stage is dropped", async () => {
    const { result, rerender } = renderLandingToolbar(null, PICK);
    const store = result.current;
    await waitFor(() => expect(chip(store.getState())).toEqual(CLAUDE_SHOWN));
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().values.selection.harnessId).toBe("claude"),
    );

    // Claude runs here, so the adopted pick stays once the stage is gone.
    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(store.getState().catalog.keepsUnavailablePick).toBe(false),
    );
    expect(chip(store.getState())).toEqual(CLAUDE_SHOWN);

    // The host can no longer run the kept pick: the host reroutes again.
    host.harnesses = host.available(false, true);
    rerender();
    await waitFor(() => expect(chip(store.getState()).harnessId).toBe("codex"));
    expect(store.getState().values.selection.harnessId).toBe("claude");
  });

  it("leaves the shown pick for the destination host to check", async () => {
    host.sandboxCatalogueReady = true;
    const { result } = renderLandingToolbar(null, PICK);
    const store = result.current;
    await waitFor(() => expect(chip(store.getState())).toEqual(CLAUDE_SHOWN));
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().catalog.keepsUnavailablePick).toBe(true),
    );

    // The gate reads the harness the send carries, as the landing composer does.
    const stage = readStagedSandbox(SURFACE);
    if (stage === null) throw new Error("the stage was not recorded");
    const gate = renderHookWithQueryClient(() =>
      useStagedSendSignInCheck({
        harnessId: pickedRunSettings(store.getState()).harnessId,
        modelSlug: pickedRunSettings(store.getState()).model,
        modelName: chipModelName(store.getState()),
        active: true,
        chooseAnotherHostLabel: "Use This computer",
      }),
    ).result.current;

    expect(gate.check(stage)).toBeNull();
    expect(await gate.beforeSend(stage)).toBeNull();
  });

  it("keeps the shown model when the saved one is not on the host, through the cloud catalogue loading and answering", async () => {
    const saved: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "traycer-saved",
      reasoningEffort: null,
    };
    const { result, rerender } = renderLandingToolbar(null, saved);
    const store = result.current;
    const shown = {
      harnessId: "traycer",
      model: "traycer-default",
      reasoningEffort: "",
    };
    await waitFor(() =>
      expect(store.getState().selection.modelSlug).toBe("traycer-default"),
    );

    // The stage: the cloud's catalogue is still loading.
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(store.getState().selection.modelSlug).toBe("traycer-default");
    expect(sent(store.getState()).model).toBe("traycer-default");

    // It answers with a list that holds the saved model.
    host.cloudTraycer = [
      { slug: "traycer-saved" },
      { slug: "traycer-default" },
    ];
    rerender();
    await waitFor(() =>
      expect(store.getState().catalog.modelsLoaded).toBe(true),
    );

    expect(chip(store.getState()).model).toBe(shown.model);
    expect(sent(store.getState()).model).toBe("traycer-default");
  });

  describe("the draft write of a kept pick whose saved model the catalogue lacks", () => {
    const saved: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "traycer-saved",
      reasoningEffort: null,
    };

    function renderWatched() {
      const hook = renderLandingToolbar(null, saved);
      const kept = vi.fn<(settings: ChatRunSettings) => void>();
      hook.result.current.setState({ onShownPickKept: kept });
      return { ...hook, store: hook.result.current, kept };
    }

    it("writes the model that was on screen, not the cached catalogue's heal of it", async () => {
      // The cloud's list is already cached, and holds only the saved model.
      host.cloudTraycer = [{ slug: "traycer-saved" }];
      const { store, kept } = renderWatched();
      await waitFor(() =>
        expect(store.getState().selection.modelSlug).toBe("traycer-default"),
      );

      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
      });

      await waitFor(() => expect(kept).toHaveBeenCalled());
      expect(kept.mock.calls.map(([settings]) => settings.model)).toEqual([
        "traycer-default",
      ]);
      expect(sent(store.getState()).model).toBe("traycer-default");
    });

    it("keeps writing it when the cloud list arrives after the stage", async () => {
      const { store, kept, rerender } = renderWatched();
      await waitFor(() =>
        expect(store.getState().selection.modelSlug).toBe("traycer-default"),
      );
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
      });
      await waitFor(() => expect(kept).toHaveBeenCalled());

      host.cloudTraycer = [{ slug: "traycer-saved" }];
      rerender();
      await waitFor(() =>
        expect(store.getState().catalog.modelsLoaded).toBe(true),
      );

      expect(kept.mock.calls.map(([settings]) => settings.model)).toEqual([
        "traycer-default",
      ]);
      expect(sent(store.getState()).model).toBe("traycer-default");
    });
  });
});

describe("the staged gate's model check against the sandbox's list read", () => {
  function stagedGate() {
    host.sandboxCatalogueReady = true;
    useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    const stage = readStagedSandbox(SURFACE);
    if (stage === null) throw new Error("the stage was not recorded");
    const gate = renderHookWithQueryClient(() =>
      useStagedSendSignInCheck({
        harnessId: "traycer",
        modelSlug: "trc-a",
        modelName: "Traycer A",
        active: true,
        chooseAnotherHostLabel: "Use This computer",
      }),
    ).result.current;
    return { gate, stage };
  }

  it("holds the check and Send behind the checking notice while the read is paused offline", async () => {
    // Paused: no data, not in flight, not failed.
    host.cloudTraycer = undefined;
    host.cloudFetchStatus = "paused";
    host.cloudError = false;
    const { gate, stage } = stagedGate();

    const checking = {
      kind: "mirror",
      pending: true,
      message: CHECKING_SANDBOX_MODELS,
    };
    expect(gate.check(stage)).toMatchObject(checking);
    expect(await gate.beforeSend(stage)).toMatchObject(checking);
  });

  it("holds the check and Send behind the checking notice while the read is in flight", async () => {
    host.cloudTraycer = undefined;
    host.cloudFetchStatus = "fetching";
    const { gate, stage } = stagedGate();

    const checking = {
      kind: "mirror",
      pending: true,
      message: CHECKING_SANDBOX_MODELS,
    };
    expect(gate.check(stage)).toMatchObject(checking);
    expect(await gate.beforeSend(stage)).toMatchObject(checking);
  });

  it("lets a read nothing will run pass instead of holding Send", async () => {
    // A disabled query: no data, still pending, and not fetching or paused.
    host.cloudTraycer = undefined;
    host.cloudFetchStatus = "idle";
    const { gate, stage } = stagedGate();

    expect(gate.check(stage)).toBeNull();
    expect(await gate.beforeSend(stage)).toBeNull();
  });

  it("lets a failed read pass, as the check cannot tell", async () => {
    host.cloudTraycer = undefined;
    host.cloudError = true;
    const { gate, stage } = stagedGate();

    expect(gate.check(stage)).toBeNull();
    expect(await gate.beforeSend(stage)).toBeNull();
  });
});

describe("a stage's model hold", () => {
  it("holds the model against a catalogue change and leaves with its stage", async () => {
    host.harnesses = host.available(true, true);
    const { result, rerender } = renderLandingToolbar(null, PICK);
    const store = result.current;
    await waitFor(() =>
      expect(chip(store.getState()).model).toBe("gpt-6-astra"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().sandboxRunTarget).toBe("staged"),
    );
    // The host's Codex catalogue now lists only another model.
    host.codexSlugs = ["new-default"];
    rerender();
    await waitFor(() =>
      expect(store.getState().catalog.models[0]?.slug).toBe("new-default"),
    );
    expect(chip(store.getState()).model).toBe("gpt-6-astra");

    // With no catalogue change, the stage going takes the hold with it.
    act(() => {
      useStagedSandboxStore.getState().clear(SURFACE);
    });
    await waitFor(() =>
      expect(chip(store.getState()).model).toBe("new-default"),
    );
  });
});

describe("a stage arriving over a healed model", () => {
  it("keeps the healed Traycer model on screen when the cloud list holds the saved one", async () => {
    host.cloudTraycer = [
      { slug: "traycer-saved" },
      { slug: "traycer-default" },
    ];
    const saved: ChatRunSettings = {
      ...PICK,
      harnessId: "traycer",
      model: "traycer-saved",
      reasoningEffort: null,
    };
    const { result } = renderLandingToolbar(null, saved);
    const store = result.current;
    // The host's own list lacks the saved model, so the chip shows the default.
    await waitFor(() =>
      expect(chip(store.getState()).model).toBe("traycer-default"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().sandboxRunTarget).toBe("staged"),
    );

    await waitFor(() =>
      expect(store.getState().values.selection.modelSlug).toBe(
        "traycer-default",
      ),
    );
    expect(chip(store.getState()).model).toBe("traycer-default");
    expect(sent(store.getState()).model).toBe("traycer-default");
  });

  it("keeps the healed Codex model on screen when the saved slug is unlisted", async () => {
    host.harnesses = host.available(true, true);
    const saved: ChatRunSettings = { ...PICK, model: "codex-saved" };
    const { result } = renderLandingToolbar(null, saved);
    const store = result.current;
    await waitFor(() =>
      expect(chip(store.getState()).model).toBe("gpt-6-astra"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().sandboxRunTarget).toBe("staged"),
    );

    await waitFor(() =>
      expect(store.getState().values.selection.modelSlug).toBe("gpt-6-astra"),
    );
    expect(chip(store.getState()).model).toBe("gpt-6-astra");
    expect(sent(store.getState()).model).toBe("gpt-6-astra");
  });
});

describe("a kept pick's draft write while the presented harness has no model", () => {
  it("drops a kept pick still awaiting its catalog after the same account's clear", async () => {
    const main = await DesktopStateTestMain.create();
    try {
      await openDesktopPreferences(main.bridge);
      main.setSignedIn("alice", "alice@example.com");
      bindAccountPreferences({
        accountId: "alice",
        legacyEmail: "alice@example.com",
      });
      await waitFor(() => expect(installedAccountPreferences()).toBe("alice"));
      host.harnesses = host.available(false, false);
      host.traycerHostLoaded = false;
      const { result, rerender } = renderLandingToolbar(null, {
        ...PICK,
        harnessId: "claude",
        model: "sonnet-5.5",
      });
      const store = result.current;
      const kept = vi.fn<(settings: ChatRunSettings) => void>();
      store.setState({ onShownPickKept: kept });
      await waitFor(() =>
        expect(store.getState().selection.harnessId).toBe("traycer"),
      );
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
      });
      await waitFor(() =>
        expect(store.getState().keptPickUnwritten).toBe(true),
      );

      await act(async () => {
        await main.bridge.clear({ requestId: "toolbar-clear" });
      });
      await waitFor(() => expect(installedAccountPreferences()).toBe("alice"));
      host.cloudTraycer = [
        { slug: "traycer-saved" },
        { slug: "traycer-default" },
      ];
      rerender();
      await waitFor(() =>
        expect(store.getState().catalog.modelsLoaded).toBe(true),
      );
      expect(kept).not.toHaveBeenCalled();
    } finally {
      cleanup();
      bindAccountPreferences(null);
      await main.close();
    }
  });

  it("adopts the reroute and writes nothing while Traycer has no model", async () => {
    // Claude is unavailable, so the host reroutes to Traycer, whose model
    // has not resolved.
    host.harnesses = host.available(false, false);
    host.traycerHostLoaded = false;
    host.cloudTraycer = undefined;
    const claude: ChatRunSettings = {
      ...PICK,
      harnessId: "claude",
      model: "sonnet-5.5",
    };
    const { result } = renderLandingToolbar(null, claude);
    const store = result.current;
    const kept = vi.fn<(settings: ChatRunSettings) => void>();
    store.setState({ onShownPickKept: kept });
    await waitFor(() =>
      expect(store.getState().selection.harnessId).toBe("traycer"),
    );

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, newTarget("linux", 2));
    });
    await waitFor(() =>
      expect(store.getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(store.getState().values.selection.harnessId).toBe("traycer");
    expect(kept).not.toHaveBeenCalled();
  });
});

describe("the agent an untouched box starts on for a sandbox, on the website", () => {
  // Wired as the message boxes wire the two hooks.
  function renderWebToolbar(settingsSeed: ChatRunSettings | null) {
    return renderHookWithQueryClient(() => {
      const startPick = useSandboxDefaultAgent({
        settingsSeed,
        hostId: null,
        stagedSurfaceKey: SURFACE,
      });
      return useComposerToolbarStore(
        "landing",
        fallbackSeedSource(settingsSeed, HOST_CLIENT),
        null,
        {
          hostClient: HOST_CLIENT,
          hostId: HOST_ID,
          chatLineCarriesAutoMode: null,
          ultracodeCarried: false,
          stagedSurfaceKey: SURFACE,
          sendsToRestingSandbox: false,
          startPick,
        },
      );
    });
  }

  function stage(target: StagedSandboxTarget) {
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, target);
    });
  }

  beforeEach(() => {
    setWebApp(true);
    accounts.reading = false;
    accounts.providers = [];
    host.harnesses = host.available(true, true);
    host.cloudTraycer = [{ slug: "traycer-cloud" }];
  });

  afterEach(() => {
    setWebApp(false);
  });

  it("is Traycer's own, with the cloud list's model, with no account", async () => {
    const { result } = renderWebToolbar(null);
    stage(newTarget("linux", 2));

    await waitFor(() =>
      expect(chip(result.current.getState())).toMatchObject({
        harnessId: "traycer",
        model: "traycer-cloud",
      }),
    );
  });

  it("is the one Personal has an account for", async () => {
    accounts.providers = ["claude-code"];
    const { result } = renderWebToolbar(null);
    stage(newTarget("linux", 2));

    await waitFor(() =>
      expect(chip(result.current.getState())).toMatchObject({
        harnessId: "claude",
        model: "sonnet-5.5",
      }),
    );
  });

  it.each([
    ["nothing is staged", null],
    [
      "a team's sandbox is staged",
      {
        ...newTarget("linux", 2),
        configuration: { kind: "team" as const, teamId: "t", teamName: "T" },
      },
    ],
  ])("stays the usual default while %s", async (_name, target) => {
    const { result } = renderWebToolbar(null);
    if (target !== null) stage(target);

    await waitFor(() =>
      expect(chip(result.current.getState()).harnessId).toBe("codex"),
    );
  });

  it("goes by whose environment a sandbox host is in, not by who pays for it", async () => {
    // No list of sandboxes answers here, so nothing says who pays.
    directory.entry = personalSandboxEntry(HOST_ID);
    onTestFinished(() => {
      directory.entry = null;
    });
    accounts.providers = ["claude-code"];
    const { result } = renderHookWithQueryClient(() => {
      const startPick = useSandboxDefaultAgent({
        settingsSeed: null,
        hostId: HOST_ID,
        stagedSurfaceKey: null,
      });
      return useComposerToolbarStore(
        "landing",
        fallbackSeedSource(null, HOST_CLIENT),
        null,
        {
          hostClient: HOST_CLIENT,
          hostId: HOST_ID,
          chatLineCarriesAutoMode: null,
          ultracodeCarried: false,
          stagedSurfaceKey: null,
          sendsToRestingSandbox: false,
          startPick,
        },
      );
    });

    await waitFor(() =>
      expect(chip(result.current.getState()).harnessId).toBe("claude"),
    );
  });

  it("is never applied over a saved pick", async () => {
    const { result } = renderWebToolbar(PICK);
    stage(newTarget("linux", 2));

    await waitFor(() =>
      expect(chip(result.current.getState())).toMatchObject({
        harnessId: "codex",
        model: "gpt-6-astra",
      }),
    );
  });

  it.each([
    ["another agent", "claude", "sonnet-5.5"],
    ["the same agent with another model", "codex", "gpt-6-astra"],
  ] as const)(
    "keeps a pick of %s made while the accounts are being read",
    (_name, harnessId, modelSlug) => {
      accounts.reading = true;
      const { result, rerender } = renderWebToolbar(null);
      stage(newTarget("linux", 2));
      act(() => {
        result.current
          .getState()
          .setSelection({ harnessId, modelSlug, profileId: null });
      });

      accounts.reading = false;
      rerender();

      expect(result.current.getState().selection).toMatchObject({
        harnessId,
        modelSlug,
      });
    },
  );
});

describe("an untouched box with the account's last pick", () => {
  afterEach(() => {
    useAccountLastPickStore.setState({ pick: null });
  });

  it.each([
    ["takes the pick while nothing is staged", false, "claude"],
    ["stays on the app's default with a team's sandbox staged", true, "codex"],
  ] as const)("%s", async (_name, teamStaged, shown) => {
    host.harnesses = host.available(true, true);
    useAccountLastPickStore.setState({
      pick: {
        harnessId: "claude",
        model: "sonnet-5.5",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    if (teamStaged) {
      useStagedSandboxStore.getState().stage(SURFACE, {
        ...newTarget("linux", 2),
        configuration: { kind: "team", teamId: "t", teamName: "T" },
      });
    }

    // Wired as `landing-composer.tsx` wires the two hooks.
    const { result } = renderHookWithQueryClient(() => {
      const startPick = useSandboxDefaultAgent({
        settingsSeed: null,
        hostId: null,
        stagedSurfaceKey: SURFACE,
      });
      return useComposerToolbarStore(
        "landing",
        fallbackSeedSource(null, HOST_CLIENT),
        null,
        {
          hostClient: HOST_CLIENT,
          hostId: HOST_ID,
          chatLineCarriesAutoMode: null,
          ultracodeCarried: false,
          stagedSurfaceKey: SURFACE,
          sendsToRestingSandbox: false,
          startPick,
        },
      );
    });

    await waitFor(() =>
      expect(chip(result.current.getState()).harnessId).toBe(shown),
    );
  });
});
