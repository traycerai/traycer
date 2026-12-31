import type { ChatDraftAddress } from "@traycer-clients/shared/chat-draft-address";
import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";

// Centralized localStorage key construction for the gui-app persisted stores.
// Mirrors the `src/lib/query-keys/` convention: durable builders live here and
// are re-exported through the `index.ts` barrel, so no store rebuilds a key
// shape ad hoc.
//
// OUTPUT-PRESERVING: every builder emits each store's CURRENT localStorage key
// byte-for-byte. A mismatch changes a store's key and wipes that store. The
// guarantee is the hand-transcribed non-circular test in
// `__tests__/keys.test.ts`.

export const PERSIST_PREFIX = "traycer-gui-app";

// Account-scoped stores bucket their key by the signed-in identity; an absent/empty
// identity collapses to the shared anonymous bucket. Preserved verbatim from
// the per-store `ANONYMOUS_USER_KEY = "anon"` + `value.length > 0` logic.
export const scopeBucket = (value: string | null): string =>
  value !== null && value.length > 0 ? value : "anon";

export const persistKey = (name: string): string => `${PERSIST_PREFIX}:${name}`;

export const recordMapStoragePrefix = (name: string): string =>
  `${name}:records:`;
export const recordMapStorageKey = (name: string, id: string): string =>
  `${recordMapStoragePrefix(name)}${encodeURIComponent(id)}`;

export const scopedPersistKey = (name: string, ...segments: string[]): string =>
  [persistKey(name), ...segments].join(":");

// A window's canvas annotations, keyed inside by task and chat. The record
// before that, keyed by chat id alone, is the retired prefix below: the move
// of the retired chat drafts carries every window's entries it can read off
// it, and removes it.
export const composerCanvasAnnotationsKeyPrefix = (): string =>
  `${persistKey("composer-canvas-annotations-by-task")}:`;

export const composerCanvasAnnotationsKey = (windowId: string): string =>
  `${composerCanvasAnnotationsKeyPrefix()}${encodeURIComponent(windowId)}`;

export const retiredComposerCanvasAnnotationsKeyPrefix = (): string =>
  `${persistKey("composer-canvas-annotations")}:`;

export const retiredComposerCanvasAnnotationsKey = (windowId: string): string =>
  `${retiredComposerCanvasAnnotationsKeyPrefix()}${encodeURIComponent(windowId)}`;

// Clear local app state also erases keys written outside the app prefix by
// older mobile builds. Host selection never reads or writes these keys.
export const retiredMobilePreferredHostKeyPrefix = (): string =>
  "traycer.mobile.preferred-host.";

// ── Scoped builders (reproduce today's exact strings) ──────────────────────
// Each scoped store namespaces its key by the signed-in identity; the bridges
// pass the CANONICAL `profile.userId` (or `null` → the shared `anon` bucket).
// An email is passed to a builder only ONCE per sign-in, as a bridge's
// `legacyName` argument to `retargetPersistedStore` — a one-shot migration
// name for adopting a pre-userId-scoping bucket, never an ongoing identity.
// The registry never changes WHICH value a store passes, so keys stay
// byte-identical; only construction is centralized.
//
// Shared shape: every builder below takes `identity: string | null` — the
// canonical user id, or `null` for the anonymous bucket. A caller may also
// pass an email string here, but ONLY as the one-shot `legacyName` described
// above; it is not a second kind of identity the builder understands.

export const composerRunSettingsKey = (identity: string | null): string =>
  scopedPersistKey("composer-run-settings", scopeBucket(identity));

export const composerHarnessMemoryKey = (identity: string | null): string =>
  scopedPersistKey("composer-harness-memory", scopeBucket(identity));

export const worktreeIntentMemoryKey = (identity: string | null): string =>
  scopedPersistKey("worktree-intent-memory", scopeBucket(identity));

export const worktreeIntentStagingKey = (identity: string | null): string =>
  scopedPersistKey("worktree-intent-staging", scopeBucket(identity));

export const historySearchKey = (identity: string | null): string =>
  scopedPersistKey(STORE_KEYS.historySearch, scopeBucket(identity));

export const landingDraftKey = (identity: string | null): string =>
  scopedPersistKey(
    STORE_KEYS.landingDraft,
    "account",
    encodeURIComponent(scopeBucket(identity)),
  );

