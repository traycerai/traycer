import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { ReactNode } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@/lib/host";
import type { ComposerToolbarCatalogScope } from "@/components/home/hooks/use-composer-toolbar-store";
import type { ComposerControls } from "@/lib/commands/composer-controls-registry";

const harnessesData: {
  value:
    | {
        harnesses: ReadonlyArray<{
          id: string;
          available: boolean;
          modes?: ReadonlyArray<string>;
          supportedPermissionModes?: ReadonlyArray<string>;
        }>;
      }
    | undefined;
} = { value: undefined };
const providerListData: {
  value:
    | {
        providers: ReadonlyArray<{
          providerId: string;
          hiddenModelProviders?: ReadonlyArray<string>;
        }>;
      }
    | undefined;
} = { value: undefined };
const modelsData: {
  // `undefined` models the models query still LOADING (no data yet); a `models`
  // object models it RESOLVED. The store now distinguishes the two via the
  // explicit `modelsLoaded` status, so tests drive the loading window by leaving
  // this undefined and the loaded window by assigning a `{ models }` object.
  value:
    | {
        models: ReadonlyArray<{
          harnessId: string;
          slug: string;
          label: string;
          description: null;
          isDefault: boolean;
          contextWindow: null;
          maxOutputTokens: null;
          defaultReasoningEffort: string | null;
          supportedReasoningEfforts: ReadonlyArray<{
            id: string;
            label: string;
            description: null;
          }>;
          defaultServiceTier: string | null;
          supportedServiceTiers: ReadonlyArray<{
            id: string;
            label: string;
            description: null;
          }>;
          metadata: Record<string, unknown>;
        }>;
      }
    | undefined;
} = { value: undefined };
type ToolbarModelsData = NonNullable<typeof modelsData.value>;
const modelsDataByProfile = new Map<string, ToolbarModelsData | undefined>();
const failedModelProfiles = new Set<string>();
const harnessQueryCalls: Array<{
  readonly enabled: boolean;
  readonly subscribed: boolean;
}> = [];
const modelQueryCalls: Array<{
  readonly harnessId: string;
  readonly workingDirectory: string | null;
  readonly profileId?: string | null;
  readonly enabled: boolean;
  readonly subscribed: boolean;
}> = [];
// Records the `client` argument each `…ForClient` call was invoked with, so
// tests can assert the store forwards the EXACT catalog scope it was given -
// never a fallback to the app-wide default host - and forwards `null`
// verbatim rather than substituting a default when the composer's host isn't
// resolved yet.
const harnessClientCalls: Array<HostClient<HostRpcRegistry> | null> = [];
const modelClientCalls: Array<HostClient<HostRpcRegistry> | null> = [];
const registeredComposerKinds: Array<FocusedComposerKind | null> = [];
const registeredComposerControls: ComposerControls[] = [];
const registeredComposerCatalogSelections: Array<{
  readonly harnessId: string;
  readonly profileId: string | null;
}> = [];
// Records the `hostClient` each registration was made with, so a test can
// assert the store registers the palette's composer subpages against the
// SAME client its own catalog reads through (`catalog.hostClient`), and
// re-registers (a new call, not a mutation of the old one) when it changes.
const registeredComposerHostClients: Array<HostClient<HostRpcRegistry> | null> =
  [];

// The cloud's Traycer catalog, read only for a Traycer pick sent to a sandbox.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: providerListData.value,
    isError: false,
  }),
}));

// `data` is returned regardless of `enabled`, because that is what TanStack
// does: `enabled:false` stops FETCHING, it does not evict the cache, and a
// focused split partner observing the same key keeps it warm. Modelling it as
// "inactive means no data" would let a consumer that blanks its own catalog on
// blur look correct here. A `null` client, however, DOES model "no data" -
// that is what disables the underlying query for real, so a composer whose
// host hasn't resolved yet must never render another host's cached catalog.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: (
    client: HostClient<HostRpcRegistry> | null,
    activity: { enabled: boolean; subscribed: boolean },
  ) => {
    harnessClientCalls.push(client);
    harnessQueryCalls.push({
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    return { data: client === null ? undefined : harnessesData.value };
  },
  useGuiHarnessModelsQueryForClient: (
    client: HostClient<HostRpcRegistry> | null,
    harnessId: string,
    workingDirectory: string | null,
    activity: {
      enabled: boolean;
      subscribed: boolean;
      profileId?: string | null;
    },
  ) => {
    modelClientCalls.push(client);
    modelQueryCalls.push({
      harnessId,
      workingDirectory,
      profileId: activity.profileId,
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    const profileKey = activity.profileId ?? "<ambient>";
    const scopedData = modelsDataByProfile.has(profileKey)
      ? modelsDataByProfile.get(profileKey)
      : modelsData.value;
    return {
      data: client === null ? undefined : scopedData,
      isError: client !== null && failedModelProfiles.has(profileKey),
    };
  },
}));

vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: (
    kind: FocusedComposerKind | null,
    controls: ComposerControls,
    hostClient: HostClient<HostRpcRegistry> | null,
    catalogSelection: {
      readonly harnessId: string;
      readonly profileId: string | null;
    },
  ) => {
    registeredComposerKinds.push(kind);
    registeredComposerControls.push(controls);
    registeredComposerHostClients.push(hostClient);
    registeredComposerCatalogSelections.push(catalogSelection);
  },
}));

// None of this file's cases exercise the seeded-profile host-liveness check
// (that's `profile-durability-*` coverage) - a plain pass-through here mirrors
// exactly what the real hook does for `client: null` (every test below passes
// `null`): hold the profileId verbatim, no `providers.list` query attempted.
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import { importedChatSettingsSeed } from "@/lib/composer/chat-run-settings";
import type { ProviderId } from "@/components/home/data/landing-options";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import type { FocusedComposerKind } from "@/lib/commands/types";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { ProviderManagedInstallState } from "@traycer/protocol/host/provider-schemas";

/**
 * A real, distinct `HostClient` instance (never a cast) so `hostClient` args
 * threaded through `ComposerToolbarCatalogScope` compare by identity - the
 * mocked catalog hooks above record exactly which client they were called
 * with, so a test can assert the store forwards THIS object, not some other
 * host's client or a fallback default.
 */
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
    // Never actually dispatched - the catalog hooks are mocked wholesale
    // above, so this messenger exists only to satisfy `HostClient`'s
    // constructor.
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
  });
  return spine.createRequester(entry);
}

// The catalog scope every test in this file used before `hostClient` became
// part of it - a fixed, non-null client so the mocked catalog hooks keep
// returning `harnessesData.value` / `modelsData.value` exactly as before.
const DEFAULT_TEST_HOST_CLIENT = buildTestHostClient("default-host");
// The host id every test in this file commits selections/memory writes
// under, once `catalog.hostId` became a required per-host memory key.
const TEST_HOST_ID = "host-a";

function catalogScope(): ComposerToolbarCatalogScope {
  return {
    hostClient: DEFAULT_TEST_HOST_CLIENT,
    hostId: TEST_HOST_ID,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    stagedSurfaceKey: null,
    sendsToRestingSandbox: false,
  };
}

function seedDefault(
  harnessId: "claude" | "codex" | "opencode" | "traycer" | "cursor",
): void {
  useSettingsStore.setState({
    defaultSelection: { harnessId, modelSlug: "saved-model", profileId: null },
  });
}

