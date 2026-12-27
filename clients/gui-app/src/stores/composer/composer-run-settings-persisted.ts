import { isRecord } from "@/lib/editor/prosemirror-json";
import type { PersistMigration } from "@/lib/persist/migrate-on-read";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { chatRunSettingsSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import { cappedByUpdatedAt } from "@/lib/bounded-record";

export const COMPOSER_RUN_SETTINGS_EPIC_CAP = 200;

export interface ComposerRunSettingsEntry {
  readonly settings: ChatRunSettings;
  readonly updatedAt: number;
}

// One flat record over every (epic, host) pair, space-separated like the
// sibling harness-memory store's `harnessModelKey`. An epic id is a UUID and
// never contains a space, so splitting at the FIRST space always recovers
// the epic id - `clearEpicRunSettings` matches an epic across all hosts - and
// everything after it is the host id (see `cappedForHost`, which LRUs each
// host's slice separately).
export function epicHostKey(epicId: string, hostId: string): string {
  return `${epicId} ${hostId}`;
}

export function hostIdOfKey(key: string): string | null {
  const separatorIndex = key.indexOf(" ");
  return separatorIndex === -1 ? null : key.slice(separatorIndex + 1);
}

/**
 * Apply the epic cap WITHIN one host's entries. The record is flat, but the
 * cap has always meant "how many epics one host remembers": capping the flat
 * (epic, host) map instead would divide each host's memory by the number of
 * hosts, so merely enrolling a second host would start evicting the first
 * host's epics. Only the written host's slice is trimmed, so the total is
 * bounded by cap x hosts - hosts are enrolled machines, a handful at most.
 */
export function cappedForHost(
  entries: Record<string, ComposerRunSettingsEntry>,
  hostId: string,
): Record<string, ComposerRunSettingsEntry> {
  const hostEntries = Object.fromEntries(
    Object.entries(entries).filter(([key]) => hostIdOfKey(key) === hostId),
  );
  if (Object.keys(hostEntries).length <= COMPOSER_RUN_SETTINGS_EPIC_CAP) {
    return entries;
  }
  const kept = cappedByUpdatedAt(hostEntries, COMPOSER_RUN_SETTINGS_EPIC_CAP);
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([key]) => hostIdOfKey(key) !== hostId || Object.hasOwn(kept, key),
    ),
  );
}

export interface LandingDraftRunSelection {
  readonly settings: ChatRunSettings;
  readonly followsDefault: boolean;
}

export interface ComposerRunSettingsStore {
  // hostId -> the last settings any composer ran with ON THAT HOST. Hosts have
  // different harness/model/profile catalogs, so a cross-host read would seed
  // state the target host may not even be able to serve.
  globalLastRunSettingsByHostId: Record<string, ChatRunSettings>;
  // `${epicId} ${hostId}` -> that pair's last-run entry, LRU-capped per host.
  epicRunSettingsByEpicHost: Record<string, ComposerRunSettingsEntry>;
  // Frozen pre-host-scoping (v1) data, kept as a read-only fallback so the
  // common single-host install keeps its remembered settings across the
  // migration. Never written after migration; per-key reads prefer the host
  // bucket and fall back here only when it has no entry.
  legacyGlobalLastRunSettings: ChatRunSettings | null;
  legacyEpicRunSettingsByEpicId: Record<string, ComposerRunSettingsEntry>;
  landingRunSettingsByDraftId: Readonly<
    Record<string, LandingDraftRunSelection>
  >;
  releaseLandingDraftProfile: (draftKey: string) => void;
  setLandingDraftRunSelection: (
    draftId: string,
    selection: LandingDraftRunSelection & { readonly onlyIfMissing?: true },
  ) => void;
  // WRITE - `hostId === null` (no resolved target host) drops the write:
  // settings that cannot be attributed to a host must not leak across hosts.
  setGlobalRunSettings: (
    hostId: string | null,
    settings: ChatRunSettings,
    updatedAt: number,
  ) => void;
  setEpicRunSettings: (
    epicId: string,
    hostId: string | null,
    settings: ChatRunSettings,
    updatedAt: number,
  ) => void;
  getGlobalRunSettings: (hostId: string | null) => ChatRunSettings | null;
  getEpicRunSettings: (
    epicId: string,
    hostId: string | null,
  ) => ChatRunSettings | null;
  clearEpicRunSettings: (epicIds: ReadonlyArray<string>) => void;
  /**
   * Clear these epics' settings on one host only: for a Task deleted on that
   * host alone (a local-homed Task), whose id another host may still serve.
   * The host acting adopts the transitional legacy tier into its own bucket
   * and retires it first, so the cleared entry cannot fall back to it.
   */
  clearEpicRunSettingsForHost: (
    epicIds: ReadonlyArray<string>,
    hostId: string,
  ) => void;
  resetForTests: () => void;
}

