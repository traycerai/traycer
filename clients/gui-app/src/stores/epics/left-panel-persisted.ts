import { isRecord } from "@/lib/editor/prosemirror-json";
import { type PersistMigration } from "@/lib/persist/migrate-on-read";

// ─── Sidebar panel filters (chats / artifacts) ────────────────────────────
// Persisted per epic because filters describe content, not a single tab's view
// chrome. Only active filters are written back; an inactive ("all"/empty)
// filter restores as the frozen EMPTY_* constant so a reload shows everything
// by default.
export const CHAT_ORIGIN = {
  All: "all",
  Gui: "gui",
  Tui: "tui",
} as const;

export type ChatOriginFilter = (typeof CHAT_ORIGIN)[keyof typeof CHAT_ORIGIN];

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
  readonly origin: ChatOriginFilter;
  readonly ownership: ChatOwnershipFilter;
}

export const EMPTY_CHAT_FILTER: ChatFilter = Object.freeze({
  origin: CHAT_ORIGIN.All,
  ownership: CHAT_OWNERSHIP.All,
});

export function isChatFilterActive(filter: ChatFilter): boolean {
  return (
    filter.origin !== CHAT_ORIGIN.All || filter.ownership !== CHAT_OWNERSHIP.All
  );
}

function isChatOriginFilter(value: unknown): value is ChatOriginFilter {
  return Object.values(CHAT_ORIGIN).some((origin) => origin === value);
}

function isChatOwnershipFilter(value: unknown): value is ChatOwnershipFilter {
  return Object.values(CHAT_OWNERSHIP).some((ownership) => ownership === value);
}

export function normalizeChatFilter(value: unknown): ChatFilter {
  if (!isRecord(value)) return EMPTY_CHAT_FILTER;
  return {
    origin: isChatOriginFilter(value.origin) ? value.origin : CHAT_ORIGIN.All,
    ownership: isChatOwnershipFilter(value.ownership)
      ? value.ownership
      : CHAT_OWNERSHIP.All,
  };
}

/**
 * v2 replaces the binary `chatShowArchivedByEpicId` preference with the full
 * three-state archive visibility model. A legacy `true` meant exactly what
 * `All` means now; absent/false remains the default unarchived-only view.
 *
 * v3 adds ownership to each chat filter. Older origin-only filters retain
 * their origin and default ownership to All.
 */
export function migrateLeftPanelPersistedState(persisted: unknown): unknown {
  if (!isRecord(persisted)) return persisted;
  const chatFilterByEpicId: Record<string, ChatFilter> = {};
  if (isRecord(persisted.chatFilterByEpicId)) {
    for (const [epicId, value] of Object.entries(
      persisted.chatFilterByEpicId,
    )) {
      const filter = normalizeChatFilter(value);
      if (isChatFilterActive(filter)) chatFilterByEpicId[epicId] = filter;
    }
  }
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
  migrated.chatFilterByEpicId = chatFilterByEpicId;
  migrated.chatArchiveVisibilityByEpicId = archiveVisibilityByEpicId;
  return migrated;
}

export const LEFT_PANEL_MIGRATION = {
  version: 3,
  migrate: (persisted: unknown) => migrateLeftPanelPersistedState(persisted),
} satisfies PersistMigration;