function runSettings(harnessId: ProviderId, model: string): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model,
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

function modelOption(harnessId: string, slug: string) {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    isDefault: true,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

function inactiveWrapper(props: { children: ReactNode }) {
  return (
    <SurfaceActivityProvider active={false}>
      {props.children}
    </SurfaceActivityProvider>
  );
}
import * as lastPick from "@/stores/composer/account-last-pick-store";

describe("useComposerToolbarStore selection reconciliation", () => {
  beforeEach(() => {
    harnessesData.value = undefined;
    providerListData.value = undefined;
    // Default to the LOADING window (no model data yet); tests that need a
    // resolved catalog assign `modelsData.value = { models: [...] }` explicitly.
    modelsData.value = undefined;
    modelsDataByProfile.clear();
    failedModelProfiles.clear();
    harnessQueryCalls.length = 0;
    modelQueryCalls.length = 0;
    harnessClientCalls.length = 0;
    modelClientCalls.length = 0;
    registeredComposerKinds.length = 0;
    registeredComposerControls.length = 0;
    registeredComposerCatalogSelections.length = 0;
    registeredComposerHostClients.length = 0;
    // Reset the sticky tier default so a tier-normalization test can't leak its
    // preference into a later test's seeded values.
    useSettingsStore.setState({ defaultServiceTier: "" });
    // The harness-memory store is a module singleton written by the recording
    // wrapper; reset so write assertions don't leak between tests.
    useComposerHarnessMemoryStore.getState().resetForTests();
    // The negotiated-manifest registry is ALSO module-level state (per-host,
    // keyed independently of the QueryClient/Zustand fixtures above), so a
    // manifest recorded for TEST_HOST_ID by one case would otherwise survive
    // into the next.
    resetNegotiatedManifests();
  });

  // Unmount each test's hook so a later `useSettingsStore.setState` can't
  // re-render a lingering store against the next test's mock catalog.
  afterEach(() => {
    cleanup();
  });

  it("uses the visible catalog for a new composer and preserves a chat-authoritative hidden model", async () => {
    seedDefault("opencode");
    harnessesData.value = { harnesses: [{ id: "opencode", available: true }] };
    providerListData.value = {
      providers: [
        { providerId: "opencode", hiddenModelProviders: ["openrouter"] },
      ],
    };
    modelsData.value = {
      models: [
        {
          ...modelOption("opencode", "hidden-model"),
          metadata: { openCodeProviderId: "openrouter" },
        },
        {
          ...modelOption("opencode", "visible-model"),
          metadata: { openCodeProviderId: "anthropic" },
        },
      ],
    };

    const newComposer = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );
    await waitFor(() =>
      expect(newComposer.result.current.getState().selection.modelSlug).toBe(
        "visible-model",
      ),
    );
    newComposer.unmount();

    const chatComposer = renderHook(() =>
      useComposerToolbarStore(
        null,
        {
          kind: "authoritative",
          settings: runSettings("opencode", "hidden-model"),
        },
        null,
        catalogScope(),
      ),
    );
    await waitFor(() =>
      expect(chatComposer.result.current.getState().selection.modelSlug).toBe(
        "hidden-model",
      ),
    );
  });

  it("waits for providers.list on 10.10 before confirming or recording a hidden default", async () => {
    seedDefault("opencode");
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "opencode",
        modelSlug: "hidden-model",
        profileId: null,
      },
    });
    harnessesData.value = { harnesses: [{ id: "opencode", available: true }] };
    modelsData.value = {
      models: [
        {
          ...modelOption("opencode", "hidden-model"),
          metadata: { openCodeProviderId: "openrouter" },
        },
        {
          ...modelOption("opencode", "visible-model"),
          metadata: { openCodeProviderId: "anthropic" },
        },
      ],
    };
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.list": { major: 10, minor: 10 },
    });
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "hidden-model",
      ),
    );
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);
    act(() => result.current.getState().setReasoning("high"));
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveHarnessSwitch(TEST_HOST_ID, "opencode").modelSlug,
    ).toBe("");

    providerListData.value = {
      providers: [
        { providerId: "opencode", hiddenModelProviders: ["openrouter"] },
      ],
    };
    rerender();
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "visible-model",
      ),
    );
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: {
          harnessId: "opencode",
          modelSlug: "visible-model",
          profileId: null,
        },
        reasoning: "medium",
        serviceTier: "",
      });
    });
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "visible-model" }),
      false,
      null,
    );
    expect(
      useComposerHarnessMemoryStore.getState().byHost[TEST_HOST_ID]
        ?.lastModelByHarness.opencode,
    ).toBe("visible-model");
  });

  it("defers a provider switch until providers.list resolves on 10.10", async () => {
    seedDefault("claude");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "opencode", available: true },
      ],
    };
    modelsData.value = {
      models: [modelOption("claude", "saved-model")],
    };
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.list": { major: 10, minor: 10 },
    });
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("saved-model"),
    );
    modelsData.value = {
      models: [
        {
          ...modelOption("opencode", "hidden-model"),
          metadata: { openCodeProviderId: "openrouter" },
        },
        {
          ...modelOption("opencode", "visible-model"),
          metadata: { openCodeProviderId: "anthropic" },
        },
      ],
    };
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "opencode", modelSlug: "", profileId: null },
        reasoning: "",
        serviceTier: "",
      });
    });

    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);
    expect(onSettingsChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ model: "hidden-model" }),
      false,
      null,
    );
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveHarnessSwitch(TEST_HOST_ID, "opencode").modelSlug,
    ).toBe("");

    providerListData.value = {
      providers: [
        { providerId: "opencode", hiddenModelProviders: ["openrouter"] },
      ],
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "visible-model",
      ),
    );
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        harnessId: "opencode",
        model: "visible-model",
      }),
      false,
      null,
    );
    expect(
      useComposerHarnessMemoryStore.getState().byHost[TEST_HOST_ID]
        ?.lastModelByHarness.opencode,
    ).toBe("visible-model");
  });

  it("does not wait for providers.list on a host without managed lines", async () => {
    seedDefault("opencode");
    harnessesData.value = { harnesses: [{ id: "opencode", available: true }] };
    modelsData.value = {
      models: [
        {
          ...modelOption("opencode", "hidden-model"),
          metadata: { openCodeProviderId: "openrouter" },
        },
        modelOption("opencode", "visible-model"),
      ],
    };
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.list": { major: 10, minor: 5 },
    });

    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "hidden-model",
      ),
    );
  });

  it("switches an authoritative chat with no OpenCode slug to a shown model", async () => {
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "opencode", available: true },
      ],
    };
    providerListData.value = {
      providers: [
        { providerId: "opencode", hiddenModelProviders: ["openrouter"] },
      ],
    };
    modelsData.value = {
      models: [
        {
          ...modelOption("opencode", "hidden-model"),
          metadata: { openCodeProviderId: "openrouter" },
        },
        {
          ...modelOption("opencode", "visible-model"),
          metadata: { openCodeProviderId: "anthropic" },
        },
      ],
    };
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.list": { major: 10, minor: 10 },
    });
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        {
          kind: "authoritative",
          settings: runSettings("claude", "claude-model"),
        },
        null,
        catalogScope(),
      ),
    );
    await waitFor(() =>
      expect(result.current.getState().catalog.models).toHaveLength(2),
    );

    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "opencode", modelSlug: "", profileId: null },
        reasoning: "",
        serviceTier: "",
      });
    });

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "visible-model",
      ),
    );
  });

  it("falls back by provider order when the default is unavailable", async () => {
    providerListData.value = { providers: [] };
    seedDefault("opencode");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
        { id: "opencode", available: false },
      ],
    };

    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    await waitFor(() =>
      expect(result.current.getState().selection).toEqual({
        harnessId: "codex",
        modelSlug: "",
        profileId: null,
      }),
    );
  });

  it("seeds an imported chat's source provider rather than the user's default", async () => {
    // The chat's own `ChatRunSettings` never resolved, so the composer is
    // seeded from the fallback the chat tile builds - and for an imported chat
    // that fallback is the provider it was imported FROM, not the Claude pair
    // this user last ran.
    seedDefault("claude");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    modelsData.value = { models: [modelOption("codex", "codex-default")] };

    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        fallbackSeedSource(
          importedChatSettingsSeed(
            runSettings("claude", "claude-remembered"),
            runSettings("claude", "claude-default"),
            "codex",
          ),
          null,
        ),
        null,
        catalogScope(),
      ),
    );

    // The model is the source provider's own catalog default: the seed carries
    // none, so the store resolves one the way it does for any picker seed.
    await waitFor(() =>
      expect(result.current.getState().selection).toEqual({
        harnessId: "codex",
        modelSlug: "codex-default",
        profileId: null,
      }),
    );
  });

  it("reroutes an imported chat whose source provider is unavailable on this host", async () => {
    seedDefault("claude");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: false },
      ],
    };

    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        fallbackSeedSource(
          importedChatSettingsSeed(
            null,
            runSettings("claude", "claude-default"),
            "codex",
          ),
          null,
        ),
        null,
        catalogScope(),
      ),
    );

    // Nothing special happens for an import here: the same availability pass
    // that rescues an unavailable default rescues this one.
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("claude"),
    );
  });

  it("leaves an available default selection untouched", async () => {
    seedDefault("claude");
    harnessesData.value = {
      harnesses: [
        { id: "codex", available: true },
        { id: "claude", available: true },
        { id: "opencode", available: false },
      ],
    };

    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    // Give the catalog-sync effect a chance to (not) reroute.
    await Promise.resolve();
    expect(result.current.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "saved-model",
      profileId: null,
    });
  });

  it("does nothing while the harness list is still loading", async () => {
    seedDefault("opencode");
    harnessesData.value = undefined;

    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    await Promise.resolve();
    expect(result.current.getState().selection.harnessId).toBe("opencode");
  });

  it("notifies settings changes from action setters, never from catalog sync", () => {
    seedDefault("claude");
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    act(() => {
      result.current.getState().setReasoning("high");
    });

    expect(onSettingsChange).toHaveBeenCalledTimes(1);
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ reasoningEffort: "high" }),
      false,
      null,
    );
  });

  it("defers settings changes until the model resolves", async () => {
    seedDefault("claude");
    useSettingsStore.setState({
      defaultSelection: { harnessId: "claude", modelSlug: "", profileId: null },
    });
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    act(() => {
      result.current.getState().setReasoning("high");
    });

    expect(onSettingsChange).not.toHaveBeenCalled();
    expect(result.current.getState().pendingSettingsEmit).toBe(true);

    modelsData.value = {
      models: [
        {
          harnessId: "claude",
          slug: "resolved-haiku",
          label: "Resolved Haiku",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    rerender();

    await waitFor(() =>
      expect(onSettingsChange).toHaveBeenCalledWith(
        expect.objectContaining({
          model: "resolved-haiku",
          reasoningEffort: "high",
        }),
        false,
        null,
      ),
    );
    expect(result.current.getState().pendingSettingsEmit).toBe(false);
  });

  it("clamps the permission to one the selected harness honors", async () => {
    // A chat seeded straight onto Cursor (advertises only `full_access`) keeps
    // the default `supervised` sticky - raw values are never clamped. The
    // derived `permission` must surface the harness-honored mode so the picker
    // label and the sent settings agree, instead of sending `supervised` and
    // being rejected.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "cursor",
        modelSlug: "composer",
        profileId: null,
      },
      defaultPermission: "supervised",
    });
    harnessesData.value = {
      harnesses: [
        {
          id: "cursor",
          available: true,
          supportedPermissionModes: ["full_access"],
        },
      ],
    };

    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    await waitFor(() =>
      expect(result.current.getState().permission).toBe("full_access"),
    );
    // The raw sticky preference survives for a later harness that honors it.
    expect(result.current.getState().values.permission).toBe("supervised");
  });

  // FIX 2: the HOST's own negotiated line, which no catalog ROW can
  // answer - a pre-`auto` host serves unconstrained rows like any other, so
  // without this a sticky `auto` survived the clamp on a machine whose
  // `chat.subscribe` line cannot carry the enum.
  it("clamps a sticky auto permission until the negotiated manifest proves this host knows auto, then keeps it", async () => {
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "claude",
        modelSlug: "sonnet",
        profileId: null,
      },
      defaultPermission: "auto",
    });
    harnessesData.value = {
      harnesses: [{ id: "claude", available: true }],
    };

    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    // No handshake recorded for TEST_HOST_ID yet - the safe direction demotes.
    await waitFor(() =>
      expect(result.current.getState().permission).toBe("auto_accept_edits"),
    );

    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    });
    // The registry write alone does not re-run `setCatalog` (the store reads
    // it only when the catalog-sync effect fires) - a new harnesses object
    // forces that effect's dependency array to actually change, the way a
    // real catalog refetch would.
    harnessesData.value = {
      harnesses: [{ id: "claude", available: true }],
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().permission).toBe("auto"),
    );
    // The raw sticky value was never touched by the clamp either way.
    expect(result.current.getState().values.permission).toBe("auto");
  });

  it("emits the normalized reasoning for the selected model", () => {
    seedDefault("codex");
    useSettingsStore.setState({ defaultReasoning: "high" });
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "low-only",
          label: "Low Only",
          description: null,
          isDefault: false,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    act(() => {
      result.current.getState().setSelection({
        harnessId: "codex",
        modelSlug: "low-only",
        profileId: null,
      });
    });

    expect(result.current.getState().reasoning).toBe("low");
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "low-only",
        reasoningEffort: "low",
      }),
      false,
      null,
    );
  });

  it("drops a carried service tier the selected model does not advertise", () => {
    seedDefault("codex");
    // Sticky "priority" (Codex Fast), as if carried from a prior GPT turn.
    useSettingsStore.setState({ defaultServiceTier: "priority" });
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "fast-only",
          label: "Fast Only",
          description: null,
          isDefault: false,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          // Only advertises "fast" (like Claude) - never "priority".
          defaultServiceTier: null,
          supportedServiceTiers: [
            { id: "fast", label: "Fast", description: null },
          ],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    act(() => {
      result.current.getState().setSelection({
        harnessId: "codex",
        modelSlug: "fast-only",
        profileId: null,
      });
    });

    // Display + emit drop the unsupported tier (picker shows fast off)...
    expect(result.current.getState().serviceTier).toBe("");
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ model: "fast-only", serviceTier: null }),
      false,
      null,
    );
    // ...but the raw preference survives for a later model that honors it.
    expect(result.current.getState().values.serviceTier).toBe("priority");
  });

  it("keeps a carried service tier the selected model advertises", () => {
    seedDefault("codex");
    useSettingsStore.setState({ defaultServiceTier: "priority" });
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "priority-capable",
          label: "Priority Capable",
          description: null,
          isDefault: false,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          defaultServiceTier: null,
          supportedServiceTiers: [
            { id: "priority", label: "Fast", description: null },
          ],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    act(() => {
      result.current.getState().setSelection({
        harnessId: "codex",
        modelSlug: "priority-capable",
        profileId: null,
      });
    });

    expect(result.current.getState().serviceTier).toBe("priority");
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "priority-capable",
        serviceTier: "priority",
      }),
      false,
      null,
    );
  });

  it("defers account-switch tier normalization until that profile catalog loads and keeps the profile on palette picks", async () => {
    const modelSlug = "gpt-shared-model";
    const profileAModel = {
      ...modelOption("codex", modelSlug),
      supportedServiceTiers: [
        { id: "ultrafast", label: "Ultrafast", description: null },
      ],
    };
    const profileBModel = {
      ...modelOption("codex", modelSlug),
      supportedServiceTiers: [
        { id: "priority", label: "Priority", description: null },
      ],
    };
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug,
        profileId: "profile-a",
      },
      defaultServiceTier: "ultrafast",
    });
    modelsDataByProfile.set("profile-a", { models: [profileAModel] });
    // The newly selected profile has no warm catalog yet.
    modelsDataByProfile.set("profile-b", undefined);
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        "landing",
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    await waitFor(() => {
      expect(result.current.getState().catalog.modelsProfileId).toBe(
        "profile-a",
      );
      expect(result.current.getState().serviceTier).toBe("ultrafast");
    });
    expect(onSettingsChange).not.toHaveBeenCalled();

    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "codex", modelSlug, profileId: "profile-b" },
        reasoning: "",
        serviceTier: "priority",
      });
    });
    expect(result.current.getState().pendingSettingsEmit).toBe(true);
    expect(onSettingsChange).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        modelQueryCalls.some((call) => call.profileId === "profile-b"),
      ).toBe(true);
    });
    expect(onSettingsChange).not.toHaveBeenCalled();

    modelsDataByProfile.set("profile-b", { models: [profileBModel] });
    rerender();

    await waitFor(() => {
      expect(onSettingsChange).toHaveBeenCalledTimes(1);
    });
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: modelSlug,
        profileId: "profile-b",
        serviceTier: "priority",
      }),
      false,
      null,
    );
    expect(result.current.getState().serviceTier).toBe("priority");
    expect(registeredComposerCatalogSelections.at(-1)).toEqual({
      harnessId: "codex",
      profileId: "profile-b",
    });

    act(() => {
      registeredComposerControls.at(-1)?.selectModel("codex", modelSlug);
    });
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: modelSlug,
        profileId: "profile-b",
      }),
      false,
      null,
    );
  });

  it("releases a failed account switch without carrying its prior tier into recovery", async () => {
    const modelSlug = "gpt-shared-model";
    const profileAModel = {
      ...modelOption("codex", modelSlug),
      supportedServiceTiers: [
        { id: "ultrafast", label: "Ultrafast", description: null },
      ],
    };
    const recoveredProfileBModel = {
      ...modelOption("codex", modelSlug),
      supportedServiceTiers: [
        { id: "ultrafast", label: "Ultrafast", description: null },
      ],
    };
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug,
        profileId: "profile-a",
      },
      defaultServiceTier: "ultrafast",
    });
    modelsDataByProfile.set("profile-a", { models: [profileAModel] });
    modelsDataByProfile.set("profile-b", undefined);
    failedModelProfiles.add("profile-b");
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        "landing",
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    await waitFor(() => {
      expect(result.current.getState().catalog.modelsProfileId).toBe(
        "profile-a",
      );
      expect(result.current.getState().serviceTier).toBe("ultrafast");
    });
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "codex", modelSlug, profileId: "profile-b" },
        reasoning: "",
        serviceTier: "priority",
      });
    });

    await waitFor(() => {
      expect(result.current.getState().pendingSettingsEmit).toBe(false);
      expect(onSettingsChange).toHaveBeenCalledTimes(1);
    });
    expect(result.current.getState().catalog.modelsFailed).toBe(true);
    expect(result.current.getState().selection.profileId).toBe("profile-b");
    expect(result.current.getState().values.serviceTier).toBe("");
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: modelSlug,
        profileId: "profile-b",
        serviceTier: null,
      }),
      false,
      null,
    );

    failedModelProfiles.delete("profile-b");
    modelsDataByProfile.set("profile-b", { models: [recoveredProfileBModel] });
    rerender();

    await waitFor(() => {
      expect(result.current.getState().catalog.modelsLoaded).toBe(true);
      expect(result.current.getState().selectedModel?.slug).toBe(modelSlug);
    });
    expect(result.current.getState().values.serviceTier).toBe("");
    expect(result.current.getState().serviceTier).toBe("");
    expect(onSettingsChange).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.getState().setPermission("auto_accept_edits");
    });
    expect(onSettingsChange).toHaveBeenCalledTimes(2);
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: modelSlug,
        profileId: "profile-b",
        serviceTier: null,
        permissionMode: "auto_accept_edits",
      }),
      false,
      null,
    );
  });

  it.each([
    { account: "ambient", profileId: null, profileKey: "<ambient>" },
    { account: "managed", profileId: "profile-a", profileKey: "profile-a" },
  ])(
    "preserves a seeded $account tier after a cold catalog failure and a permission edit",
    async ({ profileId, profileKey }) => {
      useSettingsStore.setState({
        defaultSelection: {
          harnessId: "codex",
          modelSlug: "saved-model",
          profileId,
        },
        defaultServiceTier: "ultrafast",
      });
      modelsDataByProfile.set(profileKey, undefined);
      failedModelProfiles.add(profileKey);
      const onSettingsChange = vi.fn();
      const { result } = renderHook(() =>
        useComposerToolbarStore(
          "landing",
          { kind: "none" },
          onSettingsChange,
          catalogScope(),
        ),
      );

      await waitFor(() => {
        expect(result.current.getState().catalog.modelsFailed).toBe(true);
        expect(result.current.getState().catalog.modelsProfileId).toBe(
          profileId,
        );
      });
      expect(result.current.getState().values.serviceTier).toBe("ultrafast");
      expect(result.current.getState().serviceTier).toBe("ultrafast");
      expect(onSettingsChange).not.toHaveBeenCalled();

      act(() => {
        result.current.getState().setPermission("auto_accept_edits");
      });

      expect(result.current.getState().values.serviceTier).toBe("ultrafast");
      expect(result.current.getState().serviceTier).toBe("ultrafast");
      expect(onSettingsChange).toHaveBeenLastCalledWith(
        expect.objectContaining({
          model: "saved-model",
          profileId,
          serviceTier: "ultrafast",
          permissionMode: "auto_accept_edits",
        }),
        false,
        null,
      );
    },
  );

  it("commits a (harness,model) selection in a single emit", async () => {
    // The combined action must patch selection + reasoning + tier in one
    // `update()`, so a commit emits exactly once - never the multiple emits a
    // sequenced setSelection/setReasoning/setServiceTier would produce.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "multi",
        profileId: null,
      },
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "multi",
          label: "Multi",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "medium", label: "Medium", description: null },
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    // Let the catalog load so the commit resolves a concrete slug and emits
    // (rather than deferring). The mount itself never emits.
    await waitFor(() =>
      expect(result.current.getState().catalog.models.length).toBe(1),
    );
    expect(onSettingsChange).not.toHaveBeenCalled();

    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "codex", modelSlug: "multi", profileId: null },
        reasoning: "high",
        serviceTier: "",
      });
    });

    expect(onSettingsChange).toHaveBeenCalledTimes(1);
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ model: "multi", reasoningEffort: "high" }),
      false,
      null,
    );
  });

  it("fires HarnessChanged once on a harness switch, not on a same-harness model change", () => {
    seedDefault("codex");
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );
    // The mount path (catalog sync / seed) never tracks; start from a clean count.
    trackSpy.mockClear();

    act(() => {
      result.current.getState().applyComposerSelection({
        selection: {
          harnessId: "claude",
          modelSlug: "some-model",
          profileId: null,
        },
        reasoning: "",
        serviceTier: "",
      });
    });

    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.HarnessChanged, {
      from: "codex",
      to: "claude",
    });

    // Same harness, different model: no harness-change analytics.
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: {
          harnessId: "claude",
          modelSlug: "another-model",
          profileId: null,
        },
        reasoning: "",
        serviceTier: "",
      });
    });

    expect(trackSpy).toHaveBeenCalledTimes(1);
    trackSpy.mockRestore();
  });

  it("drops sticky effort and tier to the model's defaults via the no-carry levers", async () => {
    // A commit through the combined action sets effort/tier from the SUPPLIED
    // values, so passing "" resolves to the selected model's own default
    // (effort) and drops the tier - even when the model would support the
    // sticky values. This is the per-(harness,model) "no carry" behavior.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "multi",
        profileId: null,
      },
      defaultReasoning: "high",
      defaultServiceTier: "priority",
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "multi",
          label: "Multi",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "medium", label: "Medium", description: null },
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [
            { id: "priority", label: "Fast", description: null },
          ],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    // The model supports both sticky values, so they carry before the commit.
    await waitFor(() =>
      expect(result.current.getState().selectedModel?.slug).toBe("multi"),
    );
    expect(result.current.getState().reasoning).toBe("high");
    expect(result.current.getState().serviceTier).toBe("priority");

    act(() => {
      result.current.getState().applyComposerSelection({
        selection: { harnessId: "codex", modelSlug: "multi", profileId: null },
        reasoning: "",
        serviceTier: "",
      });
    });

    // The supplied "" wins: effort falls to the model default, tier drops.
    expect(result.current.getState().reasoning).toBe("medium");
    expect(result.current.getState().serviceTier).toBe("");
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: "multi",
        reasoningEffort: "medium",
        serviceTier: null,
      }),
      false,
      null,
    );
  });

  it("presents a stale/delisted remembered slug as the first model for display and defers the emit", async () => {
    // A remembered slug comes from memory, not a loaded list, so it can be
    // delisted. Once THIS harness's catalog loads WITHOUT it, the derive
    // presents the first model + its default effort - for display and launch
    // only. The dead slug is neither confirmed (memory keeps the user's pick)
    // nor replaced in the raw sticky value, and a commit that still carries it
    // is HELD rather than emitted with the substitute: the chat's persisted
    // model only changes when the user picks one.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "delisted-old",
        profileId: null,
      },
      // No sticky effort, so the presented first model surfaces its OWN default.
      defaultReasoning: "",
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "survivor",
          label: "Survivor",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "medium", label: "Medium", description: null },
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    const onSettingsChange = vi.fn();
    const { result } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    // The dead slug presents as the first live model for display, with that
    // model's own default effort - never the stale slug.
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("survivor"),
    );
    expect(result.current.getState().reasoning).toBe("medium");
    expect(result.current.getState().selectionHealedForDisplay).toBe(true);
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);
    expect(result.current.getState().values.selection.modelSlug).toBe(
      "delisted-old",
    );

    // A commit that still carries the dead remembered slug (as the entry
    // points will, reading it from memory) is held: the substitute must not
    // reach the chat as its model.
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: {
          harnessId: "codex",
          modelSlug: "delisted-old",
          profileId: null,
        },
        reasoning: "",
        serviceTier: "",
      });
    });
    expect(onSettingsChange).not.toHaveBeenCalled();
    expect(result.current.getState().pendingSettingsEmit).toBe(true);

    // The user's explicit pick flushes the deferred edit with the real choice.
    act(() => {
      result.current.getState().applyComposerSelection({
        selection: {
          harnessId: "codex",
          modelSlug: "survivor",
          profileId: null,
        },
        reasoning: "",
        serviceTier: "",
      });
    });
    expect(onSettingsChange).toHaveBeenCalledTimes(1);
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "survivor", reasoningEffort: "medium" }),
      false,
      null,
    );
    expect(result.current.getState().selectionCatalogConfirmed).toBe(true);
  });

  it("emits immediately for a non-empty unvalidated slug but reports it not catalog-confirmed until validated", async () => {
    // Under the "gate only the write" decision the surface emit is NOT held: a
    // held non-empty remembered slug still propagates to live-settings the moment
    // it is edited. The `selectionCatalogConfirmed` flag - which the record
    // wrapper gates the MEMORY write on - is what stays false until the catalog
    // validates the slug, so an unvalidated slug reaches live-settings but is
    // never recorded.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "remembered",
        profileId: null,
      },
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    // Models query still loading: data is undefined.
    modelsData.value = undefined;
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    // Loading window: the remembered slug is held for display but unconfirmed.
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("remembered"),
    );
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);

    act(() => {
      result.current.getState().setReasoning("high");
    });

    // The edit emits immediately, carrying the held slug...
    expect(onSettingsChange).toHaveBeenCalledTimes(1);
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ model: "remembered", reasoningEffort: "high" }),
      false,
      null,
    );
    // ...but it is NOT catalog-confirmed yet, so the record write skips it.
    expect(result.current.getState().pendingSettingsEmit).toBe(false);

    // The catalog loads WITH the remembered slug -> confirmed flips true (no
    // spurious re-emit, since the resolved slug did not change).
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "remembered",
          label: "Remembered",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selectionCatalogConfirmed).toBe(true),
    );
    expect(onSettingsChange).toHaveBeenCalledTimes(1);
  });

  it("does not emit the first-model substitute when a delisted remembered slug loads absent", async () => {
    // Regression: a remembered slug absent on load used to "self-heal" X -> Y
    // and EMIT Y from the catalog load alone - so a single bad catalog (a
    // harness probe that timed out and answered with a fabricated one-row
    // list) rewrote the chat's persisted model on every device sharing it.
    // The load now presents Y for display only: no emit, no raw rewrite, not
    // confirmed.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "delisted-old",
        profileId: null,
      },
      defaultReasoning: "",
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    // Still loading: the dead slug is held, nothing emitted yet.
    modelsData.value = undefined;
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe(
        "delisted-old",
      ),
    );
    expect(onSettingsChange).not.toHaveBeenCalled();

    // The catalog loads WITHOUT the remembered slug -> presents the first
    // model, with that model's own default effort, and stays silent.
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "survivor",
          label: "Survivor",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "medium", label: "Medium", description: null },
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("survivor"),
    );
    expect(result.current.getState().reasoning).toBe("medium");
    expect(result.current.getState().selectionHealedForDisplay).toBe(true);
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);
    expect(result.current.getState().values.selection.modelSlug).toBe(
      "delisted-old",
    );
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("restores the remembered slug when the catalog reloads with it after a display-only substitution", async () => {
    // The point of not rewriting the raw slug: a catalog that merely FAILED to
    // list the model (a truncated or fabricated probe answer) is followed by
    // one that lists it again, and the user's selection comes back on its own -
    // with nothing emitted in either direction.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "remembered",
        profileId: null,
      },
      defaultReasoning: "",
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = undefined;
    const onSettingsChange = vi.fn();
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        { kind: "none" },
        onSettingsChange,
        catalogScope(),
      ),
    );

    const row = (slug: string) => modelOption("codex", slug);

    // Load WITHOUT the remembered slug -> presents the first model, silently.
    modelsData.value = { models: [row("survivor")] };
    rerender();
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("survivor"),
    );
    expect(result.current.getState().values.selection.modelSlug).toBe(
      "remembered",
    );

    // The query detaches / surface unloads: the raw slug is held for display.
    modelsData.value = undefined;
    rerender();
    await waitFor(() =>
      expect(result.current.getState().selection.modelSlug).toBe("remembered"),
    );
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);

    // A later load that lists it again confirms the user's own slug.
    modelsData.value = { models: [row("survivor"), row("remembered")] };
    rerender();
    await waitFor(() =>
      expect(result.current.getState().selectionCatalogConfirmed).toBe(true),
    );
    expect(result.current.getState().selection.modelSlug).toBe("remembered");
    expect(result.current.getState().selectionHealedForDisplay).toBe(false);
    expect(onSettingsChange).not.toHaveBeenCalled();
  });

  it("holds a valid remembered slug through the loading window without resetting it", async () => {
    // The inverse guard: while THIS harness's catalog is still loading, a valid
    // remembered slug must be HELD for display, not reset to the first model -
    // so the normal cross-harness loading window never blows away a good
    // selection. It is only reset once the catalog is actually loaded-without-it.
    useSettingsStore.setState({
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "remembered",
        profileId: null,
      },
    });
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = undefined;
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("codex"),
    );
    // Held verbatim during loading - NOT reset to "" or a first model.
    expect(result.current.getState().selection.modelSlug).toBe("remembered");
    expect(result.current.getState().selectionCatalogConfirmed).toBe(false);

    // Once the catalog loads and contains it, it survives and is now confirmed.
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "remembered",
          label: "Remembered",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selectionCatalogConfirmed).toBe(true),
    );
    expect(result.current.getState().selection.modelSlug).toBe("remembered");
  });

  it("re-seeds the store when the settings seed identity changes", async () => {
    seedDefault("codex");
    const seeds: { current: ChatRunSettings | null } = { current: null };
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        fallbackSeedSource(seeds.current, null),
        null,
        catalogScope(),
      ),
    );
    expect(result.current.getState().selection.harnessId).toBe("codex");

    seeds.current = {
      ultracode: false,
      harnessId: "claude",
      model: "haiku",
      permissionMode: "full_access",
      reasoningEffort: "low",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    };
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selection).toEqual({
        harnessId: "claude",
        modelSlug: "haiku",
        profileId: null,
      }),
    );
    expect(result.current.getState().permission).toBe("full_access");
  });

  it("ticket 07 round 2: converges the store's committed profileId when the resolved seed clears a stale pin, closing the fork-dialog transition window", () => {
    // Models a fork dialog's seed transitioning from a stale non-null
    // profileId (persisted seed) to null - exactly what
    // `resolveSeededProfileId` now produces once `providers.list` settles
    // empty. The production fix uses `useLayoutEffect`
    // (not a passive `useEffect`) for the re-seed, since only a layout
    // effect is guaranteed by React to complete before the next paint - the
    // real-world window a submit-on-click could otherwise land in. NOTE:
    // this synchronous `rerender()` + immediate assertion (no `waitFor`)
    // does NOT distinguish `useLayoutEffect` from `useEffect` here -
    // Testing Library's `act()` flushes both effect types before
    // `rerender()` returns in this harness (verified empirically), so this
    // test is a regression guard on the OUTCOME (the store converges to the
    // resolved seed), not a proof of the specific scheduling mechanism; the
    // `useLayoutEffect` choice itself rests on React's documented layout-
    // effect/paint ordering guarantee, not on this test.
    const seeds: { current: ChatRunSettings } = {
      current: {
        ultracode: false,
        harnessId: "claude",
        model: "opus",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: "work-uuid",
      },
    };
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        fallbackSeedSource(seeds.current, null),
        null,
        catalogScope(),
      ),
    );
    expect(result.current.getState().selection.profileId).toBe("work-uuid");

    seeds.current = { ...seeds.current, profileId: null };
    rerender();

    expect(result.current.getState().selection.profileId).toBeNull();
  });

  it("records memory even when the surface passes a null onSettingsChange", async () => {
    // Fork dialogs / add-node pass `onSettingsChange: null`. The always-on
    // recording wrapper must still populate memory on a confirmed user edit.
    seedDefault("codex");
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "saved-model",
          label: "Saved Model",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        },
      ],
    };
    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, catalogScope()),
    );

    await waitFor(() =>
      expect(result.current.getState().selectedModel?.slug).toBe("saved-model"),
    );

    act(() => {
      result.current.getState().setReasoning("high");
    });

    const memory = useComposerHarnessMemoryStore.getState();
    expect(memory.byHost[TEST_HOST_ID].lastModelByHarness.codex).toBe(
      "saved-model",
    );
    expect(
      memory.resolveModelSelection(TEST_HOST_ID, "codex", "saved-model")
        .reasoningEffort,
    ).toBe("high");
    // The write lands in this host's bucket, never the legacy
    // pre-host-scoping fallback.
    expect(memory.legacy.lastModelByHarness).toEqual({});
  });

  it("holds the selected model while the Start page computer restarts twice", () => {
    seedDefault("codex");
    const previous = useAuthStore.getState().contextMetadata;
    useAuthStore.setState({
      contextMetadata: { userId: "owner", username: "owner" },
    });
    harnessesData.value = { harnesses: [{ id: "codex", available: true }] };
    modelsData.value = { models: [modelOption("codex", "saved-model")] };
    const live = catalogScope();
    const { result, rerender } = renderHook(
      (scope: ComposerToolbarCatalogScope) =>
        useComposerToolbarStore("landing", { kind: "none" }, null, scope),
      { initialProps: live },
    );
    const model = () => result.current.getState().selectedModel?.slug;
    expect(model()).toBe("saved-model");
    const finish = moveComputer(TEST_HOST_ID, "owner", "team");
    for (const client of [null, live.hostClient, null]) {
      rerender({ ...live, hostClient: client });
      expect(model()).toBe("saved-model");
    }
    finish();
    expect(model()).toBeUndefined();
    useAuthStore.setState({ contextMetadata: previous });
  });

  it("detaches harness queries and command registration when inactive", () => {
    seedDefault("codex");
    renderHook(
      () =>
        useComposerToolbarStore(
          "landing",
          { kind: "none" },
          null,
          catalogScope(),
        ),
      {
        wrapper: inactiveWrapper,
      },
    );

    expect(harnessQueryCalls.at(-1)).toEqual({
      enabled: false,
      subscribed: false,
    });
    expect(modelQueryCalls.at(-1)).toEqual({
      harnessId: "codex",
      profileId: null,
      workingDirectory: null,
      enabled: false,
      subscribed: false,
    });
    expect(registeredComposerKinds.at(-1)).toBeNull();
  });

  it("keeps the resolved catalog while inactive so a background split pane's toolbar stays intact", () => {
    // Both members of a split are VISIBLE; only one is focused. Detaching the
    // query observers is right, but discarding the cached catalog with them left
    // the unfocused pane deriving `selectedModel: null` - which silently blanked
    // its own reasoning-effort and fast-mode chips, because both labels are
    // derived from the selected model's advertised options. The user sees the
    // composer's settings vanish just by clicking the other pane.
    seedDefault("codex");
    useSettingsStore.setState({ defaultReasoning: "high" });
    harnessesData.value = {
      harnesses: [
        { id: "codex", available: true, supportedPermissionModes: ["full"] },
      ],
    };
    modelsData.value = {
      models: [
        {
          harnessId: "codex",
          slug: "saved-model",
          label: "Saved Model",
          description: null,
          isDefault: true,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: [
            { id: "high", label: "High", description: null },
          ],
          defaultServiceTier: null,
          supportedServiceTiers: [
            { id: "priority", label: "Priority", description: null },
          ],
          metadata: {},
        },
      ],
    };

    const { result } = renderHook(
      () =>
        useComposerToolbarStore(
          "landing",
          { kind: "none" },
          null,
          catalogScope(),
        ),
      { wrapper: inactiveWrapper },
    );

    // The observers are still released - that half of the gate must not regress.
    expect(harnessQueryCalls.at(-1)).toEqual({
      enabled: false,
      subscribed: false,
    });

    const state = result.current.getState();
    // The chips render off the selected model; the harness slice goes with it.
    expect(state.selectedModel?.slug).toBe("saved-model");
    expect(state.selectedModel?.supportedReasoningEfforts).toEqual([
      { id: "high", label: "High", description: null },
    ]);
    expect(state.reasoning).toBe("high");
    expect(state.supportedPermissionModes).toEqual(["full"]);
  });

  it("issues the catalog queries against the EXACT hostClient passed in, never a fallback to the default host's client", async () => {
    seedDefault("codex");
    const hostBClient = buildTestHostClient("host-b");
    harnessesData.value = {
      harnesses: [{ id: "codex", available: true }],
    };

    renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, {
        hostClient: hostBClient,
        hostId: "host-b",
        chatLineCarriesAutoMode: null,
        ultracodeCarried: false,
        stagedSurfaceKey: null,
        sendsToRestingSandbox: false,
      }),
    );

    await waitFor(() => expect(harnessClientCalls.length).toBeGreaterThan(0));
    // The exact object identity of the passed client, not merely "some
    // client" - a regression that quietly substituted the app-wide default
    // host's client would still pass an identity-blind assertion here.
    expect(harnessClientCalls.at(-1)).toBe(hostBClient);
    expect(harnessClientCalls.at(-1)).not.toBe(DEFAULT_TEST_HOST_CLIENT);
    expect(modelClientCalls.at(-1)).toBe(hostBClient);
    expect(modelClientCalls.at(-1)).not.toBe(DEFAULT_TEST_HOST_CLIENT);
  });

  it("forwards a null hostClient verbatim - the catalog stays empty rather than borrowing the default host's cache", async () => {
    seedDefault("codex");
    const { result } = renderHook(() =>
      useComposerToolbarStore(null, { kind: "none" }, null, {
        hostClient: null,
        hostId: null,
        chatLineCarriesAutoMode: null,
        ultracodeCarried: false,
        stagedSurfaceKey: null,
        sendsToRestingSandbox: false,
      }),
    );

    await Promise.resolve();
    // `null` reaches the query hooks unchanged - never silently swapped for
    // the default-host client the OTHER tests in this file use.
    expect(harnessClientCalls.at(-1)).toBeNull();
    expect(modelClientCalls.at(-1)).toBeNull();
    // The mocked hooks model a `null` client as a disabled query (`data:
    // undefined`), exactly like the real `…ForClient` hooks do - so nothing
    // renders for this composer, even though `harnessesData.value` /
    // `modelsData.value` are the SAME module-level fixtures every other test
    // in this file populates and reads through the default client.
    expect(result.current.getState().catalog.harnesses).toBeUndefined();
    expect(result.current.getState().selectedModel).toBeNull();
  });

  it("registers the focused-composer controls with the SAME hostClient as catalog.hostClient, and re-registers when it changes", () => {
    seedDefault("codex");
    const hostAClient = buildTestHostClient("host-a");
    const hostBClient = buildTestHostClient("host-b");

    const { rerender } = renderHook(
      (props: { hostClient: HostClient<HostRpcRegistry>; hostId: string }) =>
        useComposerToolbarStore("landing", { kind: "none" }, null, {
          hostClient: props.hostClient,
          hostId: props.hostId,
          chatLineCarriesAutoMode: null,
          ultracodeCarried: false,
          stagedSurfaceKey: null,
          sendsToRestingSandbox: false,
        }),
      { initialProps: { hostClient: hostAClient, hostId: "host-a" } },
    );

    expect(registeredComposerKinds.at(-1)).toBe("landing");
    expect(registeredComposerHostClients.at(-1)).toBe(hostAClient);

    rerender({ hostClient: hostBClient, hostId: "host-b" });

    expect(registeredComposerKinds.at(-1)).toBe("landing");
    expect(registeredComposerHostClients.at(-1)).toBe(hostBClient);
    // A genuine re-registration - a SECOND recorded call, not the first call's
    // argument silently mutating in place.
    expect(registeredComposerHostClients).toEqual([hostAClient, hostBClient]);
  });
});