export const epicCanvasKey = (identity: string | null): string =>
  scopedPersistKey("epic-canvas", scopeBucket(identity));

// The rows of ONE browser tab of the website. `epicCanvasKey` and
// `persistKey("tabs")` are the places of every shell with a single window's
// worth of storage. An empty `windowId` is the prefix of all the account's
// windows.
export const epicCanvasWindowKey = (userId: string, windowId: string): string =>
  scopedPersistKey(
    STORE_KEYS.epicCanvas,
    encodeURIComponent(userId),
    encodeURIComponent(windowId),
  );

export const tabsWindowKey = (userId: string, windowId: string): string =>
  scopedPersistKey(
    STORE_KEYS.tabs,
    encodeURIComponent(userId),
    encodeURIComponent(windowId),
  );

// Which start-page drafts that browser tab has open. The drafts themselves
// are the account's (`landingDraftRowKey`).
export const draftViewWindowKey = (userId: string, windowId: string): string =>
  scopedPersistKey(
    STORE_KEYS.landingDraft,
    "view",
    encodeURIComponent(userId),
    encodeURIComponent(windowId),
  );

export const landingTerminalsKey = (identity: string | null): string =>
  scopedPersistKey("landing-terminals", scopeBucket(identity));

// Per-surface host pins (git-diff / file-tree / new-terminal / composer).
// Identity-scoped like composer run settings (G1): a pin names an account's
// host id, so another account must never inherit it across a user switch.
export const surfaceHostSelectionKey = (identity: string | null): string =>
  scopedPersistKey("surface-host-selection", scopeBucket(identity));

// Arg order is `(identity, epicId)` but the emitted string keeps today's
// `…:open-epic:{identityBucket}:{epicId}` order (the current store's local
// `persistKey(epicId, userId)` emitted exactly this).
export const openEpicKey = (identity: string | null, epicId: string): string =>
  scopedPersistKey("open-epic", scopeBucket(identity), epicId);

// The composer's PR/Issue mention filters, sticky per (task, section).
// Identity-scoped like the run settings above, NOT like the host picker: a
// stored repository selection names a GitHub host, owner and repo - private
// coordinates for a private repository - so an identity-free bucket would
// leave them readable after sign-out and hand them to the next account on
// this profile. The account preference edge retargets on sign-in and wipes
// the bucket on sign-out, same as composer run settings.
export const githubMentionFiltersKey = (identity: string | null): string =>
  scopedPersistKey(STORE_KEYS.githubMentionFilters, scopeBucket(identity));

// The configuration Settings ▸ Environment shows in one window, for one
// account: a pick names that account's computers and teams. Wiped on sign-out.
export const settingsEnvironmentPickKey = (
  identity: string | null,
  windowId: string,
): string =>
  scopedPersistKey(
    STORE_KEYS.settingsEnvironmentPick,
    scopeBucket(identity),
    encodeURIComponent(windowId),
  );

// Whether this device last saved one account's drafts for one computer to the
// cloud. Read while the computer's owner is not known.
export const draftPlaceKey = (
  identity: string | null,
  hostId: string,
): string =>
  scopedPersistKey(
    "draft-place",
    scopeBucket(identity),
    encodeURIComponent(hostId),
  );

// The hostId this machine's OWN local host last published. Unscoped and
// identity-free like the picker memory: it is a fact about this machine, not
// about who is signed in. The directory uses it to keep the machine's own
// host out of the remote arm while the local host is booting - the boot
// window is exactly when no live local snapshot exists to tell it apart.
export const lastLocalHostIdKey = (): string =>
  persistKey("last-local-host-id");

// The account's computers as last listed, for a shell with no local host
// (remembered-hosts.ts). Scoped: the rows are one account's.
export const rememberedHostsKey = (identity: string): string =>
  scopedPersistKey("remembered-hosts", scopeBucket(identity));

// The installed mobile app's window identity (browser-tab-identity.ts).
// Identity-free like the key above: it names the device, not who is signed in,
// the way a desktop window's bridge id does.
export const mobileWindowIdKey = (): string => persistKey("mobile-window");

export const appLocalNotificationsKey = (userId: string | null): string =>
  scopedPersistKey("app-local-notifications", scopeBucket(userId));

