import { beforeEach, describe, expect, it } from "vitest";
import type {
  HarnessOption,
  ProviderId,
} from "@/components/home/data/landing-options";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { composerHarnessMemoryKey } from "@/lib/persist";

const STORAGE_KEY = composerHarnessMemoryKey(null);

const HOST_A = "host-a";
const HOST_B = "host-b";

function resetMemory(): void {
  window.localStorage.clear();
  useComposerHarnessMemoryStore.persist.setOptions({ name: STORAGE_KEY });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
}

describe("commitProfileSelection", () => {
  beforeEach(resetMemory);

  it("changes only the profile when provider memory contains different model settings", () => {
    useComposerHarnessMemoryStore.getState().record(HOST_A, {
      ultracode: false,
      harnessId: "claude",
      model: "opus-4",
      permissionMode: "supervised",
      reasoningEffort: "low",
      serviceTier: "standard",
      agentMode: "regular",
      profileId: "profile-b",
    });

    const emitted: Array<{
      model: string;
      profileId: string | null;
      reasoningEffort: string | null;
      serviceTier: string | null;
    }> = [];
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-1",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-4.5",
          profileId: "profile-a",
        },
        reasoning: "high",
        serviceTier: "fast",
      },
      onSettingsChange: (settings) =>
        emitted.push({
          model: settings.model,
          profileId: settings.profileId,
          reasoningEffort: settings.reasoningEffort,
          serviceTier: settings.serviceTier,
        }),
      tuiOnly: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_A,
    });

    commitProfileSelection(store, "profile-b");

    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "sonnet-4.5",
      profileId: "profile-b",
    });
    expect(store.getState().reasoning).toBe("high");
    expect(store.getState().serviceTier).toBe("fast");
    expect(emitted.at(-1)).toEqual({
      model: "sonnet-4.5",
      profileId: "profile-b",
      reasoningEffort: "high",
      serviceTier: "fast",
    });
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveLastProfile(HOST_A, "claude"),
    ).toBe("profile-b");
  });
});

describe("commitSelection - provider switch", () => {
  beforeEach(resetMemory);

  it("restores the provider's last model independently of its selected profile", () => {
    useComposerHarnessMemoryStore.getState().record(HOST_A, {
      ultracode: false,
      harnessId: "claude",
      model: "opus-4",
      permissionMode: "supervised",
      reasoningEffort: "low",
      serviceTier: null,
      agentMode: "regular",
      profileId: "profile-b",
    });
    useComposerHarnessMemoryStore.getState().record(HOST_A, {
      ultracode: false,
      harnessId: "claude",
      model: "sonnet-4.5",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: "fast",
      agentMode: "regular",
      profileId: "profile-a",
    });

    const emitted: Array<{ modelSlug: string; profileId: string | null }> = [];
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-1",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
        reasoning: "high",
        serviceTier: "",
      },
      onSettingsChange: (settings) =>
        emitted.push({
          modelSlug: settings.model,
          profileId: settings.profileId,
        }),
      tuiOnly: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_A,
    });

    // Provider-rail click: modelSlug is null, so the provider switch restores
    // its last model/config while committing the independently chosen profile.
    commitSelection(store, "claude", null, "profile-b");

    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "sonnet-4.5",
      profileId: "profile-b",
    });
    expect(store.getState().reasoning).toBe("high");
    expect(store.getState().serviceTier).toBe("fast");
    expect(emitted.at(-1)).toEqual({
      modelSlug: "sonnet-4.5",
      profileId: "profile-b",
    });
  });
});

