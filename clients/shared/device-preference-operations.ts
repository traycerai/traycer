import { epicArtifactKindSchema } from "@traycer/protocol/common/registry";
import {
  epicIndexActivitySchema,
  epicIndexHistorySchema,
} from "@traycer/protocol/host/epic/index-subscribe";
import { z } from "zod";
import {
  COMPOSER_DRAFTS_KEY,
  draftEntryOperationSchemas,
} from "./draft-entry-operations";

const finite = z.number().finite();

/** A list whose cap, position and identity the applier owns. */
export const devicePreferenceListSchema = z.enum([
  "palette-recents",
  "palette-pins",
  "update-banner-dismissed",
  "browser-dev-origins",
  "worktree-tiers",
  "folded-sections",
  "notification-categories",
]);

export type DevicePreferenceList = z.infer<typeof devicePreferenceListSchema>;

const workspaceFolderSchema = z.strictObject({
  path: z.string(),
  name: z.string(),
  repoIdentifier: z
    .strictObject({ owner: z.string(), repo: z.string() })
    .nullable(),
  hostId: z.string(),
});

const listItemSchema = z.union([
  z.string(),
  z.strictObject({
    query: z.string(),
    scope: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("all") }),
      z.strictObject({ kind: z.literal("bot"), botId: z.string() }),
    ]),
    scopeTitle: z.string().nullable(),
  }),
]);

export type DevicePreferenceListItem = z.infer<typeof listItemSchema>;

/**
 * A device record change named by what it does, applied by main to the live
 * record. The cap, position and identity of every collection, and the
 * eligibility a claim checks, live in the applier; nothing here is a value
 * the renderer computed from its own copy.
 */
export const devicePreferenceOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("list-add"),
    list: devicePreferenceListSchema,
    item: listItemSchema,
  }),
  z.strictObject({
    kind: z.literal("list-remove"),
    list: devicePreferenceListSchema,
    item: listItemSchema,
  }),
  z.strictObject({
    kind: z.literal("list-clear"),
    list: devicePreferenceListSchema,
  }),
  z.strictObject({ kind: z.literal("notification-filters-reset") }),
  z.strictObject({
    kind: z.literal("environment-tick"),
    id: z.string(),
    ticked: z.boolean(),
    visibleIds: z.array(z.string()).readonly(),
  }),
  z.strictObject({
    kind: z.literal("artifact-read"),
    epicId: z.string(),
    seedAt: finite.nullable(),
    artifacts: z
      .array(z.strictObject({ id: z.string(), updatedAt: finite }))
      .readonly(),
  }),
  // The device's read marks for a task read through the index lane: the
  // watermark a serving computer issued, and one artifact read above it.
  z.strictObject({
    kind: z.literal("artifact-read-watermark"),
    epicId: z.string(),
    history: epicIndexHistorySchema,
    watermark: epicIndexActivitySchema,
  }),
  z.strictObject({
    kind: z.literal("artifact-read-mark"),
    epicId: z.string(),
    history: epicIndexHistorySchema,
    artifactId: z.string().min(1),
    activity: epicIndexActivitySchema,
  }),
  z.strictObject({
    kind: z.literal("artifact-filter"),
    epicId: z.string(),
    change: z.discriminatedUnion("field", [
      z.strictObject({
        field: z.literal("statuses"),
        item: z.literal([0, 1, 2]),
        included: z.boolean(),
      }),
      z.strictObject({
        field: z.literal("kinds"),
        item: epicArtifactKindSchema,
        included: z.boolean(),
      }),
      z.strictObject({
        field: z.literal("read"),
        read: z.enum(["all", "read", "unread"]),
      }),
      z.strictObject({ field: z.literal("clear"), resetSort: z.boolean() }),
    ]),
  }),
  z.strictObject({
    kind: z.literal("workspace-folders-add"),
    hostId: z.string(),
    folders: z.array(workspaceFolderSchema).readonly(),
  }),
  z.strictObject({
    kind: z.literal("workspace-folders-remove"),
    hostId: z.string(),
    path: z.string(),
  }),
  z.strictObject({
    kind: z.literal("workspace-folders-primary"),
    hostId: z.string(),
    path: z.string(),
  }),
  z.strictObject({
    kind: z.literal("file-tree-expansion"),
    scopeKey: z.string(),
    expand: z.array(z.string()).readonly(),
    collapse: z.array(z.string()).readonly(),
  }),
  z.strictObject({
    kind: z.literal("file-tree-prune"),
    scopeKey: z.string(),
    directories: z.array(z.string()).readonly(),
  }),
  z.strictObject({ kind: z.literal("share-nudge-seen"), at: finite }),
  z.strictObject({
    kind: z.literal("share-nudge-cooldown"),
    nextEligibleAt: finite,
    counted: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("share-nudge-claim"),
    now: finite,
    nextEligibleAt: finite,
    claimant: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("announcement-consume"),
    id: z.string(),
    at: finite,
  }),
  z.strictObject({
    kind: z.literal("announcement-claim"),
    id: z.string(),
    at: finite,
    claimant: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("theme-save"),
    themes: z.array(z.unknown()).readonly(),
  }),
  z.strictObject({
    kind: z.literal("theme-install"),
    themes: z.array(z.unknown()).readonly(),
    replaceCollectionIds: z.array(z.string()).readonly(),
    expectedBaseline: z.string().nullable(),
  }),
  z.strictObject({ kind: z.literal("theme-delete"), id: z.string() }),
  z.strictObject({
    kind: z.literal("theme-select"),
    appearance: z.enum(["light", "dark"]),
    id: z.string().nullable(),
  }),
  z.strictObject({ kind: z.literal("theme-clear-selection") }),
  z.strictObject({
    kind: z.literal("theme-appearance"),
    preference: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({ kind: z.literal("theme-reset") }),
  ...draftEntryOperationSchemas,
]);

