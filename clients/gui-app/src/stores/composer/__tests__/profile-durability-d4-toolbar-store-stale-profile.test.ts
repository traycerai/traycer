import { describe, expect, it } from "vitest";
import type { HarnessOption } from "@/components/home/data/landing-options";
import {
  createComposerToolbarStore,
  type ComposerToolbarCatalog,
} from "@/stores/composer/composer-toolbar-store";

/**
 * The shared toolbar catalog lacks a live profile list, so it can confirm
 * a stale seed. Fork dialogs validate seeds with resolveSeededProfileId
 * (see profile-durability-d4-chat-fork-tombstoned.test.tsx). The main
 * composer gates sends separately with useProviderReauthGate.
 */

const AVAILABLE_CLAUDE: HarnessOption = {
  id: "claude",
  label: "Claude Code",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui", "tui"],
  requiresApiKey: false,
  supportedPermissionModes: ["supervised", "full_access"],
  nativeAutoJudge: false,
  availabilityPending: false,
};

// This file is only exercising the toolbar store's stale-profile durability,
// not host-scoped memory, so a hostless catalog keeps the fixtures focused.
const HOST_ID = null;

function catalogWithLoadedModels(): ComposerToolbarCatalog {
  return {
    hostId: HOST_ID,
    harnesses: [AVAILABLE_CLAUDE],
    modelsHarnessId: "claude",
    modelsProfileId: "tombstoned-uuid",
    models: [
      {
        harnessId: "claude",
        slug: "sonnet-4.5",
        label: "Sonnet",
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: null,
        supportedReasoningEfforts: [],
        defaultServiceTier: null,
        supportedServiceTiers: [],
        metadata: {},
      },
    ],
    modelsLoaded: true,
    modelsFailed: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    keepsUnavailablePick: false,
  };
}

describe("D4: composer-toolbar-store trusts its seeded profileId (validation is the caller's job)", () => {
  it("a seed with a profileId that no longer exists anywhere else still survives untouched, with no crash - by design, the store has no profiles[] channel to judge it against", () => {
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-tombstoned",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-4.5",
          profileId: "tombstoned-uuid",
        },
        reasoning: "",
        serviceTier: "",
      },
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_ID,
    });
    store.getState().setCatalog(catalogWithLoadedModels());

    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "sonnet-4.5",
      profileId: "tombstoned-uuid",
    });
    expect(store.getState().selectionCatalogConfirmed).toBe(true);
  });

  it("an UNKNOWN harness for the tombstoned profile still survives cleanly (availability reroute only touches harnessId, never profileId)", () => {
    const store = createComposerToolbarStore({
      purpose: "run",
      reasoningFallback: "model-default",
      seedKey: "seed-unavailable-harness",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "sonnet-4.5",
          profileId: "tombstoned-uuid",
        },
        reasoning: "",
        serviceTier: "",
      },
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: HOST_ID,
    });
    store.getState().setCatalog({
      hostId: HOST_ID,
      harnesses: [{ ...AVAILABLE_CLAUDE, available: false }],
      modelsHarnessId: "claude",
      modelsProfileId: "tombstoned-uuid",
      models: [],
      modelsLoaded: true,
      modelsFailed: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      keepsUnavailablePick: false,
    });

    // No eligible harness at all: `effectiveSelectionFromHarnesses` returns
    // the selection UNCHANGED (not rerouted) - so the dead profileId still
    // rides along. No crash either way.
    expect(store.getState().selection.profileId).toBe("tombstoned-uuid");
  });
});
