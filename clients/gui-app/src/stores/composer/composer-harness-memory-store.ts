import { create } from "zustand";
import {
  type EffortTier,
  type ComposerHarnessMemoryHostBucket,
  harnessModelKey,
  ownRecordValue,
  readProfileMemory,
  HARNESS_MEMORY_MIGRATION,
  COMPOSER_HARNESS_MEMORY_CAP,
} from "./composer-harness-memory-persisted";
export {
  COMPOSER_HARNESS_MEMORY_CAP,
  type EffortTier,
  type HarnessModelEffortRecord,
  type ComposerHarnessMemoryHostBucket,
  migrateComposerHarnessMemoryPersistedState,
  migrateComposerHarnessMemoryPersistedStateV3,
} from "./composer-harness-memory-persisted";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  accountPreferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";
import type { GuiHarnessId } from "@traycer/protocol/host";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { cappedByUpdatedAt } from "@/lib/bounded-record";
import { basePersistOptions, composerHarnessMemoryKey } from "@/lib/persist";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";

export interface ResolvedHarnessSwitch extends EffortTier {
  readonly modelSlug: string;
}

export type ResolvedModelSelection = EffortTier;

const EMPTY_HOST_BUCKET: ComposerHarnessMemoryHostBucket = {
  lastProfileByHarness: {},
  lastModelByHarness: {},
  effortByHarnessModel: {},
};

interface ComposerHarnessMemoryStore {
  // hostId -> that host's memory. Writes ALWAYS land here (never in
  // `legacy`), keyed by the composer's target host.
  byHost: Record<string, ComposerHarnessMemoryHostBucket>;
  // Only explicit picks advance this cross-host default. Per-host settings
  // records alone do not say when, or whether, someone picked their account.
  lastExplicitProfileByHarness: Partial<Record<GuiHarnessId, string | null>>;
  // Frozen pre-host-scoping data (v2 and earlier), kept as a read-only
  // per-key fallback so the common single-host install keeps its remembered
  // selections across the migration. A migration cannot know which host the
  // flat data belonged to; catalog-availability rerouting in the toolbar
  // store remains the safety net when the fallback names a harness/model the
  // reading host does not serve.
  legacy: ComposerHarnessMemoryHostBucket;

  // WRITE — settings.model is always resolved (onSettingsChange guarantees
  // it). `hostId === null` (no resolved target host) drops the write.
  record: (hostId: string | null, settings: ChatRunSettings) => void;
  recordModelSelection: (
    hostId: string | null,
    settings: ChatRunSettings,
  ) => void;
  // WRITE — selection commits call this immediately, before model resolution.
  recordProfileSelection: (
    hostId: string | null,
    harnessId: GuiHarnessId,
    profileId: string | null,
  ) => void;
  recordExplicitProfilePick: (
    harnessId: GuiHarnessId,
    profileId: string | null,
  ) => void;
  // READ — missing memory falls back to the ambient Terminal profile.
  resolveLastProfile: (
    hostId: string | null,
    harnessId: GuiHarnessId,
  ) => string | null;
  // READ — harness switch: last model + its record (or "" / null defaults).
  resolveHarnessSwitch: (
    hostId: string | null,
    harnessId: string,
  ) => ResolvedHarnessSwitch;
  // READ — explicit model pick: that pair's record (or null defaults).
  resolveModelSelection: (
    hostId: string | null,
    harnessId: string,
    modelSlug: string,
  ) => ResolvedModelSelection;
  resetForTests: () => void;
}

function hostBucket(
  state: Pick<ComposerHarnessMemoryStore, "byHost">,
  hostId: string | null,
): ComposerHarnessMemoryHostBucket {
  if (hostId === null || !Object.hasOwn(state.byHost, hostId)) {
    return EMPTY_HOST_BUCKET;
  }
  return state.byHost[hostId];
}

/**
 * The per-host `lastProfileByHarness` view the header rate-limit surfaces
 * read: the host bucket overlaid on the legacy fallback, so a harness the
 * host has no record for yet still resolves its pre-migration profile.
 * Returns a fresh object - subscribe through `useShallow`.
 */
export function selectLastProfileByHarness(
  state: Pick<ComposerHarnessMemoryStore, "byHost" | "legacy">,
  hostId: string | null,
): Partial<Record<GuiHarnessId, string | null>> {
  return {
    ...state.legacy.lastProfileByHarness,
    ...hostBucket(state, hostId).lastProfileByHarness,
  };
}

