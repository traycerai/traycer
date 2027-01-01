import { beforeEach, describe, expect, it } from "vitest";
import {
  createComposerToolbarStore,
  type ComposerToolbarCatalog,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import {
  commitProfileSelection,
  commitSelection,
} from "@/stores/composer/commit-selection";
import type {
  HarnessOption,
  ModelOption,
  ProviderId,
} from "@/components/home/data/landing-options";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { composerHarnessMemoryKey } from "@/lib/persist";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

const STORAGE_KEY = composerHarnessMemoryKey(null);

const HOST_A = "host-a";
const HOST_B = "host-b";

function model(harnessId: ProviderId, slug: string): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: ["low", "high"].map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers: [{ id: "fast", label: "Fast", description: null }],
    metadata: {},
  };
}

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

function settledCatalog(
  modelsHarnessId: ProviderId,
  modelsProfileId: string | null,
  models: ReadonlyArray<ModelOption>,
): ComposerToolbarCatalog {
  return {
    hostId: HOST_A,
    harnesses: [harness("claude"), harness("codex")],
    modelsHarnessId,
    modelsProfileId,
    models,
    modelsLoaded: true,
    modelsFailed: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    keepsUnavailablePick: false,
  };
}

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
    expect(emitted).toEqual([]);

    store
      .getState()
      .setCatalog(
        settledCatalog("claude", "profile-b", [model("claude", "sonnet-4.5")]),
      );

    expect(store.getState().pendingSettingsEmit).toBe(false);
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
    expect(emitted).toEqual([]);

    store
      .getState()
      .setCatalog(
        settledCatalog("claude", "profile-b", [model("claude", "sonnet-4.5")]),
      );

    expect(store.getState().pendingSettingsEmit).toBe(false);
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
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: null,
    });

    commitSelection(store, "claude", "sonnet-4.5", "profile-a");

    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
  });
});

function claudeStore(hostId: string | null): ComposerToolbarStore {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: `seed-pick-${hostId}`,
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "sonnet-4.5",
        profileId: "profile-a",
      },
      reasoning: "high",
      serviceTier: "",
    },
    onSettingsChange: (settings) =>
      useComposerHarnessMemoryStore.getState().record(hostId, settings),
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId,
  });
}

describe("the explicit account pick", () => {
  beforeEach(resetMemory);

  it("keeps the latest profile pick for the harness across hosts, the Terminal login included", () => {
    commitProfileSelection(claudeStore(HOST_A), "profile-a");
    commitProfileSelection(claudeStore(HOST_B), "profile-b");

    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness,
    ).toEqual({ claude: "profile-b" });

    commitProfileSelection(claudeStore(HOST_A), null);

    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness,
    ).toEqual({ claude: null });
  });

  it("is not made by a store that keeps out of composer memory", () => {
    // The judge and fallback-destination pickers carry no catalog host.
    commitProfileSelection(claudeStore(null), "profile-b");

    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness,
    ).toEqual({});
  });

  it("is not made by a model pick or a settings edit on the shown account", () => {
    const store = claudeStore(HOST_A);
    store
      .getState()
      .setCatalog(
        settledCatalog("claude", "profile-a", [
          model("claude", "sonnet-4.5"),
          model("claude", "opus-4"),
        ]),
      );

    commitSelection(store, "claude", "opus-4", "profile-a");
    store.getState().setPermission("full_access");
    store.getState().setReasoning("low");

    // The edits reached the per-host settings memory.
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveModelSelection(HOST_A, "claude", "opus-4").reasoningEffort,
    ).toBe("low");
    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness,
    ).toEqual({});
  });
});