describe("useComposerToolbarStore on an awake sandbox host", () => {
  const SANDBOX_HOST_ID = "sbx-host";

  beforeEach(() => {
    // Codex is the person's pick; the host reports it unavailable and Claude
    // runnable.
    seedDefault("codex");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: false },
      ],
    };
    modelsData.value = undefined;
    installHostDirectoryRows([sandboxHostEntry(SANDBOX_HOST_ID, null)]);
  });

  afterEach(() => {
    resetHostDirectoryRows();
    cleanup();
  });

  function renderOnSandbox(codexPack: ProviderManagedInstallState) {
    return renderOn(SANDBOX_HOST_ID, codexPack);
  }

  function renderOn(hostId: string, codexPack: ProviderManagedInstallState) {
    providerListData.value = { providers: [providerRow("codex", codexPack)] };
    return renderHook(() =>
      useComposerToolbarStore(null, fallbackSeedSource(null, null), null, {
        hostClient: DEFAULT_TEST_HOST_CLIENT,
        hostId,
        chatLineCarriesAutoMode: null,
        ultracodeCarried: false,
        stagedSurfaceKey: null,
        sendsToRestingSandbox: false,
      }),
    );
  }

  it("swaps an unavailable pick whose install failed to the first runnable harness, as on a computer", async () => {
    const { result } = renderOnSandbox({
      status: "error",
      reason: "disk-full",
      message: "ENOSPC",
      retryAtMs: null,
    });

    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("claude"),
    );
  });

  it.each([
    { kind: "a sandbox", hostId: SANDBOX_HOST_ID },
    { kind: "a computer", hostId: "laptop-host" },
  ])(
    "keeps a pick whose pack is still downloading with nothing else to run it on $kind",
    async ({ hostId }) => {
      const { result } = renderOn(hostId, {
        status: "downloading",
        percent: 40,
      });

      await waitFor(() =>
        expect(result.current.getState().catalog.harnesses).toBeDefined(),
      );
      expect(result.current.getState().selection.harnessId).toBe("codex");
    },
  );

  const FAILED_WITH_RETRY: ProviderManagedInstallState = {
    status: "error",
    reason: "disk-full",
    message: "ENOSPC",
    retryAtMs: 5_000,
  };

  function setCodexPack(codexPack: ProviderManagedInstallState): void {
    providerListData.value = { providers: [providerRow("codex", codexPack)] };
  }

  it("shows the agent that can run as soon as an install fails, though a retry is scheduled", async () => {
    const { result, rerender } = renderOnSandbox({
      status: "downloading",
      percent: 40,
    });
    await waitFor(() =>
      expect(result.current.getState().catalog.harnesses).toBeDefined(),
    );
    expect(result.current.getState().selection.harnessId).toBe("codex");

    setCodexPack(FAILED_WITH_RETRY);
    rerender();

    expect(result.current.getState().selection.harnessId).toBe("claude");
  });

  it("holds the pick again when a failed install starts downloading again", async () => {
    const { result, rerender } = renderOnSandbox(FAILED_WITH_RETRY);
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("claude"),
    );

    setCodexPack({ status: "downloading", percent: 10 });
    rerender();

    expect(result.current.getState().selection.harnessId).toBe("codex");
  });

  it("never writes the swap, and emits the pick's own settings once it can run again", async () => {
    const efforts = ["low", "high"].map((id) => ({
      id,
      label: id,
      description: null,
    }));
    // Both agents have the model and the efforts, so a written swap would have
    // something to emit.
    modelsData.value = {
      models: ["claude", "codex"].map((harnessId) => ({
        ...modelOption(harnessId, "saved-model"),
        supportedReasoningEfforts: efforts,
      })),
    };
    const listCodex = (available: boolean) => {
      harnessesData.value = {
        harnesses: [
          { id: "claude", available: true },
          { id: "codex", available },
        ],
      };
    };
    const onSettingsChange = vi.fn();
    setCodexPack(FAILED_WITH_RETRY);
    const { result, rerender } = renderHook(() =>
      useComposerToolbarStore(
        null,
        fallbackSeedSource(null, null),
        onSettingsChange,
        { ...catalogScope(), hostId: SANDBOX_HOST_ID },
      ),
    );
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("claude"),
    );

    act(() => {
      result.current.getState().setReasoning("high");
    });
    expect(onSettingsChange).not.toHaveBeenCalled();

    listCodex(false);
    rerender();
    expect(result.current.getState().selection.harnessId).toBe("claude");
    expect(onSettingsChange).not.toHaveBeenCalled();

    listCodex(true);
    rerender();

    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("codex"),
    );
    expect(onSettingsChange.mock.calls).toEqual([
      [
        expect.objectContaining({
          harnessId: "codex",
          model: "saved-model",
          reasoningEffort: "high",
        }),
        false,
        null,
      ],
    ]);
  });

  it("says the pick is downloading only while it downloads with nothing else to run it", () => {
    const { result, rerender } = renderOnSandbox({
      status: "downloading",
      percent: 40,
    });
    const after = (codexPack: ProviderManagedInstallState) => {
      setCodexPack(codexPack);
      rerender();
      return result.current.getState().pickDownloading;
    };

    expect(result.current.getState().pickDownloading).toBe(true);
    expect(after({ status: "installed" })).toBe(false);
    expect(after({ status: "downloading", percent: 10 })).toBe(true);
    expect(after(FAILED_WITH_RETRY)).toBe(false);
  });
});

