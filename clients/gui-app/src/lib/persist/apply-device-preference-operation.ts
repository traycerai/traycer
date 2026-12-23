import {
  applyDraftEntryOperation,
  recordOwnerlessClaim,
  type DraftEntryOperation,
} from "@traycer-clients/shared/draft-entry-operations";
import type {
  DevicePreferenceListItem,
  DevicePreferenceOperation,
} from "@traycer-clients/shared/device-preference-operations";
import {
  isFieldRecord,
  type PreferenceFieldRecord,
  type PreferenceFieldValue,
  type PreferenceOperationOutcome,
} from "@traycer-clients/shared/preference-field-edits";
import {
  addToDeviceList,
  DEVICE_PREFERENCE_LISTS,
  removeFromDeviceList,
} from "./device-preference-lists";
import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { applyThemeLibraryOperation } from "@/lib/themes/theme-library-operations";
import {
  addWorkspaceFolders,
  parsePersistedByHost,
  removeWorkspaceFolder,
  setPrimaryWorkspaceFolder,
  type WorkspaceFoldersByHost,
} from "@/stores/workspace/workspace-folders-operations";
import {
  changeExpansion,
  parseExpandedPathsByScope,
  pruneExpansion,
} from "@/stores/file-tree/file-tree-expansion";
import {
  claimShareNudgeShowing,
  noteShareNudgeSeen,
  persistedShareOnXNudgeRecord,
  recordShareNudgeCooldown,
  type ShareOnXNudgeRecord,
} from "@/stores/settings/share-on-x-nudge-record";
import {
  claimAnnouncement,
  consumeAnnouncement,
  isFeatureAnnouncementId,
  persistedFeatureAnnouncements,
  type FeatureAnnouncementsRecord,
} from "@/stores/settings/feature-announcements-record";

/** A claim another window holds. */
export const CLAIM_TAKEN = "claim-taken";

type StateResult =
  | { readonly kind: "state"; readonly state: PreferenceFieldRecord }
  | { readonly kind: "refused"; readonly reason: string };

/** A typed value as the record's JSON: `undefined` fields are dropped. */
function toFieldValue(value: unknown): PreferenceFieldValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toFieldValue);
  if (typeof value === "object") {
    const record: Record<string, PreferenceFieldValue> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) record[key] = toFieldValue(entry);
    }
    return record;
  }
  return null;
}

function withFields(
  state: PreferenceFieldRecord,
  fields: Readonly<Record<string, unknown>>,
): StateResult {
  const next: Record<string, PreferenceFieldValue> = { ...state };
  for (const [field, value] of Object.entries(fields)) {
    next[field] = toFieldValue(value);
  }
  return { kind: "state", state: next };
}

function listOf(
  value: PreferenceFieldValue | undefined,
): DevicePreferenceListItem[] {
  if (!Array.isArray(value)) return [];
  const items: DevicePreferenceListItem[] = [];
  for (const entry of value) {
    if (typeof entry === "string") items.push(entry);
    else if (isFieldRecord(entry) && typeof entry.query === "string") {
      const scope = entry.scope;
      const scopeTitle =
        typeof entry.scopeTitle === "string" ? entry.scopeTitle : null;
      if (isFieldRecord(scope) && scope.kind === "all") {
        items.push({ query: entry.query, scope: { kind: "all" }, scopeTitle });
      } else if (
        isFieldRecord(scope) &&
        scope.kind === "bot" &&
        typeof scope.botId === "string"
      ) {
        items.push({
          query: entry.query,
          scope: { kind: "bot", botId: scope.botId },
          scopeTitle,
        });
      }
    }
  }
  return items;
}

function nudgeRecord(state: PreferenceFieldRecord): ShareOnXNudgeRecord {
  return persistedShareOnXNudgeRecord(state);
}

function announcements(
  state: PreferenceFieldRecord,
): FeatureAnnouncementsRecord {
  return persistedFeatureAnnouncements(state);
}

function foldersOf(state: PreferenceFieldRecord): WorkspaceFoldersByHost {
  return parsePersistedByHost(state.byHost);
}

type StateOperation = Exclude<
  DevicePreferenceOperation,
  { kind: `theme-${string}` } | DraftEntryOperation
>;
type ListOperation = Extract<StateOperation, { kind: `list-${string}` }>;
type ThemeOperation = Extract<
  DevicePreferenceOperation,
  { kind: `theme-${string}` }
>;

function isThemeOperation(
  operation: DevicePreferenceOperation,
): operation is ThemeOperation {
  return operation.kind.startsWith("theme-");
}

function currentDeviceList(
  state: PreferenceFieldRecord,
  listName: ListOperation["list"],
  field: string,
): readonly DevicePreferenceListItem[] {
  if (!Array.isArray(state[field])) {
    if (listName === "notification-categories") {
      return [...ALL_NOTIFICATION_CATEGORIES];
    }
    if (listName === "notification-severities") {
      return [...ALL_NOTIFICATION_SEVERITIES];
    }
  }
  return listOf(state[field]);
}