export type DevicePreferenceOperation = z.infer<
  typeof devicePreferenceOperationSchema
>;

const LIST_ROUTES: Readonly<Record<DevicePreferenceList, string>> = {
  "palette-recents": "traycer-gui-app:command-palette",
  "palette-pins": "traycer-gui-app:command-palette",
  "update-banner-dismissed": "traycer-gui-app:host-update-banner",
  "browser-dev-origins": "traycer-gui-app:settings",
  "worktree-tiers": "traycer-gui-app:worktrees-settings-view",
  "folded-sections": "traycer-gui-app:side-tab-strip",
  "notification-categories": "traycer-gui-app:notifications-filter",
};

/** The routed key whose record the operation changes. */
export function devicePreferenceOperationKey(
  operation: DevicePreferenceOperation,
): string {
  switch (operation.kind) {
    case "list-add":
    case "list-remove":
    case "list-clear":
      return LIST_ROUTES[operation.list];
    case "artifact-read":
      return "traycer-gui-app:artifact-read-state";
    case "artifact-read-watermark":
    case "artifact-read-mark":
      return "traycer-gui-app:artifact-read-marks";
    case "artifact-filter":
      return "traycer-gui-app:left-panel";
    case "environment-tick":
      return "traycer-gui-app:side-tab-strip";
    case "notification-filters-reset":
      return "traycer-gui-app:notifications-filter";
    case "workspace-folders-add":
    case "workspace-folders-remove":
    case "workspace-folders-primary":
      return "traycer-gui-app:workspace-folders";
    case "file-tree-expansion":
    case "file-tree-prune":
      return "traycer-gui-app:file-tree";
    case "share-nudge-seen":
    case "share-nudge-cooldown":
    case "share-nudge-claim":
      return "traycer-gui-app:share-on-x-nudge";
    case "announcement-consume":
    case "announcement-claim":
      return "traycer-gui-app:feature-announcements";
    case "theme-save":
    case "theme-install":
    case "theme-delete":
    case "theme-select":
    case "theme-clear-selection":
    case "theme-appearance":
    case "theme-reset":
      return "traycer-gui-app:theme-library";
    case "draft-fences-move":
      return COMPOSER_DRAFTS_KEY;
  }
}

