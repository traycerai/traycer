import type {
  DesktopStateMembers,
  DesktopStateRoute,
} from "../../ipc-contracts/desktop-state-types";

/** The cap every seen store built on `keyed-seen-store.ts` keeps. */
const SEEN_CAP = 500;

/** A zustand persist store's route: its record is `{ state, version }`. */
function device(
  key: string,
  file: string,
  members: DesktopStateMembers | null,
): DesktopStateRoute {
  return { key, file, scope: "device", record: "persist", members };
}

/**
 * A store that writes its own record rather than through zustand's persist:
 * any JSON object, exactly what it keeps in Local Storage today.
 */
function deviceObject(key: string, file: string): DesktopStateRoute {
  return { key, file, scope: "device", record: "object", members: null };
}

/** A per-account zustand persist store's route. */
function account(
  key: string,
  file: string,
  members: DesktopStateMembers | null,
): DesktopStateRoute {
  return { key, file, scope: "account", record: "persist", members };
}

/**
 * Unsent drafts. Device-wide: sign-out keeps them, and Clear removes them.
 * Each names the images it holds by hash, so draft-image collection keeps
 * what they name (`draft-record-image-roots.ts`).
 */
const DRAFT_ROUTES: readonly DesktopStateRoute[] = [
  device(
    "traycer-gui-app:composer-drafts-by-task",
    "composer-drafts-by-task",
    null,
  ),
  // Every account's bot box drafts in one record, each under its account id.
  device(
    "traycer-gui-app:bot-box-drafts-by-account",
    "bot-box-drafts-by-account",
    null,
  ),
  device(
    "traycer-gui-app:new-conversation-drafts",
    "new-conversation-drafts",
    null,
  ),
  device(
    "traycer-gui-app:interview-drafts-by-task",
    "interview-drafts-by-task",
    null,
  ),
];

/** The keys of the unsent-draft records. */
export const DRAFT_ROUTE_KEYS: readonly string[] = DRAFT_ROUTES.map(
  (route) => route.key,
);

/**
 * The stores whose records the main process keeps in files. A store not
 * listed here keeps its Local Storage. The keys are the renderer's routed keys
 * (`gui-app/src/lib/persist/routed-preference-keys.ts`); an account-scoped
 * key is the prefix of its per-account Local Storage bucket.
 */
export const DESKTOP_STATE_ROUTES: readonly DesktopStateRoute[] = [
  device("traycer-gui-app:layout", "layout", null),
  device("traycer-gui-app:settings", "settings", null),
  // The theme library's record is the library itself (`theme-library-store.ts`).
  deviceObject("traycer-gui-app:theme-library", "theme-library"),
  device("traycer-gui-app:keybindings", "keybindings", null),
  device(
    "traycer-gui-app:account-settings-sync",
    "account-settings-sync",
    null,
  ),
  device("traycer-gui-app:side-tab-strip", "side-tab-strip", null),
  device("traycer-gui-app:layout-editor-dock", "layout-editor-dock", null),
  device("traycer-gui-app:watch-host", "watch-host", null),
  device("traycer-gui-app:resource-monitor", "resource-monitor", null),
  device("traycer-gui-app:left-panel", "left-panel", null),
  device("traycer-gui-app:git-panel", "git-panel", null),
  device("traycer-gui-app:pr-panel", "pr-panel", null),
  device("traycer-gui-app:file-tree", "file-tree", null),
  device("traycer-gui-app:browser-panel", "browser-panel", null),
  device("traycer-gui-app:comm-graph-panel", "comm-graph-panel", null),
  device(
    "traycer-gui-app:artifact-version-history-panel",
    "artifact-version-history-panel",
    null,
  ),
  device("traycer-gui-app:command-palette", "command-palette", null),
  device("traycer-gui-app:rate-limit-popover", "rate-limit-popover", null),
  device("traycer-gui-app:notifications-filter", "notifications-filter", null),
  device(
    "traycer-gui-app:worktrees-settings-view",
    "worktrees-settings-view",
    null,
  ),
  device("traycer-gui-app:settings-section", "settings-section", null),
  device(
    "traycer-gui-app:folder-picker-preferences",
    "folder-picker-preferences",
    null,
  ),
  device("traycer-gui-app:workspace-folders", "workspace-folders", null),
  device(
    "traycer-gui-app:providers-workspace-selection",
    "providers-workspace-selection",
    null,
  ),
  device("traycer-gui-app:sandbox-shape-memory", "sandbox-shape-memory", null),
  device("traycer-gui-app:account-context:v1", "account-context-v1", null),
  device("traycer-gui-app:onboarding", "onboarding", null),
  device("traycer-gui-app:one-plan-kept-local", "one-plan-kept-local", null),
  device(
    "traycer-gui-app:feature-announcements",
    "feature-announcements",
    null,
  ),
  device("traycer-gui-app:share-on-x-nudge", "share-on-x-nudge", null),
  device(
    "traycer-gui-app:team-host-disclosure-seen",
    "team-host-disclosure-seen",
    { kind: "seen", cap: SEEN_CAP },
  ),
  device(
    "traycer-gui-app:team-continue-caution-seen",
    "team-continue-caution-seen",
    { kind: "seen", cap: SEEN_CAP },
  ),
  device(
    "traycer-gui-app:bot-rules-list-hidden",
    "bot-rules-list-hidden",
    null,
  ),
  device("traycer-gui-app:claim-notices-told", "claim-notices-told", {
    kind: "seen",
    cap: SEEN_CAP,
  }),
  device("traycer-gui-app:task-moves-told", "task-moves-told", {
    kind: "seen",
    cap: SEEN_CAP,
  }),
  device(
    "traycer-gui-app:composer-mirror-line-seen",
    "composer-mirror-line-seen",
    { kind: "seen", cap: SEEN_CAP },
  ),
  device(
    "traycer-gui-app:session-import-unseen",
    "session-import-unseen",
    null,
  ),
  device("traycer-gui-app:host-update-banner", "host-update-banner", null),
  device(
    "traycer-gui-app:terminal-account-mention",
    "terminal-account-mention",
    null,
  ),
  device("traycer-gui-app:local-snapshot-clears", "local-snapshot-clears", {
    kind: "local-snapshot-clears",
  }),
  ...DRAFT_ROUTES,
  account("traycer-gui-app:history-search", "history-search", null),
  account(
    "traycer-gui-app:composer-run-settings",
    "composer-run-settings",
    null,
  ),
  account(
    "traycer-gui-app:composer-harness-memory",
    "composer-harness-memory",
    null,
  ),
  account(
    "traycer-gui-app:worktree-intent-memory",
    "worktree-intent-memory",
    null,
  ),
  account("traycer-gui-app:surface-host-selection", "surface-host-selection", {
    kind: "surface-host-selection",
  }),
  account(
    "traycer-gui-app:github-mention-filters",
    "github-mention-filters",
    null,
  ),
  // Pending worktree picks. Written only by staging operations.
  account(
    "traycer-gui-app:worktree-intent-staging",
    "worktree-intent-staging",
    null,
  ),
];