function applyListOperation(
  state: PreferenceFieldRecord,
  operation: ListOperation,
): StateResult {
  const { field } = DEVICE_PREFERENCE_LISTS[operation.list];
  const list = currentDeviceList(state, operation.list, field);
  switch (operation.kind) {
    case "list-add": {
      const added = addToDeviceList(list, operation.item, operation.list);
      if (added.kind === "refused") return added;
      return added.kind === "unchanged"
        ? { kind: "state", state }
        : withFields(state, { [field]: added.list });
    }
    case "list-remove": {
      const next = removeFromDeviceList(list, operation.item);
      return next === list
        ? { kind: "state", state }
        : withFields(state, { [field]: next });
    }
    case "list-clear":
      return list.length === 0
        ? { kind: "state", state }
        : withFields(state, { [field]: [] });
  }
}

function claimed(
  claim:
    | { readonly won: true; readonly record: object }
    | { readonly won: false },
  state: PreferenceFieldRecord,
): StateResult {
  return claim.won
    ? withFields(state, { ...claim.record })
    : { kind: "refused", reason: CLAIM_TAKEN };
}

function recordOrEmpty(
  value: PreferenceFieldValue | undefined,
): PreferenceFieldRecord {
  return isFieldRecord(value) ? value : {};
}

function applyArtifactRead(
  state: PreferenceFieldRecord,
  {
    epicId,
    seedAt,
    artifacts,
  }: Extract<StateOperation, { kind: "artifact-read" }>,
): StateResult {
  const seeds = recordOrEmpty(state.seedAtByEpic);
  // Only the first window opening this task establishes its baseline.
  if (seedAt !== null && Object.hasOwn(seeds, epicId))
    return { kind: "state", state };
  const seen = recordOrEmpty(state.lastSeenByArtifact);
  const entries = { ...recordOrEmpty(seen[epicId]) };
  for (const { id, updatedAt } of artifacts) {
    const previous = entries[id];
    if (typeof previous !== "number" || previous < updatedAt)
      entries[id] = updatedAt;
  }
  return {
    kind: "state",
    state: {
      ...state,
      ...(seedAt !== null && { seedAtByEpic: { ...seeds, [epicId]: seedAt } }),
      lastSeenByArtifact: { ...seen, [epicId]: entries },
    },
  };
}

function applyArtifactFilter(
  state: PreferenceFieldRecord,
  { epicId, change }: Extract<StateOperation, { kind: "artifact-filter" }>,
): StateResult {
  const filters = { ...recordOrEmpty(state.artifactFilterByEpicId) };
  if (change.field === "clear") {
    delete filters[epicId];
    const sorts = { ...recordOrEmpty(state.artifactSortByEpicId) };
    delete sorts[epicId];
    return {
      kind: "state",
      state: {
        ...state,
        artifactFilterByEpicId: filters,
        ...(change.resetSort && { artifactSortByEpicId: sorts }),
      },
    };
  }
  const current = recordOrEmpty(filters[epicId]);
  const next: {
    statuses: readonly PreferenceFieldValue[];
    kinds: readonly PreferenceFieldValue[];
    read: PreferenceFieldValue;
  } = {
    statuses: Array.isArray(current.statuses) ? current.statuses : [],
    kinds: Array.isArray(current.kinds) ? current.kinds : [],
    read: current.read ?? "all",
  };
  if (change.field === "read") next.read = change.read;
  else {
    const items = next[change.field];
    if (change.included && !items.includes(change.item))
      next[change.field] = [...items, change.item];
    if (!change.included)
      next[change.field] = items.filter(
        (item: PreferenceFieldValue) => item !== change.item,
      );
  }
  if (next.kinds.length || next.statuses.length || next.read !== "all")
    filters[epicId] = next;
  else delete filters[epicId];
  return {
    kind: "state",
    state: { ...state, artifactFilterByEpicId: filters },
  };
}