describe("composer fallback order when saved harness is unavailable", () => {
  beforeEach(resetMemory);

  it("prefers a signed-in available harness over signed-out Antigravity, falling back to Antigravity when all available harnesses are signed out", () => {
    const store = claudeStore(HOST_A);
    const unavailableCodex: HarnessOption = {
      ...harness("codex"),
      available: false,
    };
    const unavailableClaude: HarnessOption = {
      ...harness("claude"),
      available: false,
    };
    const signedOutAntigravity: HarnessOption = {
      ...harness("antigravity"),
      authStatus: "unauthenticated",
    };
    const signedInOpenCode: HarnessOption = {
      ...harness("opencode"),
      authStatus: "authenticated",
    };
    store.getState().setCatalog({
      ...settledCatalog("opencode", null, [model("opencode", "glm")]),
      harnesses: [
        unavailableCodex,
        unavailableClaude,
        signedOutAntigravity,
        signedInOpenCode,
      ],
    });
    expect(store.getState().selection.harnessId).toBe("opencode");

    const signedOutOpenCode: HarnessOption = {
      ...harness("opencode"),
      authStatus: "unauthenticated",
    };
    store.getState().setCatalog({
      ...settledCatalog("antigravity", null, [
        model("antigravity", "gemini-pro"),
      ]),
      harnesses: [
        unavailableCodex,
        unavailableClaude,
        signedOutAntigravity,
        signedOutOpenCode,
      ],
    });
    expect(store.getState().selection.harnessId).toBe("antigravity");
  });

  it("prefers authenticated or configured harnesses over pending unknown, unavailable, or omitted auth statuses", () => {
    const unavailableCodex: HarnessOption = {
      ...harness("codex"),
      available: false,
    };
    const unavailableClaude: HarnessOption = {
      ...harness("claude"),
      available: false,
    };
    for (const unsettledAuthStatus of [
      "unknown",
      "unavailable",
      undefined,
    ] as const) {
      for (const readyAuthStatus of ["authenticated", "configured"] as const) {
        const store = claudeStore(HOST_A);
        const unsettledAntigravity: HarnessOption = {
          ...harness("antigravity"),
          ...(unsettledAuthStatus === undefined
            ? {}
            : { authStatus: unsettledAuthStatus }),
        };
        const readyOpenCode: HarnessOption = {
          ...harness("opencode"),
          authStatus: readyAuthStatus,
        };
        store.getState().setCatalog({
          ...settledCatalog("opencode", null, [model("opencode", "glm")]),
          harnesses: [
            unavailableCodex,
            unavailableClaude,
            unsettledAntigravity,
            readyOpenCode,
          ],
        });
        expect(store.getState().selection.harnessId).toBe("opencode");
      }
    }

    // Both ready -> canonical order wins (antigravity 3rd ahead of opencode).
    const canonicalStore = claudeStore(HOST_A);
    canonicalStore.getState().setCatalog({
      ...settledCatalog("antigravity", null, [
        model("antigravity", "gemini-pro"),
      ]),
      harnesses: [
        unavailableCodex,
        unavailableClaude,
        { ...harness("antigravity"), authStatus: "authenticated" },
        { ...harness("opencode"), authStatus: "authenticated" },
      ],
    });
    expect(canonicalStore.getState().selection.harnessId).toBe("antigravity");

    // Older host omitting authStatus everywhere -> keeps canonical order.
    const legacyHostStore = claudeStore(HOST_A);
    legacyHostStore.getState().setCatalog({
      ...settledCatalog("antigravity", null, [
        model("antigravity", "gemini-pro"),
      ]),
      harnesses: [
        unavailableCodex,
        unavailableClaude,
        harness("antigravity"),
        harness("opencode"),
      ],
    });
    expect(legacyHostStore.getState().selection.harnessId).toBe("antigravity");
  });
});

describe("a pick made while another agent or model is shown in place of the person's", () => {
  beforeEach(resetMemory);

  /**
   * Codex's gpt-5 picked. `codexAvailable` says whether the host can run Codex,
   * and `codexModel` is the one model Codex then lists.
   */
  function codexPick(codexAvailable: boolean, codexModel: string) {
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-swap",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5",
          profileId: "profile-a",
        },
        reasoning: "high",
        serviceTier: "",
      },
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_A,
    });
    const shownHarnessId = codexAvailable ? "codex" : "claude";
    store.getState().setCatalog({
      ...settledCatalog(
        shownHarnessId,
        // An agent shown in place of the pick is shown with no account.
        codexAvailable ? "profile-a" : null,
        codexAvailable
          ? [model("codex", codexModel)]
          : [model("claude", "opus-4"), model("claude", "sonnet-4.5")],
      ),
      harnesses: [
        harness("claude"),
        { ...harness("codex"), available: codexAvailable },
      ],
    });
    expect(store.getState().selection.harnessId).toBe(shownHarnessId);
    const picks: unknown[] = [];
    store.setState({ onExplicitPick: (pick) => picks.push(pick) });
    return { store, picks };
  }

  it("reports the shown agent with a model picked on it", () => {
    const { store, picks } = codexPick(false, "gpt-5");

    commitSelection(store, "claude", "sonnet-4.5", null);

    expect(picks).toEqual([
      expect.objectContaining({ harnessId: "claude", model: "sonnet-4.5" }),
    ]);
  });

  it("reports the shown agent and its model with an account picked on it", () => {
    const { store, picks } = codexPick(false, "gpt-5");

    commitProfileSelection(store, "profile-b");

    expect(picks).toEqual([
      expect.objectContaining({
        harnessId: "claude",
        model: "opus-4",
        profileId: "profile-b",
      }),
    ]);
  });

  it("reports only the account when the person's own agent is shown", () => {
    const { store, picks } = codexPick(true, "gpt-5");

    commitProfileSelection(store, "profile-b");

    expect(picks).toEqual([{ profileId: "profile-b" }]);
  });

  it("keeps the person's model through an account that does not list it", () => {
    const { store, picks } = codexPick(true, "gpt-6");
    const emitted: ChatRunSettings[] = [];
    store.setState({ onSettingsChange: (settings) => emitted.push(settings) });
    expect(store.getState().selection.modelSlug).toBe("gpt-6");

    commitProfileSelection(store, "profile-b");
    store
      .getState()
      .setCatalog(
        settledCatalog("codex", "profile-b", [
          model("codex", "gpt-6"),
          model("codex", "gpt-5"),
        ]),
      );

    expect(picks).toEqual([{ profileId: "profile-b" }]);
    expect(store.getState().selection).toEqual({
      harnessId: "codex",
      modelSlug: "gpt-5",
      profileId: "profile-b",
    });
    expect(
      emitted.map(({ model: slug, profileId }) => [slug, profileId]),
    ).toEqual([["gpt-5", "profile-b"]]);
  });
});