export const appLocalNotificationDisplayReceiptPrefix = (
  userId: string,
): string =>
  scopedPersistKey(
    "app-local-notification-display-receipt",
    encodeURIComponent(userId),
  );

export const appLocalNotificationDisplayReceiptNotificationPrefix = (input: {
  readonly userId: string;
  readonly notificationId: string;
}): string =>
  scopedPersistKey(
    "app-local-notification-display-receipt",
    encodeURIComponent(input.userId),
    encodeURIComponent(input.notificationId),
  );

export const appLocalNotificationDisplayReceiptKey = (input: {
  readonly userId: string;
  readonly notificationId: string;
  readonly updatedAt: number;
}): string =>
  `${appLocalNotificationDisplayReceiptNotificationPrefix(input)}:${String(input.updatedAt)}`;

export const appLocalNotificationCompletionReceiptPrefix = (
  userId: string,
): string =>
  scopedPersistKey(
    "app-local-notification-completion-receipt",
    encodeURIComponent(userId),
  );

export const appLocalNotificationCompletionReceiptHostPrefix = (input: {
  readonly userId: string;
  readonly originHostId: string;
}): string =>
  scopedPersistKey(
    "app-local-notification-completion-receipt",
    encodeURIComponent(input.userId),
    encodeURIComponent(input.originHostId),
  );

export const appLocalNotificationCompletionReceiptKey = (input: {
  readonly userId: string;
  readonly originHostId: string;
  readonly occurrenceKey: string;
}): string =>
  scopedPersistKey(
    "app-local-notification-completion-receipt",
    encodeURIComponent(input.userId),
    encodeURIComponent(input.originHostId),
    encodeURIComponent(input.occurrenceKey),
  );

// Interview answer drafts persist ONE localStorage key per (task, chat, block)
// instead of a single full-snapshot Zustand blob. Separate keys prevent a
// full-map write from one window (or a stale store context) from erasing an
// unrelated chat's draft persisted by another window — the same isolation the
// app-local display receipts above rely on. Every segment is percent-encoded so
// a `:` inside an id can never split the key. The task is a segment because
// hosts mint chat ids and two tasks can each hold a chat with the same one.
export const interviewDraftKeyPrefix = (): string =>
  `${persistKey("interview-drafts-by-task")}:`;

export const interviewDraftKey = (
  epicId: string,
  chatId: string,
  blockId: string,
): string =>
  scopedPersistKey(
    "interview-drafts-by-task",
    encodeURIComponent(epicId),
    encodeURIComponent(chatId),
    encodeURIComponent(blockId),
  );

// The retired per-(chat, block) keys. The interview store moves each one onto
// its task's key once, or deletes it when its row names no task.
export const retiredInterviewDraftKeyPrefix = (): string =>
  `${persistKey("interview-drafts")}:`;

// Only the composer owner on the original host can owe this acknowledgement.
// An old task/chat-only key cannot prove whose draft received the prompt.
export const deliveryRestoreAckKey = (scope: ChatDraftSendScope): string =>
  scopedPersistKey(
    "delivery-restore-ack-by-task",
    encodeURIComponent(scope.accountId),
    encodeURIComponent(scope.hostId),
    encodeURIComponent(scope.epicId),
    encodeURIComponent(scope.chatId),
  );

// The retired per-chat records. They name no task, so none can be placed: the
// acknowledgement store deletes every one once.
export const retiredDeliveryRestoreAckKeyPrefix = (): string =>
  `${persistKey("delivery-restore-ack")}:`;

// What is written in a chat's box before its computer lets the person open the
// chat: one key per window, which appends its own segment, so windows never
// write over each other's text.
export const heldComposerDraftKeyPrefix = (
  accountId: string,
  address: ChatDraftAddress,
): string =>
  `${scopedPersistKey(
    "held-composer-drafts",
    encodeURIComponent(accountId),
    encodeURIComponent(address.epicId),
    encodeURIComponent(address.chatId),
  )}:`;

export const readingPositionKeyPrefix = (accountId: string): string =>
  `${scopedPersistKey(
    "reading-position",
    encodeURIComponent(scopeBucket(accountId)),
  )}:`;