/**
 * How a routed store's field diff treats one state path. `"*"` matches one
 * segment.
 * - `operations`: only named operations write under the path. A field edit
 *   there is a collection computed from one window's copy, which is what the
 *   operations replace, so it is never sent.
 * - `whole`: the diff stops at the path and sends each value whole. With
 *   `named-only` deletes, a delete the diff computed there is dropped; the
 *   removal is sent as a named operation instead.
 */
export type PreferenceFieldPolicy =
  | { readonly path: readonly string[]; readonly kind: "operations" }
  | {
      readonly path: readonly string[];
      readonly kind: "whole";
      readonly deletes: "diff" | "named-only";
    };

function operations(...path: string[]): PreferenceFieldPolicy {
  return { path, kind: "operations" };
}

function whole(
  deletes: "diff" | "named-only",
  ...path: string[]
): PreferenceFieldPolicy {
  return { path, kind: "whole", deletes };
}

export const PREFERENCE_FIELD_POLICIES: Readonly<
  Record<string, readonly PreferenceFieldPolicy[]>
> = {
  "traycer-gui-app:command-palette": [
    operations("recentIds"),
    operations("pinnedIds"),
  ],
  "traycer-gui-app:host-update-banner": [
    operations("landingDismissedAttemptIds"),
  ],
  "traycer-gui-app:settings": [operations("browserDevOrigins")],
  "traycer-gui-app:side-tab-strip": [
    operations("excludedEnvironmentIds"),
    operations("foldedSectionKeys"),
  ],
  "traycer-gui-app:worktrees-settings-view": [operations("tierFilters")],
  "traycer-gui-app:artifact-read-state": [
    operations("seedAtByEpic"),
    operations("lastSeenByArtifact"),
  ],
  "traycer-gui-app:artifact-read-marks": [operations("marksByEpic")],
  "traycer-gui-app:left-panel": [operations("artifactFilterByEpicId")],
  "traycer-gui-app:notifications-filter": [operations("categories")],
  // One pick each, whose fields describe each other: a field-by-field merge of
  // two windows' picks would store a value neither window chose (Personal with
  // a team, a repo path on another host, a memory size from another rung).
  "traycer-gui-app:account-context:v1": [whole("diff", "accountContext")],
  "traycer-gui-app:git-panel": [
    whole("diff", "stateByEpicId", "*", "selectedRepo"),
  ],
  "traycer-gui-app:sandbox-shape-memory": [whole("diff", "byHost", "*", "*")],
  "traycer-gui-app:workspace-folders": [operations("byHost")],
  "traycer-gui-app:composer-run-settings": [
    operations("landingRunSettingsByDraftId"),
  ],
  "traycer-gui-app:file-tree": [operations("expandedPathsByScope")],
  "traycer-gui-app:share-on-x-nudge": [
    operations("firstSeenAt"),
    operations("countedShowings"),
    operations("nextEligibleAt"),
    operations("claimant"),
  ],
  "traycer-gui-app:feature-announcements": [
    operations("consumed"),
    operations("claimants"),
  ],
  // Unsent drafts: each draft is sent whole, and a draft leaves the record
  // only by the named removal of the window that sent or discarded it, so a
  // window that never held a draft never deletes it. A window's own canvas
  // annotations are its to delete.
  "traycer-gui-app:composer-drafts-by-task": [
    whole("named-only", "drafts", "*"),
    whole("named-only", "pendingSubmittedDraftDeletes", "*"),
    whole("diff", "canvasByWindow", "*", "*"),
  ],
  "traycer-gui-app:new-conversation-drafts": [
    whole("named-only", "draftPatchesByEpicId", "*"),
  ],
};

/** The policy of the longest-matching path at or above `path`, if any. */
export function preferenceFieldPolicy(
  key: string,
  path: readonly string[],
): PreferenceFieldPolicy | null {
  const policies = Object.hasOwn(PREFERENCE_FIELD_POLICIES, key)
    ? PREFERENCE_FIELD_POLICIES[key]
    : [];
  let found: PreferenceFieldPolicy | null = null;
  for (const policy of policies) {
    if (policy.path.length > path.length) continue;
    const matches = policy.path.every(
      (segment, index) => segment === "*" || segment === path[index],
    );
    if (matches && (found === null || policy.path.length > found.path.length))
      found = policy;
  }
  return found;
}
