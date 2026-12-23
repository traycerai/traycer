import { isRecord } from "@/lib/editor/prosemirror-json";
import type { PersistMigration } from "@/lib/persist/migrate-on-read";

// ─── Sidebar panel filters (chats / artifacts) ────────────────────────────
// Persisted per epic because filters describe content, not a single tab's view
// chrome. Only active filters are written back; an inactive ("all"/empty)
// filter restores as the frozen EMPTY_* constant so a reload shows everything
// by default.
export const CHAT_OWNERSHIP = {
  All: "all",
  Mine: "mine",
  Others: "others",
} as const;

export type ChatOwnershipFilter =
  (typeof CHAT_OWNERSHIP)[keyof typeof CHAT_OWNERSHIP];

export const CHAT_ARCHIVE_VISIBILITY = {
  Unarchived: "unarchived",
  Archived: "archived",
  All: "all",
} as const;

export type ChatArchiveVisibility =
  (typeof CHAT_ARCHIVE_VISIBILITY)[keyof typeof CHAT_ARCHIVE_VISIBILITY];

export const DEFAULT_CHAT_ARCHIVE_VISIBILITY =
  CHAT_ARCHIVE_VISIBILITY.Unarchived;

export function isChatArchiveVisibility(
  value: unknown,
): value is ChatArchiveVisibility {
  return Object.values(CHAT_ARCHIVE_VISIBILITY).some(
    (visibility) => visibility === value,
  );
}

export interface ChatFilter {
  readonly ownership: ChatOwnershipFilter;
}

export const EMPTY_CHAT_FILTER: ChatFilter = Object.freeze({
  ownership: CHAT_OWNERSHIP.All,
});

export function isChatFilterActive(filter: ChatFilter): boolean {
  return filter.ownership !== CHAT_OWNERSHIP.All;
}

function isChatOwnershipFilter(value: unknown): value is ChatOwnershipFilter {
  return Object.values(CHAT_OWNERSHIP).some((ownership) => ownership === value);
}

export function normalizeChatFilter(value: unknown): ChatFilter {
  if (!isRecord(value)) return EMPTY_CHAT_FILTER;
  return {
    ownership: isChatOwnershipFilter(value.ownership)
      ? value.ownership
      : CHAT_OWNERSHIP.All,
  };
}

/** The filters that narrow a list, each in the shape kept today. */
export function activeChatFilters(value: unknown): Record<string, ChatFilter> {
  const active: Record<string, ChatFilter> = {};
  if (!isRecord(value)) return active;
  for (const [epicId, persisted] of Object.entries(value)) {
    const filter = normalizeChatFilter(persisted);
    if (isChatFilterActive(filter)) active[epicId] = filter;
  }
  return active;
}

// ─── Sidebar width (global) ────────────────────────────────────────────────
// The default the store's persisted width starts at; see the store.
export const DEFAULT_SIDEBAR_WIDTH_PX = 280;
/** The default until v4; see `migrateLeftPanelPersistedState`. */
const V3_DEFAULT_SIDEBAR_WIDTH_PX = 320;

/**
 * v2 replaces the binary `chatShowArchivedByEpicId` preference with the full
 * three-state archive visibility model. A legacy `true` meant exactly what
 * `All` means now; absent/false remains the default unarchived-only view.
 *
 * v3 adds ownership to each chat filter. An older filter without it defaults
 * to All.
 *
 * v4 moves the default. Every record carries a width whether or not its
 * owner ever dragged the edge, so a record from before v4 still at the old
 * default never chose it and moves to the current one; any other width is
 * kept. A v4 record's width is always kept, since its default of 400 cannot
 * be told apart from a 400 someone dragged to.
 */
export function migrateLeftPanelPersistedState(
  persisted: unknown,
  version: number,
): unknown {
  if (!isRecord(persisted)) return persisted;
  const archiveVisibilityByEpicId: Record<string, ChatArchiveVisibility> = {};
  if (isRecord(persisted.chatArchiveVisibilityByEpicId)) {
    for (const [epicId, visibility] of Object.entries(
      persisted.chatArchiveVisibilityByEpicId,
    )) {
      if (
        isChatArchiveVisibility(visibility) &&
        visibility !== DEFAULT_CHAT_ARCHIVE_VISIBILITY
      ) {
        archiveVisibilityByEpicId[epicId] = visibility;
      }
    }
  } else if (isRecord(persisted.chatShowArchivedByEpicId)) {
    for (const [epicId, showArchived] of Object.entries(
      persisted.chatShowArchivedByEpicId,
    )) {
      if (showArchived === true) {
        archiveVisibilityByEpicId[epicId] = CHAT_ARCHIVE_VISIBILITY.All;
      }
    }
  }
  const migrated = { ...persisted };
  delete migrated.chatShowArchivedByEpicId;
  migrated.chatFilterByEpicId = activeChatFilters(persisted.chatFilterByEpicId);
  migrated.chatArchiveVisibilityByEpicId = archiveVisibilityByEpicId;
  if (version < 4 && migrated.sidebarWidthPx === V3_DEFAULT_SIDEBAR_WIDTH_PX) {
    migrated.sidebarWidthPx = DEFAULT_SIDEBAR_WIDTH_PX;
  }
  return migrated;
}

export const LEFT_PANEL_MIGRATION = {
  version: 4,
  migrate: (persisted: unknown, version: number) =>
    migrateLeftPanelPersistedState(persisted, version),
} satisfies PersistMigration;