interface ComposerRunSettingsPersistedState {
  readonly globalLastRunSettingsByHostId: Record<string, ChatRunSettings>;
  readonly epicRunSettingsByEpicHost: Record<string, ComposerRunSettingsEntry>;
  readonly legacyGlobalLastRunSettings: ChatRunSettings | null;
  readonly legacyEpicRunSettingsByEpicId: Record<
    string,
    ComposerRunSettingsEntry
  >;
}

function parsePersistedChatRunSettings(value: unknown): ChatRunSettings | null {
  const parsed = chatRunSettingsSchema.safeParse(value);
  return parsed.success ? { ...parsed.data, ultracode: false } : null;
}

function parsePersistedEntry(value: unknown): ComposerRunSettingsEntry | null {
  if (!isRecord(value)) return null;
  const settings = parsePersistedChatRunSettings(value.settings);
  if (settings === null) return null;
  const { updatedAt } = value;
  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return null;
  return { settings, updatedAt };
}

function parsePersistedEntryRecord(
  value: unknown,
): Record<string, ComposerRunSettingsEntry> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      const parsed = parsePersistedEntry(entry);
      return parsed === null ? [] : [[key, parsed]];
    }),
  );
}

export function parseLandingRunSelections(
  value: unknown,
): Readonly<Record<string, LandingDraftRunSelection>> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([draftId, entry]) => {
      if (!isRecord(entry) || typeof entry.followsDefault !== "boolean")
        return [];
      const parsed = chatRunSettingsSchema.safeParse(entry.settings);
      if (!parsed.success) return [];
      return [
        [
          draftId,
          { settings: parsed.data, followsDefault: entry.followsDefault },
        ],
      ];
    }),
  );
}

/**
 * v1 -> v2 migration. v1 stored one flat `globalLastRunSettings` +
 * `epicRunSettingsByEpicId` with no host coordinate, so switching hosts
 * restored another host's provider/model/reasoning. v2 keys both by host and
 * freezes the v1 data as the read-only legacy fallback (a migration cannot
 * know which host the flat data belonged to).
 */
export function migrateComposerRunSettingsPersistedState(
  persisted: unknown,
): ComposerRunSettingsPersistedState {
  if (!isRecord(persisted)) {
    return {
      globalLastRunSettingsByHostId: {},
      epicRunSettingsByEpicHost: {},
      legacyGlobalLastRunSettings: null,
      legacyEpicRunSettingsByEpicId: {},
    };
  }
  return {
    globalLastRunSettingsByHostId: {},
    epicRunSettingsByEpicHost: {},
    legacyGlobalLastRunSettings: parsePersistedChatRunSettings(
      persisted.globalLastRunSettings,
    ),
    legacyEpicRunSettingsByEpicId: parsePersistedEntryRecord(
      persisted.epicRunSettingsByEpicId,
    ),
  };
}

export const RUN_SETTINGS_MIGRATION = {
  version: 2,
  migrate: (persisted: unknown) =>
    migrateComposerRunSettingsPersistedState(persisted),
} satisfies PersistMigration;

interface AdoptedLegacy {
  readonly globalLastRunSettingsByHostId: Record<string, ChatRunSettings>;
  readonly epicRunSettingsByEpicHost: Record<string, ComposerRunSettingsEntry>;
  /** False when there was no legacy tier to adopt. */
  readonly changed: boolean;
}

/**
 * Adopt the whole legacy tier into `hostId`'s bucket, the host's own entries
 * winning, for a caller that then retires it. Once retired no host falls back
 * to it, so a choice this host superseded cannot resurface after its own
 * entry is cleared. Uncapped: the caller caps the host's slice once its own
 * changes are applied, so the cap sees the final set.
 */
export function adoptLegacyInto(
  state: Pick<
    ComposerRunSettingsStore,
    | "globalLastRunSettingsByHostId"
    | "epicRunSettingsByEpicHost"
    | "legacyGlobalLastRunSettings"
    | "legacyEpicRunSettingsByEpicId"
  >,
  hostId: string,
): AdoptedLegacy {
  const legacyGlobal = state.legacyGlobalLastRunSettings;
  const legacyEpics = Object.entries(state.legacyEpicRunSettingsByEpicId);
  if (legacyGlobal === null && legacyEpics.length === 0) {
    return {
      globalLastRunSettingsByHostId: state.globalLastRunSettingsByHostId,
      epicRunSettingsByEpicHost: state.epicRunSettingsByEpicHost,
      changed: false,
    };
  }
  const adoptedGlobal =
    legacyGlobal !== null &&
    !Object.hasOwn(state.globalLastRunSettingsByHostId, hostId)
      ? { ...state.globalLastRunSettingsByHostId, [hostId]: legacyGlobal }
      : state.globalLastRunSettingsByHostId;
  const adoptedEpics = Object.fromEntries(
    legacyEpics.map(([epicId, entry]) => [epicHostKey(epicId, hostId), entry]),
  );
  return {
    globalLastRunSettingsByHostId: adoptedGlobal,
    epicRunSettingsByEpicHost: {
      ...adoptedEpics,
      ...state.epicRunSettingsByEpicHost,
    },
    changed: true,
  };
}