describe("useComposerToolbarStore and the account's last pick", () => {
  const PICK = {
    harnessId: "codex",
    model: "picked-model",
    reasoningEffort: null,
    serviceTier: null,
  } as const;

  beforeEach(() => {
    seedDefault("claude");
    harnessesData.value = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    providerListData.value = undefined;
    modelsDataByProfile.clear();
    failedModelProfiles.clear();
    modelsData.value = {
      models: [
        modelOption("claude", "saved-model"),
        modelOption("codex", "first-model"),
        modelOption("codex", "picked-model"),
      ],
    };
    useComposerHarnessMemoryStore.getState().resetForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function renderBox(
    startPick: ComposerToolbarCatalogScope["startPick"],
    onSettingsChange: (() => void) | null,
  ) {
    return renderHook(
      (props: {
        readonly startPick: ComposerToolbarCatalogScope["startPick"];
      }) =>
        useComposerToolbarStore(null, { kind: "none" }, onSettingsChange, {
          ...catalogScope(),
          startPick: props.startPick,
        }),
      { initialProps: { startPick } },
    );
  }

  it("takes a pick that arrives after it opened, and records nothing for it", async () => {
    const record = vi.spyOn(lastPick, "recordAccountLastPick");
    const { result, rerender } = renderBox(undefined, vi.fn());

    rerender({ startPick: PICK });

    await waitFor(() =>
      expect(result.current.getState().selection).toMatchObject({
        harnessId: "codex",
        modelSlug: "picked-model",
      }),
    );
    expect(record).not.toHaveBeenCalled();
  });

  it("does not move once the person has chosen something in it", async () => {
    const { result, rerender } = renderBox(null, vi.fn());
    await waitFor(() =>
      expect(result.current.getState().selectionCatalogConfirmed).toBe(true),
    );

    act(() => {
      result.current.getState().setReasoning("high");
    });
    rerender({ startPick: PICK });

    expect(result.current.getState().selection.harnessId).toBe("claude");
  });

  it("records a model the person picks", async () => {
    const record = vi.spyOn(lastPick, "recordAccountLastPick");
    const { result } = renderBox(null, vi.fn());
    await waitFor(() =>
      expect(result.current.getState().selectionCatalogConfirmed).toBe(true),
    );

    act(() => {
      registeredComposerControls.at(-1)?.selectModel("codex", "picked-model");
    });

    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ harnessId: "codex", model: "picked-model" }),
    );
  });

  it("passes over a model this computer's list does not have", async () => {
    modelsData.value = {
      models: [modelOption("codex", "first-model")],
    };

    const { result } = renderBox({ ...PICK, model: "gone-model" }, null);

    await waitFor(() =>
      expect(result.current.getState().selection).toMatchObject({
        harnessId: "codex",
        modelSlug: "first-model",
      }),
    );
  });
});