function applyRecordOperation(
  state: PreferenceFieldRecord,
  operation: Exclude<
    StateOperation,
    ListOperation | { kind: "artifact-read" | "artifact-filter" }
  >,
): StateResult {
  switch (operation.kind) {
    case "notification-filters-reset":
      return withFields(state, {
        unreadOnly: false,
        categories: [...ALL_NOTIFICATION_CATEGORIES],
        severities: [...ALL_NOTIFICATION_SEVERITIES],
      });
    case "workspace-folders-add":
      return withFields(state, {
        byHost: addWorkspaceFolders(
          foldersOf(state),
          operation.hostId,
          operation.folders,
        ),
      });
    case "workspace-folders-remove":
      return withFields(state, {
        byHost: removeWorkspaceFolder(
          foldersOf(state),
          operation.hostId,
          operation.path,
        ),
      });
    case "workspace-folders-primary":
      return withFields(state, {
        byHost: setPrimaryWorkspaceFolder(
          foldersOf(state),
          operation.hostId,
          operation.path,
        ),
      });
    case "file-tree-expansion":
      return withFields(state, {
        expandedPathsByScope: changeExpansion(
          parseExpandedPathsByScope(state.expandedPathsByScope),
          operation.scopeKey,
          operation.expand,
          operation.collapse,
        ),
      });
    case "file-tree-prune":
      return withFields(state, {
        expandedPathsByScope: pruneExpansion(
          parseExpandedPathsByScope(state.expandedPathsByScope),
          operation.scopeKey,
          operation.directories,
        ),
      });
    case "share-nudge-seen":
      return withFields(state, {
        ...noteShareNudgeSeen(nudgeRecord(state), operation.at),
      });
    case "share-nudge-cooldown":
      return withFields(state, {
        ...recordShareNudgeCooldown(
          nudgeRecord(state),
          operation.nextEligibleAt,
          operation.counted,
        ),
      });
    case "share-nudge-claim":
      return claimed(
        claimShareNudgeShowing(
          nudgeRecord(state),
          operation.now,
          operation.nextEligibleAt,
          operation.claimant,
        ),
        state,
      );
    case "announcement-consume":
      return isFeatureAnnouncementId(operation.id)
        ? withFields(state, {
            ...consumeAnnouncement(
              announcements(state),
              operation.id,
              operation.at,
            ),
          })
        : { kind: "state", state };
    case "announcement-claim":
      return isFeatureAnnouncementId(operation.id)
        ? claimed(
            claimAnnouncement(
              announcements(state),
              operation.id,
              operation.at,
              operation.claimant,
            ),
            state,
          )
        : { kind: "refused", reason: CLAIM_TAKEN };
  }
}

function isDraftOperation(
  operation: DevicePreferenceOperation,
): operation is DraftEntryOperation {
  return (
    operation.kind === "draft-fences-move" ||
    operation.kind === "drafts-claim-ownerless"
  );
}

function isListOperation(
  operation: StateOperation,
): operation is ListOperation {
  return operation.kind.startsWith("list-");
}

function applyToState(
  state: PreferenceFieldRecord,
  operation: StateOperation,
): StateResult {
  if (operation.kind === "artifact-read")
    return applyArtifactRead(state, operation);
  if (operation.kind === "artifact-filter")
    return applyArtifactFilter(state, operation);
  return isListOperation(operation)
    ? applyListOperation(state, operation)
    : applyRecordOperation(state, operation);
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function applyDraftDeviceOperation(
  record: PreferenceFieldRecord | null,
  version: number,
  operation: Extract<
    DevicePreferenceOperation,
    {
      readonly kind:
        | "draft-entry-if-missing"
        | "draft-fences-move"
        | "drafts-claim-ownerless";
    }
  >,
): PreferenceOperationOutcome {
  if (operation.kind === "drafts-claim-ownerless") {
    const existing = recordOwnerlessClaim(record);
    if (existing !== null && existing !== operation.owner) {
      return { kind: "refused", reason: CLAIM_TAKEN };
    }
  }
  const next = applyDraftEntryOperation(record, operation);
  return next === null
    ? { kind: "unchanged" }
    : { kind: "applied", record: { ...next, version } };
}

/**
 * Apply a device operation to a record, as the main process does to the
 * live one and a window does to its copy. A persist route's record is
 * `{ state, version }`; the theme library's record is the library itself.
 * A record of a newer version than the operation's is left alone.
 */
export function applyDevicePreferenceOperation(
  record: PreferenceFieldRecord | null,
  version: number,
  operation: DevicePreferenceOperation,
): PreferenceOperationOutcome {
  if (isThemeOperation(operation)) {
    const result = applyThemeLibraryOperation(record, operation);
    if (result.kind === "refused") return result;
    const next = toFieldValue(result.library);
    if (!isFieldRecord(next) || sameJson(next, record))
      return { kind: "unchanged" };
    return { kind: "applied", record: next };
  }
  const current =
    typeof record?.version === "number" ? record.version : version;
  if (current > version) return { kind: "refused", reason: "newer-record" };
  if (isDraftOperation(operation)) {
    return applyDraftDeviceOperation(record, version, operation);
  }
  const state = isFieldRecord(record?.state) ? record.state : {};
  const result = applyToState(state, operation);
  if (result.kind === "refused") return result;
  if (record !== null && current === version && sameJson(result.state, state))
    return { kind: "unchanged" };
  return {
    kind: "applied",
    record: { ...record, version, state: result.state },
  };
}