export const computerModelLookKey = (
  viewer: string,
  computer: string,
  catalog: string,
): string =>
  scopedPersistKey(
    "computer-model-look",
    ...[viewer, computer, catalog].map(encodeURIComponent),
  );

// Host-scoped (not identity-scoped): the worktrees panel's warm-open snapshot
// of per-path activity entries (worktrees-enrichment-persistence.ts). A host
// id is always non-empty, so no `scopeBucket` collapse applies.
export const worktreeActivityCacheKey = (hostId: string): string =>
  scopedPersistKey("worktree-activity-cache", hostId);

// Host-scoped sibling of `worktreeActivityCacheKey`: the base listing rows
// (worktrees-listing-query.ts), so the panel paints its row list instantly on
// launch while the live listing refetches behind it.
export const worktreeListingCacheKey = (hostId: string): string =>
  scopedPersistKey("worktree-listing-cache", hostId);
// ── Catalog ────────────────────────────────────────────────────────────────
// `kind` tells enumeration the shape of each persisted surface:
//   - "static"  : plain `traycer-gui-app:<leaf>` localStorage key.
//   - "scoped"  : `traycer-gui-app:<leaf>:<bucket>[…]` localStorage key.
//   - "session" : sessionStorage key (not localStorage).
//   - "channel" : a BroadcastChannel NAME, not a storage key.
//
// The `leaf` is the DIVERGENCE-CORRECT key leaf, not the store/file name (six
// stores diverge — see the literals below). Non-zustand `traycer-gui-app:` keys
// are cataloged here too; builders may stay local to their owner unless a
// centralized builder is useful. Auth (`traycer.*`) keys are intentionally
// excluded.
export type PersistStoreKind = "static" | "scoped" | "session" | "channel";

export interface PersistStoreEntry {
  readonly camelName: string;
  readonly leaf: string;
  readonly kind: PersistStoreKind;
}