export const useComposerHarnessMemoryStore =
  create<ComposerHarnessMemoryStore>()(
    persistRouted(
      (set, get) => ({
        byHost: {},
        lastExplicitProfileByHarness: {},
        legacy: EMPTY_HOST_BUCKET,
        record: (hostId, settings) => {
          if (hostId === null) return;
          // The settings callback is also a valid profile-selection signal
          // (permission/reasoning edits can be the first committed edit on a
          // seeded composer), so keep profile memory in the same funnel as the
          // model/effort memory. `commitSelection` records earlier as well so a
          // profile switch is remembered even while its model catalog loads.
          const profileId = settings.profileId ?? null;
          get().recordProfileSelection(hostId, settings.harnessId, profileId);
          get().recordModelSelection(hostId, settings);
        },
        recordModelSelection: (hostId, settings) => {
          if (hostId === null) return;
          // Mirror the sibling run-settings store: an unresolved model is not a
          // real selection. Writing an empty model would make
          // `resolveHarnessSwitch` treat it as a record and suppress the lazy
          // `globalLastRunSettings` fallback.
          if (settings.model.length === 0) return;
          const modelKey = harnessModelKey(settings.harnessId, settings.model);
          const updatedAt = Date.now();
          withPreferenceOperation(
            { kind: "harness-model", hostId, settings, updatedAt },
            () =>
              set((state) => {
                const bucket = hostBucket(state, hostId);
                return {
                  byHost: {
                    ...state.byHost,
                    [hostId]: {
                      ...bucket,
                      lastModelByHarness: {
                        ...bucket.lastModelByHarness,
                        [settings.harnessId]: settings.model,
                      },
                      // Always write - no value dedup. `updatedAt` is the recency
                      // key the cap sorts on, so even re-selecting the same pair
                      // must refresh it; a just-touched record must not be evicted
                      // as "least recently used".
                      effortByHarnessModel: cappedByUpdatedAt(
                        {
                          ...bucket.effortByHarnessModel,
                          [modelKey]: {
                            reasoningEffort: settings.reasoningEffort,
                            serviceTier: settings.serviceTier,
                            updatedAt,
                          },
                        },
                        COMPOSER_HARNESS_MEMORY_CAP,
                      ),
                    },
                  },
                };
              }),
          );
        },
        recordProfileSelection: (hostId, harnessId, profileId) => {
          // A Traycer account is the person's on every computer. Its picks are
          // remembered by `recordExplicitProfilePick` alone.
          if (hostId === null || harnessId === "traycer") return;
          const state = get();
          const bucket = hostBucket(state, hostId);
          // Return before `set`, not from inside its updater: the persist
          // middleware serializes after every `set` call even when Zustand
          // preserves state identity, so this guard also avoids a redundant
          // localStorage write on the settings emit that follows a commit.
          if (
            Object.hasOwn(bucket.lastProfileByHarness, harnessId) &&
            bucket.lastProfileByHarness[harnessId] === profileId
          ) {
            return;
          }
          withPreferenceOperation(
            { kind: "harness-profile", hostId, harnessId, profileId },
            () =>
              set({
                byHost: {
                  ...state.byHost,
                  [hostId]: {
                    ...bucket,
                    lastProfileByHarness: {
                      ...bucket.lastProfileByHarness,
                      [harnessId]: profileId,
                    },
                  },
                },
              }),
          );
        },
        recordExplicitProfilePick: (harnessId, profileId) => {
          const remembered = get().lastExplicitProfileByHarness;
          if (remembered[harnessId] === profileId) return;
          withPreferenceOperation(
            { kind: "harness-explicit-profile", harnessId, profileId },
            () =>
              set({
                lastExplicitProfileByHarness: {
                  ...remembered,
                  [harnessId]: profileId,
                },
              }),
          );
        },
        resolveLastProfile: (hostId, harnessId) => {
          const state = get();
          const bucket = hostBucket(state, hostId);
          // `hasOwn`, not `??` on the value: a stored `null` IS the remembered
          // ambient choice and must not fall through to the legacy fallback.
          if (Object.hasOwn(bucket.lastProfileByHarness, harnessId)) {
            return bucket.lastProfileByHarness[harnessId] ?? null;
          }
          return state.legacy.lastProfileByHarness[harnessId] ?? null;
        },
        resolveHarnessSwitch: (hostId, harnessId) => {
          const state = get();
          // Per-host memory first at BOTH tiers (a record on this host is
          // always fresher than the frozen legacy fallback), then the same
          // two tiers of the pre-host-scoping legacy data. Within each tier
          // the stored per-harness model wins over the lazy last-run backfill
          // (read-time `getState()` only, no eager hydration-time write),
          // which applies iff the last-run tuple belongs to the same harness.
          const hostModel = ownRecordValue(
            hostBucket(state, hostId).lastModelByHarness,
            harnessId,
          );
          if (hostModel !== undefined) {
            // Reuse the model-pick resolver for the exact same (harness,
            // model) record lookup - `{ null, null }` when absent.
            return {
              modelSlug: hostModel,
              ...state.resolveModelSelection(hostId, harnessId, hostModel),
            };
          }
          const runSettings = useComposerRunSettingsStore.getState();
          const hostGlobal =
            hostId !== null &&
            Object.hasOwn(runSettings.globalLastRunSettingsByHostId, hostId)
              ? runSettings.globalLastRunSettingsByHostId[hostId]
              : null;
          if (hostGlobal !== null && hostGlobal.harnessId === harnessId) {
            return {
              modelSlug: hostGlobal.model,
              reasoningEffort: hostGlobal.reasoningEffort,
              serviceTier: hostGlobal.serviceTier,
            };
          }
          const legacyModel = ownRecordValue(
            state.legacy.lastModelByHarness,
            harnessId,
          );
          if (legacyModel !== undefined) {
            return {
              modelSlug: legacyModel,
              ...state.resolveModelSelection(hostId, harnessId, legacyModel),
            };
          }
          const legacyGlobal = runSettings.legacyGlobalLastRunSettings;
          if (legacyGlobal !== null && legacyGlobal.harnessId === harnessId) {
            return {
              modelSlug: legacyGlobal.model,
              reasoningEffort: legacyGlobal.reasoningEffort,
              serviceTier: legacyGlobal.serviceTier,
            };
          }
          return { modelSlug: "", reasoningEffort: null, serviceTier: null };
        },
        resolveModelSelection: (hostId, harnessId, modelSlug) => {
          const state = get();
          const key = harnessModelKey(harnessId, modelSlug);
          const record =
            ownRecordValue(
              hostBucket(state, hostId).effortByHarnessModel,
              key,
            ) ?? ownRecordValue(state.legacy.effortByHarnessModel, key);
          if (record === undefined) {
            return { reasoningEffort: null, serviceTier: null };
          }
          return {
            reasoningEffort: record.reasoningEffort,
            serviceTier: record.serviceTier,
          };
        },
        resetForTests: () => {
          set({
            byHost: {},
            lastExplicitProfileByHarness: {},
            legacy: EMPTY_HOST_BUCKET,
          });
        },
      }),
      {
        ...basePersistOptions(composerHarnessMemoryKey(null)),
        ...HARNESS_MEMORY_MIGRATION,
        storage: createJSONStorage(() =>
          migrateOnRead(accountPreferenceStorage, HARNESS_MEMORY_MIGRATION),
        ),
        partialize: (state) => ({
          byHost: state.byHost,
          legacy: state.legacy,
          lastExplicitProfileByHarness: state.lastExplicitProfileByHarness,
        }),
        // An older user bucket lacks the new field. Rehydrating it must
        // clear a previous signed-in user's explicit picks.
        merge: (persisted, current) => {
          const stored = isRecord(persisted) ? persisted : {};
          return {
            ...current,
            ...stored,
            lastExplicitProfileByHarness: readProfileMemory(
              stored.lastExplicitProfileByHarness,
            ),
          };
        },
      },
    ),
  );

/**
 * The account last used for `harnessId` on `hostId` itself, never the
 * pre-host-scoping legacy memory, which cannot say which computer it
 * described. `null` when that host remembers none; `{ profileId: null }` is
 * its Terminal sign-in.
 */
export function readHostOwnLastProfile(
  hostId: string,
  harnessId: GuiHarnessId,
): { readonly profileId: string | null } | null {
  const remembered = hostBucket(
    useComposerHarnessMemoryStore.getState(),
    hostId,
  ).lastProfileByHarness;
  return Object.hasOwn(remembered, harnessId)
    ? { profileId: remembered[harnessId] ?? null }
    : null;
}

/** The model last used for this harness on this computer. */
export function readHostOwnLastModel(
  hostId: string,
  harnessId: GuiHarnessId,
): string | null {
  const remembered = hostBucket(
    useComposerHarnessMemoryStore.getState(),
    hostId,
  ).lastModelByHarness;
  const model = ownRecordValue(remembered, harnessId);
  if (model !== undefined) return model;
  const lastRun = ownRecordValue(
    useComposerRunSettingsStore.getState().globalLastRunSettingsByHostId,
    hostId,
  );
  return lastRun?.harnessId === harnessId ? lastRun.model : null;
}