describe("commitSelection - host scoping", () => {
  beforeEach(resetMemory);

  it("reads and writes harness memory keyed by the toolbar store's catalog.hostId, not another host's", () => {
    useComposerHarnessMemoryStore.getState().record(HOST_A, {
      ultracode: false,
      harnessId: "claude",
      model: "opus-4",
      permissionMode: "supervised",
      reasoningEffort: "low",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    });

    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-host-b",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
        reasoning: "high",
        serviceTier: "",
      },
      onSettingsChange: null,
      tuiOnly: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_B,
    });

    // Host B has no memory of its own, so the provider switch does NOT pick
    // up host A's remembered model.
    commitSelection(store, "claude", null, null);

    expect(store.getState().selection.modelSlug).toBe("");
  });

  it("commits and records against the store's own host, leaving other hosts untouched", () => {
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-host-a",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
        reasoning: "high",
        serviceTier: "",
      },
      onSettingsChange: null,
      tuiOnly: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_A,
    });

    commitSelection(store, "claude", "sonnet-4.5", "profile-a");

    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveLastProfile(HOST_A, "claude"),
    ).toBe("profile-a");
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveLastProfile(HOST_B, "claude"),
    ).toBeNull();
  });

  it("drops the memory write entirely when the store's catalog has no resolved host yet", () => {
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-null-host",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-4.5",
          profileId: null,
        },
        reasoning: "high",
        serviceTier: "",
      },
      onSettingsChange: null,
      tuiOnly: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: null,
    });

    commitSelection(store, "claude", "sonnet-4.5", "profile-a");

    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });
});

function harness(id: ProviderId): HarnessOption {
  return {
    id,
    label: id,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui", "tui"],
    requiresApiKey: false,
    supportedPermissionModes: ["supervised", "full_access"],
    nativeAutoJudge: false,
    availabilityPending: false,
  };
}

/** A store whose saved harness is Claude; pushing a catalog without it reroutes. */
function claudeStore(): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "fallback-order",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: { harnessId: "claude", modelSlug: "", profileId: null },
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: null,
    tuiOnly: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST_A,
  });
}

function pushHarnesses(
  store: ComposerToolbarStore,
  harnesses: ReadonlyArray<HarnessOption>,
): void {
  store.getState().setCatalog({
    hostId: HOST_A,
    harnesses,
    modelsHarnessId: "claude",
    models: [],
    modelsLoaded: false,
    tuiOnly: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    keepsUnavailablePick: false,
  });
}

describe("composer fallback order when the saved harness is unavailable", () => {
  const unavailableClaude: HarnessOption = {
    ...harness("claude"),
    available: false,
  };
  const unavailableCodex: HarnessOption = {
    ...harness("codex"),
    available: false,
  };

  it("prefers a signed-in harness over signed-out Antigravity, and falls back to Antigravity when every eligible harness is signed out", () => {
    const signedOutAntigravity: HarnessOption = {
      ...harness("antigravity"),
      authStatus: "unauthenticated",
    };
    const store = claudeStore();
    pushHarnesses(store, [
      unavailableCodex,
      unavailableClaude,
      signedOutAntigravity,
      { ...harness("opencode"), authStatus: "authenticated" },
    ]);
    expect(store.getState().selection.harnessId).toBe("opencode");

    const allSignedOut = claudeStore();
    pushHarnesses(allSignedOut, [
      unavailableCodex,
      unavailableClaude,
      signedOutAntigravity,
      { ...harness("opencode"), authStatus: "unauthenticated" },
    ]);
    expect(allSignedOut.getState().selection.harnessId).toBe("antigravity");
  });

  it.each(["unknown", "unavailable", undefined] as const)(
    "prefers an authenticated or configured harness over one whose auth is %s",
    (unsettledAuthStatus) => {
      for (const readyAuthStatus of ["authenticated", "configured"] as const) {
        const store = claudeStore();
        pushHarnesses(store, [
          unavailableCodex,
          unavailableClaude,
          unsettledAuthStatus === undefined
            ? harness("antigravity")
            : { ...harness("antigravity"), authStatus: unsettledAuthStatus },
          { ...harness("opencode"), authStatus: readyAuthStatus },
        ]);
        expect(store.getState().selection.harnessId).toBe("opencode");
      }
    },
  );

  it("keeps canonical order when both are ready, or when the host reports no auth at all", () => {
    const bothReady = claudeStore();
    pushHarnesses(bothReady, [
      unavailableCodex,
      unavailableClaude,
      { ...harness("antigravity"), authStatus: "authenticated" },
      { ...harness("opencode"), authStatus: "authenticated" },
    ]);
    expect(bothReady.getState().selection.harnessId).toBe("antigravity");

    const legacyHost = claudeStore();
    pushHarnesses(legacyHost, [
      unavailableCodex,
      unavailableClaude,
      harness("antigravity"),
      harness("opencode"),
    ]);
    expect(legacyHost.getState().selection.harnessId).toBe("antigravity");
  });
});