export const PERSIST_STORES = [
  {
    camelName: "sandboxFailedRowRetry",
    leaf: "sandbox-failed-row-retry",
    kind: "scoped",
  },
  // ── Scoped zustand stores ───────────────────────────────────────────
  {
    camelName: "composerRunSettings",
    leaf: "composer-run-settings",
    kind: "scoped",
  },
  {
    camelName: "composerHarnessMemory",
    leaf: "composer-harness-memory",
    kind: "scoped",
  },
  {
    camelName: "worktreeIntentMemory",
    leaf: "worktree-intent-memory",
    kind: "scoped",
  },
  {
    camelName: "worktreeIntentStaging",
    leaf: "worktree-intent-staging",
    kind: "scoped",
  },
  { camelName: "historySearch", leaf: "history-search", kind: "scoped" },
  { camelName: "landingDraft", leaf: "draft", kind: "scoped" },
  { camelName: "epicCanvas", leaf: "epic-canvas", kind: "scoped" },
  {
    camelName: "landingTerminals",
    leaf: "landing-terminals",
    kind: "scoped",
  },
  { camelName: "openEpic", leaf: "open-epic", kind: "scoped" },
  {
    camelName: "surfaceHostSelection",
    leaf: "surface-host-selection",
    kind: "scoped",
  },
  {
    camelName: "appLocalNotifications",
    leaf: "app-local-notifications",
    kind: "scoped",
  },
  { camelName: "readingPosition", leaf: "reading-position", kind: "scoped" },
  {
    camelName: "settingsEnvironmentPick",
    leaf: "settings-environment-pick",
    kind: "scoped",
  },

  // ── Scoped non-zustand key families ──────────────────────────────────────
  {
    camelName: "composerCanvasAnnotations",
    leaf: "composer-canvas-annotations-by-task",
    kind: "scoped",
  },
  // Retired: a window's canvas annotations keyed by chat id alone. Read once
  // by the draft migration, then removed.
  {
    camelName: "retiredComposerCanvasAnnotations",
    leaf: "composer-canvas-annotations",
    kind: "scoped",
  },
  {
    camelName: "appLocalNotificationCompletionReceipt",
    leaf: "app-local-notification-completion-receipt",
    kind: "scoped",
  },
  {
    camelName: "landingDraftRetirement",
    leaf: "landing-draft-retirement",
    kind: "scoped",
  },

  // ── Static zustand stores ───────────────────────────────────────────
  { camelName: "onboarding", leaf: "onboarding", kind: "static" },
  // Whose settings this device holds, and what the cloud last had of them.
  {
    camelName: "accountSettingsSync",
    leaf: "account-settings-sync",
    kind: "static",
  },
  // Keep-local answers, per account, on this computer.
  {
    camelName: "onePlanKeptLocal",
    leaf: "one-plan-kept-local",
    kind: "static",
  },
  { camelName: "commandPalette", leaf: "command-palette", kind: "static" },
  // Chat drafts keyed by task and chat (`chatDraftKey`).
  {
    camelName: "composerDraftByTask",
    leaf: "composer-drafts-by-task",
    kind: "static",
  },
  // Retired: chat drafts keyed by chat id alone. The composer store moves each
  // row onto `composerDraftByTask` where no row is saved at its task and chat,
  // deletes a row that names no task, and removes this record
  // (`adoptLegacyComposerDrafts`).
  { camelName: "composerDraft", leaf: "composer-drafts", kind: "static" },
  // The new-agent modal's per-epic draft patch. Persisted so a modal
  // draft survives a reload and lists before host sync, exactly as a chat
  // draft does — same tier and same reasoning as `composerDraft`.
  {
    camelName: "newConversationDraft",
    leaf: "new-conversation-drafts",
    kind: "static",
  },
  // Enumerated under the `interview-drafts-by-task` leaf, but persisted as one
  // key per (task, chat, block) —
  // `interview-drafts-by-task:{encEpicId}:{encChatId}:{encBlockId}` — for
  // cross-window isolation (see `interviewDraftKey`). The `traycer-gui-app:`
  // prefix sweep in `wipe.ts` still clears every per-draft key.
  {
    camelName: "interviewDraft",
    leaf: "interview-drafts-by-task",
    kind: "static",
  },
  // Retired: one key per (chat, block). Moved onto the task's key, or deleted
  // when it names no task, by the interview store.
  {
    camelName: "retiredInterviewDraft",
    leaf: "interview-drafts",
    kind: "static",
  },
  // Enumerated under the `delivery-restore-ack-by-task` leaf, but persisted as
  // one key per account, host, task and chat (see
  // `deliveryRestoreAckKey`). The `traycer-gui-app:` prefix sweep in `wipe.ts`
  // clears every one of them.
  {
    camelName: "deliveryRestoreAck",
    leaf: "delivery-restore-ack-by-task",
    kind: "static",
  },
  // Retired: one key per chat, naming no task. Deleted once.
  {
    camelName: "retiredDeliveryRestoreAck",
    leaf: "delivery-restore-ack",
    kind: "static",
  },
  // Enumerated under the `held-composer-drafts` leaf, but persisted as one key
  // per account, task, chat and window (see `heldComposerDraftKeyPrefix`). The
  // `traycer-gui-app:` prefix sweep in `wipe.ts` clears every one of them.
  {
    camelName: "heldComposerDraft",
    leaf: "held-composer-drafts",
    kind: "static",
  },
  { camelName: "gitPanel", leaf: "git-panel", kind: "static" },
  { camelName: "prPanel", leaf: "pr-panel", kind: "static" },
  { camelName: "prPresence", leaf: "pr-presence", kind: "static" },
  {
    camelName: "dashboardPreferences",
    leaf: "dashboard-preferences",
    kind: "static",
  },
  { camelName: "workersView", leaf: "workers-view", kind: "static" },
  {
    camelName: "initialChatHandoff",
    leaf: "initial-chat-handoffs",
    kind: "static",
  },
  // A send handed to its task while its sandbox is created: the stage (its
  // create key and the sandbox it made) and the message with its settings,
  // so a reload observes the same create and delivers the message once.
  {
    camelName: "stagedSandboxSend",
    leaf: "staged-sandbox-sends",
    kind: "static",
  },
  {
    camelName: "pendingSandboxSend",
    leaf: "pending-sandbox-sends",
    kind: "static",
  },
  // Messages a chat could not deliver, kept there as "Not sent".
  { camelName: "unsentMessages", leaf: "unsent-messages", kind: "static" },
  { camelName: "leftPanel", leaf: "left-panel", kind: "static" },
  { camelName: "commGraphPanel", leaf: "comm-graph-panel", kind: "static" },
  {
    camelName: "artifactVersionHistoryPanel",
    leaf: "artifact-version-history-panel",
    kind: "static",
  },
  { camelName: "fileTree", leaf: "file-tree", kind: "static" },
  {
    camelName: "hostUpdateBanner",
    leaf: "host-update-banner",
    kind: "static",
  },
  { camelName: "keybinding", leaf: "keybindings", kind: "static" },
  {
    camelName: "localSnapshotClear",
    leaf: "local-snapshot-clears",
    kind: "static",
  },
  { camelName: "settings", leaf: "settings", kind: "static" },
  { camelName: "themeLibrary", leaf: "theme-library", kind: "static" },
  { camelName: "settingsSection", leaf: "settings-section", kind: "static" },
  {
    camelName: "worktreesSettingsView",
    leaf: "worktrees-settings-view",
    kind: "static",
  },
  {
    camelName: "rateLimitPopover",
    leaf: "rate-limit-popover",
    kind: "static",
  },
  {
    camelName: "resourceMonitor",
    leaf: "resource-monitor",
    kind: "static",
  },
  // Every preference about the app's own chrome — where a surface lives and
  // what it renders — one slice per surface (`layout-store.ts`). Device-local
  // display preferences, same tier as theme and font size, so machine-local
  // rather than identity-scoped.
  { camelName: "layout", leaf: "layout", kind: "static" },
  // The layout editor's single-window lease: which window currently holds the
  // editor open. Registered here, unlike the lease it replaces, so the
  // module-load uniqueness assertion below can see it.
  {
    camelName: "layoutEditorLease",
    leaf: "layout-editor-lease",
    kind: "static",
  },
  // Where the layout inspector is docked (right, left or floating) and where
  // a floating panel was last dragged to. Per device, like the layout itself.
  { camelName: "layoutEditorDock", leaf: "layout-editor-dock", kind: "static" },
  // The vertical tab strip's width and whether it is collapsed to a rail.
  // Global across windows and kept outside the layout arrangement, so a drag
  // of the handle is not a layout change.
  { camelName: "sideTabStrip", leaf: "side-tab-strip", kind: "static" },
  // Which bot chats this device shows in Detailed view, the full transcript,
  // rather than as a conversation. Device-local, like the layout.
  {
    camelName: "courierDetailedView",
    leaf: "courier-detailed-view",
    kind: "static",
  },
  // The view every bot chat and thread the person has not switched shows on
  // this device. Its own key, so a pick here and a chat's switch in another
  // window never overwrite each other. Named for the new bots it once covered.
  {
    camelName: "courierNewBotsView",
    leaf: "courier-new-bots-view",
    kind: "static",
  },
  // When this device last sent the `layout_snapshot` analytics event. Read and
  // written as one synchronous compare-and-set, so two windows launching
  // together cannot both count the same device (L-54).
  { camelName: "layoutSnapshot", leaf: "layout-snapshot", kind: "static" },
  // The one host every usage/resource surface READS
  // (`watch-host-store.ts`). Machine-local for the same reason the two picks
  // it replaces were: it names a machine to watch, not an account.
  { camelName: "watchHost", leaf: "watch-host", kind: "static" },
  { camelName: "tabs", leaf: "tabs", kind: "static" },
  {
    camelName: "workspaceFolders",
    leaf: "workspace-folders",
    kind: "static",
  },
  {
    camelName: "folderPickerPreferences",
    leaf: "folder-picker-preferences",
    kind: "static",
  },
  {
    camelName: "providersWorkspaceSelection",
    leaf: "providers-workspace-selection",
    kind: "static",
  },
  {
    camelName: "terminalAccountMention",
    leaf: "terminal-account-mention",
    kind: "static",
  },
  {
    camelName: "providerLoginTerminals",
    leaf: "provider-login-terminals",
    kind: "static",
  },
  {
    camelName: "setupTerminals",
    leaf: "setup-terminals",
    kind: "static",
  },
  {
    camelName: "githubMentionFilters",
    leaf: "github-mention-filters",
    kind: "static",
  },
  // Imported tasks the user has not opened yet: the task list's unread dot.
  // Epic ids are cloud entities, so no host scoping; entries clear on first
  // open. The record holds one entry per imported task not yet opened, and
  // an import makes one task per session, so it can hold thousands.
  {
    camelName: "sessionImportUnseen",
    leaf: "session-import-unseen",
    kind: "static",
  },
  {
    camelName: "notificationsFilter",
    leaf: "notifications-filter",
    kind: "static",
  },
  // Which feature announcements this install has shown, keyed by feature id
  // (`feature-announcements-store.ts`). Machine-local like onboarding: it is
  // a fact about what this install has said, not about who is signed in.
  {
    camelName: "featureAnnouncements",
    leaf: "feature-announcements",
    kind: "static",
  },
  // What this install has done with the "share Traycer on X" nudge: its
  // cooldown, showings and opt-out (`share-on-x-nudge-store.ts`). Machine-
  // local for the same reason as the announcements above.
  {
    camelName: "shareOnXNudge",
    leaf: "share-on-x-nudge",
    kind: "static",
  },
  // The tasks whose mirror line each person has seen, keyed by viewer and
  // epic inside the record (`composer-mirror-line-seen-store.ts`).
  {
    camelName: "composerMirrorLineSeen",
    leaf: "composer-mirror-line-seen",
    kind: "static",
  },
  // The team hosts whose first-tab disclosure each person has seen, keyed by
  // viewer and host inside the record (`team-host-disclosure-seen-store.ts`).
  {
    camelName: "teamHostDisclosureSeen",
    leaf: "team-host-disclosure-seen",
    kind: "static",
  },
  // The shape a person last picked behind a New row's gear, per host and
  // configuration (`sandbox-shape-memory-store.ts`).
  {
    camelName: "sandboxShapeMemory",
    leaf: "sandbox-shape-memory",
    kind: "static",
  },
  // The last verified picture and name of each account signed in here, for a
  // restored session the credentials file cannot name
  // (`verified-profile-cache-store.ts`).
  {
    camelName: "verifiedProfileCache",
    leaf: "verified-profile-cache",
    kind: "static",
  },
  // The teams whose "Continue on a <team> host" caution each person has
  // confirmed (`team-continue-caution-seen-store.ts`).
  {
    camelName: "teamContinueCautionSeen",
    leaf: "team-continue-caution-seen",
    kind: "static",
  },
  // The people whose Archive or Delete bot no longer asks first
  // (`bot-rules-list-store.ts`).
  {
    camelName: "botRulesListHidden",
    leaf: "bot-rules-list-hidden",
    kind: "static",
  },
  // Each finished task move is told once per device (`task-move-told-store.ts`).
  {
    camelName: "taskMovesTold",
    leaf: "task-moves-told",
    kind: "static",
  },
  // Per device, per signed-in person, per thread chat: whether the person
  // follows it and when they last saw it (`thread-read-store.ts`).
  {
    camelName: "taskThreadReads",
    leaf: "task-thread-reads",
    kind: "static",
  },
  // The chats this device started with a bot's greeting, by chat id: which
  // greeting and when (`chat-greeting-store.ts`).
  {
    camelName: "chatGreetings",
    leaf: "chat-greetings",
    kind: "static",
  },
  // The page revision each comment attached to a message on this device was made
  // on (`attached-comment-revision-store.ts`).
  {
    camelName: "attachedCommentRevisions",
    leaf: "attached-comment-revisions",
    kind: "static",
  },
  // How far the person got in the What's new tour on this device, and the bot
  // they made in it (`whats-new-progress-store.ts`).
  {
    camelName: "whatsNewProgress",
    leaf: "whats-new-progress",
    kind: "static",
  },
  // The bot somebody is adding to Teams, by environment
  // (`teams-adding-store.ts`).
  {
    camelName: "teamsAdding",
    leaf: "teams-adding",
    kind: "static",
  },
  // The bots whose removal from Jira somebody dismissed
  // (`jira-removals-dismissed-store.ts`).
  {
    camelName: "jiraRemovalsDismissed",
    leaf: "jira-removals-dismissed",
    kind: "static",
  },
  // Per device, the Bots order each person was last served for a task
  // (`bot-order-memory-store.ts`).
  {
    camelName: "botOrderMemory",
    leaf: "bot-order-memory",
    kind: "static",
  },

  // ── Non-zustand keys ─────────────────────────────────────────────────────
  // `last-route:<windowId>` — per-window router history (persistent-history.ts).
  { camelName: "lastRoute", leaf: "last-route", kind: "static" },
  // `saved-call-length:<callId>`: the length of a call in progress, for the
  // next start to report when the app goes away during it
  // (lib/voice/saved-call-length.ts).
  {
    camelName: "savedCallLength",
    leaf: "saved-call-length",
    kind: "static",
  },
  // This machine's own local host id (host-directory-service.ts).
  { camelName: "lastLocalHostId", leaf: "last-local-host-id", kind: "static" },
  // The installed mobile app's per-install window id (browser-tab-identity.ts).
  { camelName: "mobileWindow", leaf: "mobile-window", kind: "static" },
  // `consumed-initial-route:<windowId>:<route>` — sessionStorage guard.
  {
    camelName: "consumedInitialRoute",
    leaf: "consumed-initial-route",
    kind: "session",
  },
  // `deleted-epic-events:last` — localStorage cross-tab notification mirror.
  {
    camelName: "deletedEpicEventsLast",
    leaf: "deleted-epic-events:last",
    kind: "static",
  },
  // `deleted-epic-events:v1` — a BroadcastChannel NAME, not storage.
  {
    camelName: "deletedEpicEventsChannel",
    leaf: "deleted-epic-events:v1",
    kind: "channel",
  },
  {
    camelName: "chatDraftSentChannel",
    leaf: "chat-draft-sent:v1",
    kind: "channel",
  },
  // Ephemeral exact-turn completion acks shared across renderer windows.
  {
    camelName: "liveChatCompletionAcknowledgementsChannel",
    leaf: "live-chat-completion-acknowledgements:v1",
    kind: "channel",
  },
  // Each chime that starts, for a window other than the one playing it.
  {
    camelName: "notificationChimesChannel",
    leaf: "notification-chimes:v1",
    kind: "channel",
  },
  // One monotonic key per displayed app-local notification version. Separate
  // keys prevent an unrelated full-snapshot Zustand write in another window
  // from erasing a receipt.
  {
    camelName: "appLocalNotificationDisplayReceipt",
    leaf: "app-local-notification-display-receipt",
    kind: "scoped",
  },
  {
    camelName: "computerModelLook",
    leaf: "computer-model-look",
    kind: "scoped",
  },
  // `worktree-activity-cache:<hostId>` — the worktrees panel's warm-open
  // TanStack snapshot (worktrees-enrichment-persistence.ts), host-scoped.
  {
    camelName: "worktreeActivityCache",
    leaf: "worktree-activity-cache",
    kind: "scoped",
  },
  // `worktree-listing-cache:<hostId>` — the worktrees panel's base listing
  // snapshot (worktrees-listing-query.ts), host-scoped.
  {
    camelName: "worktreeListingCache",
    leaf: "worktree-listing-cache",
    kind: "scoped",
  },
] as const satisfies ReadonlyArray<PersistStoreEntry>;

// Ergonomic, typo-safe `{ camelName: "leaf" }` map derived from the catalog.
// The keyed type means a store referencing `STORE_KEYS.<wrongName>` fails to
// compile — the catalog is the single source of truth for every store's leaf.
type PersistStoreCamelName = (typeof PERSIST_STORES)[number]["camelName"];
export const STORE_KEYS = Object.fromEntries(
  PERSIST_STORES.map((entry) => [entry.camelName, entry.leaf]),
) as Readonly<Record<PersistStoreCamelName, string>>;

// Runtime uniqueness assertion: an object literal does not guarantee no two
// entries share a leaf, so prove it at module load. Two stores sharing a leaf
// would silently collide on one localStorage key.
const catalogLeaves = new Set(PERSIST_STORES.map((entry) => entry.leaf));
if (catalogLeaves.size !== PERSIST_STORES.length) {
  throw new Error(
    "persist registry: two PERSIST_STORES entries share a leaf — leaves must be unique",
  );
}

export const tabRecoveryKey = (identity: string, windowId: string): string =>
  scopedPersistKey("tab-recovery", scopeBucket(identity), windowId);
