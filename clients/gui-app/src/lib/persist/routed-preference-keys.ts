// A leaf: it imports nothing, so the desktop entry can read it before any
// store module loads. Every key is spelled out exactly as its store persists
// it, and the routing test checks each against its store.

/**
 * The member operation a routed store writes by, or `null` for whole
 * records. `seen` adds one mark to `state.seen`; `local-snapshot-clears`
 * sets one time in `state.clearedAtByScope`; `surface-host-selection` sets
 * or deletes pins in `state.selections`.
 */
export type RoutedPreferenceMembers =
  | "seen"
  | "local-snapshot-clears"
  | "surface-host-selection"
  | null;

export interface RoutedPreferenceKey {
  readonly key: string;
  /**
   * `account` keys are bucketed per account: the key here is the prefix of
   * the store's per-account name (`<key>:<account>`), and each account's
   * records load only once the window is admitted for that account.
   */
  readonly scope: "device" | "account";
  readonly members: RoutedPreferenceMembers;
}

export const ROUTED_PREFERENCE_KEYS: readonly RoutedPreferenceKey[] = [
  // Preferences
  { key: "traycer-gui-app:layout", scope: "device", members: null },
  { key: "traycer-gui-app:settings", scope: "device", members: null },
  { key: "traycer-gui-app:theme-library", scope: "device", members: null },
  { key: "traycer-gui-app:keybindings", scope: "device", members: null },
  { key: "traycer-gui-app:side-tab-strip", scope: "device", members: null },
  {
    key: "traycer-gui-app:layout-editor-dock",
    scope: "device",
    members: null,
  },
  { key: "traycer-gui-app:watch-host", scope: "device", members: null },
  { key: "traycer-gui-app:resource-monitor", scope: "device", members: null },
  { key: "traycer-gui-app:left-panel", scope: "device", members: null },
  { key: "traycer-gui-app:git-panel", scope: "device", members: null },
  { key: "traycer-gui-app:pr-panel", scope: "device", members: null },
  { key: "traycer-gui-app:file-tree", scope: "device", members: null },
  { key: "traycer-gui-app:browser-panel", scope: "device", members: null },
  { key: "traycer-gui-app:comm-graph-panel", scope: "device", members: null },
  {
    key: "traycer-gui-app:artifact-version-history-panel",
    scope: "device",
    members: null,
  },
  { key: "traycer-gui-app:bot-pane-widths", scope: "device", members: null },
  { key: "traycer-gui-app:bot-column-layout", scope: "device", members: null },
  {
    key: "traycer-gui-app:bot-search-recents",
    scope: "device",
    members: null,
  },
  { key: "traycer-gui-app:command-palette", scope: "device", members: null },
  { key: "traycer-gui-app:history-search", scope: "device", members: null },
  {
    key: "traycer-gui-app:rate-limit-popover",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:notifications-filter",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:worktrees-settings-view",
    scope: "device",
    members: null,
  },
  { key: "traycer-gui-app:settings-section", scope: "device", members: null },
  {
    key: "traycer-gui-app:folder-picker-preferences",
    scope: "device",
    members: null,
  },

  // Device memory
  { key: "traycer-gui-app:workspace-folders", scope: "device", members: null },
  {
    key: "traycer-gui-app:providers-workspace-selection",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:sandbox-shape-memory",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:account-context:v1",
    scope: "device",
    members: null,
  },

  // Seen and told
  { key: "traycer-gui-app:onboarding", scope: "device", members: null },
  {
    key: "traycer-gui-app:feature-announcements",
    scope: "device",
    members: null,
  },
  { key: "traycer-gui-app:share-on-x-nudge", scope: "device", members: null },
  {
    key: "traycer-gui-app:artifact-read-state",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:team-host-disclosure-seen",
    scope: "device",
    members: "seen",
  },
  {
    key: "traycer-gui-app:team-continue-caution-seen",
    scope: "device",
    members: "seen",
  },
  {
    key: "traycer-gui-app:claim-notices-told",
    scope: "device",
    members: "seen",
  },
  {
    key: "traycer-gui-app:composer-mirror-line-seen",
    scope: "device",
    members: "seen",
  },
  {
    key: "traycer-gui-app:session-import-unseen",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:host-access-prompts",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:host-update-banner",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:terminal-account-mention",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:local-snapshot-clears",
    scope: "device",
    members: "local-snapshot-clears",
  },

  // Unsent drafts
  {
    key: "traycer-gui-app:composer-drafts-by-task",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:bot-box-drafts-by-account",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:new-conversation-drafts",
    scope: "device",
    members: null,
  },
  {
    key: "traycer-gui-app:interview-drafts-by-task",
    scope: "device",
    members: null,
  },

  // Per-account memory
  {
    key: "traycer-gui-app:composer-run-settings",
    scope: "account",
    members: null,
  },
  {
    key: "traycer-gui-app:composer-harness-memory",
    scope: "account",
    members: null,
  },
  {
    key: "traycer-gui-app:worktree-intent-memory",
    scope: "account",
    members: null,
  },
  {
    key: "traycer-gui-app:surface-host-selection",
    scope: "account",
    members: "surface-host-selection",
  },
  {
    key: "traycer-gui-app:github-mention-filters",
    scope: "account",
    members: null,
  },
  {
    key: "traycer-gui-app:worktree-intent-staging",
    scope: "account",
    members: null,
  },
];

/** The device-wide routed keys: the ones a window's snapshot holds. */
export const DEVICE_PREFERENCE_KEYS: readonly string[] =
  ROUTED_PREFERENCE_KEYS.filter((entry) => entry.scope === "device").map(
    (entry) => entry.key,
  );

/** The account-scoped routed keys, each a per-account name's prefix. */
export const ACCOUNT_PREFERENCE_KEYS: readonly string[] =
  ROUTED_PREFERENCE_KEYS.filter((entry) => entry.scope === "account").map(
    (entry) => entry.key,
  );

/**
 * The account-scoped keys whose bucket was named by the account's email
 * before it was named by the account id. The main process adopts that bucket
 * once, for the first account with the email to load its records.
 */
export const EMAIL_BUCKETED_ACCOUNT_KEYS: readonly string[] = [
  "traycer-gui-app:composer-run-settings",
  "traycer-gui-app:composer-harness-memory",
  "traycer-gui-app:worktree-intent-memory",
  "traycer-gui-app:github-mention-filters",
];
