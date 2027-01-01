import { isRecord } from "@/lib/editor/prosemirror-json";
import { profileBindingsEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import {
  type ComposerRunSettingsEntry,
  epicHostKey,
  hostIdOfKey,
  cappedForHost,
  type ComposerRunSettingsStore,
  RUN_SETTINGS_MIGRATION,
  adoptLegacyInto,
  parseLandingRunSelections,
  type LandingDraftRunSelection,
} from "./composer-run-settings-persisted";
export {
  COMPOSER_RUN_SETTINGS_EPIC_CAP,
  type ComposerRunSettingsEntry,
  migrateComposerRunSettingsPersistedState,
} from "./composer-run-settings-persisted";
import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  accountPreferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import { migrateOnRead } from "@/lib/persist/migrate-on-read";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

import { basePersistOptions, composerRunSettingsKey } from "@/lib/persist";
import type { RunPick } from "@/stores/composer/account-last-pick-store";

function epicIdOfKey(key: string): string {
  const separatorIndex = key.indexOf(" ");
  return separatorIndex === -1 ? key : key.slice(0, separatorIndex);
}

/**
 * Reactive selector for a host's last-run settings (see
 * `getGlobalRunSettings` for the imperative twin). `hostId === null` - no
 * host resolved yet - reads only the legacy fallback.
 */
export function selectGlobalLastRunSettings(
  state: Pick<
    ComposerRunSettingsStore,
    "globalLastRunSettingsByHostId" | "legacyGlobalLastRunSettings"
  >,
  hostId: string | null,
): ChatRunSettings | null {
  if (
    hostId !== null &&
    Object.hasOwn(state.globalLastRunSettingsByHostId, hostId)
  ) {
    return state.globalLastRunSettingsByHostId[hostId];
  }
  return state.legacyGlobalLastRunSettings;
}

/**
 * Whether the tuple `selectGlobalLastRunSettings` hands back for `hostId` is
 * that host's OWN record, or the unattributed legacy tier it falls back to.
 *
 * Seeding a composer does not need this - a remembered default is precisely
 * what the legacy tier is for, and it is why a single-host install keeps its
 * memory across the bucketing migration. A caller that resolves the tuple
 * against something HOST-SCOPED does: the legacy record carries no host, so a
 * model slug in it may name a different model on the host now being asked, and
 * the answer comes back wrong rather than absent.
 */
export function globalLastRunSettingsAreHostOwned(
  state: Pick<ComposerRunSettingsStore, "globalLastRunSettingsByHostId">,
  hostId: string | null,
): boolean {
  return (
    hostId !== null &&
    Object.hasOwn(state.globalLastRunSettingsByHostId, hostId)
  );
}

/**
 * What a new message box on `hostId` starts from before the account's own last
 * pick: the host's record, and the unattributed legacy tier only while the
 * account has no pick.
 */
export function selectLastRunSettingsBeforeAccountPick(
  state: Pick<
    ComposerRunSettingsStore,
    "globalLastRunSettingsByHostId" | "legacyGlobalLastRunSettings"
  >,
  hostId: string | null,
  accountPick: RunPick | null,
): ChatRunSettings | null {
  return accountPick !== null &&
    !globalLastRunSettingsAreHostOwned(state, hostId)
    ? null
    : selectGlobalLastRunSettings(state, hostId);
}

/** Reactive selector for one (epic, host) last-run entry, with the same
 *  per-key legacy fallback as `selectGlobalLastRunSettings`. */
export function selectEpicRunSettingsEntry(
  state: Pick<
    ComposerRunSettingsStore,
    "epicRunSettingsByEpicHost" | "legacyEpicRunSettingsByEpicId"
  >,
  epicId: string,
  hostId: string | null,
): ComposerRunSettingsEntry | null {
  if (hostId !== null) {
    const key = epicHostKey(epicId, hostId);
    if (Object.hasOwn(state.epicRunSettingsByEpicHost, key)) {
      return state.epicRunSettingsByEpicHost[key];
    }
  }
  return Object.hasOwn(state.legacyEpicRunSettingsByEpicId, epicId)
    ? state.legacyEpicRunSettingsByEpicId[epicId]
    : null;
}

/** The settings last used on `hostId` itself, in the task first. Never the
 *  legacy fallback. */
export function selectHostRunSettings(
  state: Pick<
    ComposerRunSettingsStore,
    "epicRunSettingsByEpicHost" | "globalLastRunSettingsByHostId"
  >,
  epicId: string | null,
  hostId: string | null,
): ChatRunSettings | null {
  if (hostId === null) return null;
  const key = epicId === null ? null : epicHostKey(epicId, hostId);
  if (key !== null && Object.hasOwn(state.epicRunSettingsByEpicHost, key))
    return state.epicRunSettingsByEpicHost[key].settings;
  return globalLastRunSettingsAreHostOwned(state, hostId)
    ? state.globalLastRunSettingsByHostId[hostId]
    : null;
}

export function selectLandingDraftRunSelection(
  state: Pick<ComposerRunSettingsStore, "landingRunSettingsByDraftId">,
  draftId: string | null,
): LandingDraftRunSelection | null {
  return draftId !== null &&
    Object.hasOwn(state.landingRunSettingsByDraftId, draftId)
    ? state.landingRunSettingsByDraftId[draftId]
    : null;
}

export const useComposerRunSettingsStore = create<ComposerRunSettingsStore>()(
  persistRouted(
    (set, get) => ({
      globalLastRunSettingsByHostId: {},
      epicRunSettingsByEpicHost: {},
      legacyGlobalLastRunSettings: null,
      legacyEpicRunSettingsByEpicId: {},
      landingRunSettingsByDraftId: {},
      releaseLandingDraftProfile: (draftKey) => {
        // Even an unchanged projection must send the key: main may still be
        // reading a named profile that this window hasn't seen.
        withPreferenceOperation(
          { kind: "run-release-draft-profile", draftKey },
          () =>
            set((state) => {
              const pick = selectLandingDraftRunSelection(state, draftKey);
              if (!pick?.followsDefault || pick.settings.profileId === null)
                return state;
              return {
                landingRunSettingsByDraftId: {
                  ...state.landingRunSettingsByDraftId,
                  [draftKey]: {
                    ...pick,
                    settings: { ...pick.settings, profileId: null },
                  },
                },
              };
            }),
        );
      },
      setLandingDraftRunSelection: (
        draftId,
        { onlyIfMissing, ...selection },
      ) => {
        if (
          onlyIfMissing &&
          selectLandingDraftRunSelection(get(), draftId) !== null
        )
          return;
        withPreferenceOperation(
          {
            kind: "run-draft",
            draftKey: draftId,
            settings: selection.settings,
            followsDefault: selection.followsDefault,
            ...(onlyIfMissing ? { onlyIfMissing } : {}),
          },
          () =>
            set((state) => {
              const current = selectLandingDraftRunSelection(state, draftId);
              if (
                current !== null &&
                current.followsDefault === selection.followsDefault &&
                sameChatRunSettings(current.settings, selection.settings)
              )
                return state;
              return {
                landingRunSettingsByDraftId: {
                  ...state.landingRunSettingsByDraftId,
                  [draftId]: {
                    ...selection,
                    settings: { ...selection.settings },
                  },
                },
              };
            }),
        );
      },
      setGlobalRunSettings: (hostId, used, _updatedAt) => {
        if (hostId === null) return;
        if (!chatRunSettingsModelResolved(used)) return;
        const settings = withoutTraycerAccount(used);
        const remembered = { ...settings, ultracode: false };
        withPreferenceOperation({ kind: "run-global", hostId, settings }, () =>
          set((state) => {
            const existing = Object.hasOwn(
              state.globalLastRunSettingsByHostId,
              hostId,
            )
              ? state.globalLastRunSettingsByHostId[hostId]
              : null;
            if (
              existing !== null &&
              sameChatRunSettings(existing, remembered)
            ) {
              return state;
            }
            return {
              globalLastRunSettingsByHostId: {
                ...state.globalLastRunSettingsByHostId,
                [hostId]: remembered,
              },
            };
          }),
        );
      },
      setEpicRunSettings: (epicId, hostId, used, updatedAt) => {
        if (hostId === null) return;
        if (!chatRunSettingsModelResolved(used)) return;
        const settings = withoutTraycerAccount(used);
        // Always write - no value dedup. `updatedAt` is the recency key the cap
        // sorts on, so even re-selecting the same settings must refresh it; a
        // just-touched epic must not be evicted as "least recently used".
        withPreferenceOperation(
          { kind: "run-epic", hostId, epicId, settings, updatedAt },
          () =>
            set((state) => ({
              epicRunSettingsByEpicHost: cappedForHost(
                {
                  ...state.epicRunSettingsByEpicHost,
                  [epicHostKey(epicId, hostId)]: {
                    settings: { ...settings, ultracode: false },
                    updatedAt,
                  },
                },
                hostId,
              ),
            })),
        );
      },
      getGlobalRunSettings: (hostId) => {
        return selectGlobalLastRunSettings(get(), hostId);
      },
      getEpicRunSettings: (epicId, hostId) => {
        return (
          selectEpicRunSettingsEntry(get(), epicId, hostId)?.settings ?? null
        );
      },
      clearEpicRunSettings: (epicIds) => {
        if (epicIds.length === 0) return;
        const epicIdSet = new Set(epicIds);
        withPreferenceOperation(
          { kind: "run-clear", epicIds, hostId: null },
          () =>
            set((state) => {
              let changed = false;
              const nextByEpicHost = { ...state.epicRunSettingsByEpicHost };
              for (const key of Object.keys(nextByEpicHost)) {
                if (!epicIdSet.has(epicIdOfKey(key))) continue;
                delete nextByEpicHost[key];
                changed = true;
              }
              const nextLegacy = { ...state.legacyEpicRunSettingsByEpicId };
              for (const epicId of epicIds) {
                if (!Object.hasOwn(nextLegacy, epicId)) continue;
                delete nextLegacy[epicId];
                changed = true;
              }
              return changed
                ? {
                    epicRunSettingsByEpicHost: nextByEpicHost,
                    legacyEpicRunSettingsByEpicId: nextLegacy,
                  }
                : state;
            }),
        );
      },
      clearEpicRunSettingsForHost: (epicIds, hostId) => {
        if (epicIds.length === 0) return;
        const epicIdSet = new Set(epicIds);
        withPreferenceOperation({ kind: "run-clear", epicIds, hostId }, () =>
          set((state) => {
            // This sweep is the host acting, so it adopts the transitional
            // legacy tier first (gui-app AGENTS.md): otherwise the cleared
            // bucket falls back to the legacy entry it had superseded.
            const adopted = adoptLegacyInto(state, hostId);
            let changed = adopted.changed;
            const nextByEpicHost = { ...adopted.epicRunSettingsByEpicHost };
            for (const key of Object.keys(nextByEpicHost)) {
              if (!epicIdSet.has(epicIdOfKey(key))) continue;
              if (hostIdOfKey(key) !== hostId) continue;
              delete nextByEpicHost[key];
              changed = true;
            }
            // The cap runs once, on the final set: capping the adopted set
            // before these deletions would evict a survivor for an entry that
            // is about to go anyway.
            return changed
              ? {
                  globalLastRunSettingsByHostId:
                    adopted.globalLastRunSettingsByHostId,
                  epicRunSettingsByEpicHost: cappedForHost(
                    nextByEpicHost,
                    hostId,
                  ),
                  legacyGlobalLastRunSettings: null,
                  legacyEpicRunSettingsByEpicId: {},
                }
              : state;
          }),
        );
      },
      resetForTests: () => {
        set({
          globalLastRunSettingsByHostId: {},
          epicRunSettingsByEpicHost: {},
          legacyGlobalLastRunSettings: null,
          legacyEpicRunSettingsByEpicId: {},
          landingRunSettingsByDraftId: {},
        });
      },
    }),
    {
      ...basePersistOptions(composerRunSettingsKey(null)),
      ...RUN_SETTINGS_MIGRATION,
      storage: createJSONStorage(() =>
        migrateOnRead(accountPreferenceStorage, RUN_SETTINGS_MIGRATION),
      ),
      partialize: (state) => ({
        globalLastRunSettingsByHostId: state.globalLastRunSettingsByHostId,
        epicRunSettingsByEpicHost: state.epicRunSettingsByEpicHost,
        legacyGlobalLastRunSettings: state.legacyGlobalLastRunSettings,
        legacyEpicRunSettingsByEpicId: state.legacyEpicRunSettingsByEpicId,
        landingRunSettingsByDraftId: state.landingRunSettingsByDraftId,
      }),
      merge: (persisted, current) => {
        const record = isRecord(persisted) ? persisted : {};
        return {
          ...current,
          ...record,
          landingRunSettingsByDraftId: parseLandingRunSelections(
            record.landingRunSettingsByDraftId,
          ),
        };
      },
    },
  ),
);

function chatRunSettingsModelResolved(settings: ChatRunSettings): boolean {
  return settings.model.length > 0;
}

/**
 * The next Traycer chat is paid from the last account picked for one
 * (`recordExplicitProfilePick`), never from the one a chat last ran on.
 */
function withoutTraycerAccount(settings: ChatRunSettings): ChatRunSettings {
  return settings.harnessId === "traycer"
    ? { ...settings, profileId: null }
    : settings;
}

function sameChatRunSettings(a: ChatRunSettings, b: ChatRunSettings): boolean {
  // Keyed by every `ChatRunSettings` field via `satisfies`: adding a field to
  // the type forces an entry here (compile error otherwise), so the
  // comparison can't silently ignore a new field.
  const fieldsEqual = {
    harnessId: a.harnessId === b.harnessId,
    model: a.model === b.model,
    permissionMode: a.permissionMode === b.permissionMode,
    reasoningEffort: a.reasoningEffort === b.reasoningEffort,
    serviceTier: a.serviceTier === b.serviceTier,
    agentMode: a.agentMode === b.agentMode,
    // `??` guards a pre-profile persisted blob (the field is missing, not
    // `null`, on an old serialized `ChatRunSettings`).
    profileId: (a.profileId ?? null) === (b.profileId ?? null),
    ultracode: a.ultracode === b.ultracode,
    profileBinding: profileBindingsEqual(a.profileBinding, b.profileBinding),
  } satisfies Record<keyof ChatRunSettings, boolean>;
  return Object.values(fieldsEqual).every((equal) => equal);
}
