import { describe, expect, it } from "vitest";
import {
  PERSIST_STORES,
  appLocalNotificationDisplayReceiptKey,
  appLocalNotificationDisplayReceiptNotificationPrefix,
  appLocalNotificationDisplayReceiptPrefix,
  appLocalNotificationCompletionReceiptHostPrefix,
  appLocalNotificationCompletionReceiptKey,
  appLocalNotificationCompletionReceiptPrefix,
  appLocalNotificationsKey,
  composerHarnessMemoryKey,
  computerModelLookKey,
  composerRunSettingsKey,
  deliveryRestoreAckKey,
  epicCanvasKey,
  epicCanvasWindowKey,
  tabsWindowKey,
  lastLocalHostIdKey,
  heldComposerDraftKeyPrefix,
  interviewDraftKey,
  surfaceHostSelectionKey,
  interviewDraftKeyPrefix,
  historySearchKey,
  landingTerminalsKey,
  landingDraftKey,
  openEpicKey,
  persistKey,
  readingPositionKeyPrefix,
  rememberedHostsKey,
  scopeBucket,
  worktreeActivityCacheKey,
  worktreeIntentMemoryKey,
  worktreeIntentStagingKey,
  worktreeListingCacheKey,
} from "@/lib/persist/keys";

// CRITICAL: every literal below is HAND-TRANSCRIBED from the current store
// source (its `name:` / `*PersistKey` builder), NOT derived from the builders
// or a sibling constant. A wrong leaf must fail HERE, before any store adopts
// the builder. Do not "simplify" these to `persistKey(STORE_KEYS.x)` — that
// would make the test circular and unable to catch a divergence.

describe("persist key builders — output-preserving against current source", () => {
  it("emits the current localStorage key for each static store", () => {
    // Source: src/stores/onboarding/onboarding-store.ts
    expect(persistKey("onboarding")).toBe("traycer-gui-app:onboarding");
    expect(persistKey("account-settings-sync")).toBe(
      "traycer-gui-app:account-settings-sync",
    );
    // Source: src/stores/settings/one-plan-move-store.ts
    expect(persistKey("one-plan-kept-local")).toBe(
      "traycer-gui-app:one-plan-kept-local",
    );
    // Source: src/stores/command-palette/command-palette-store.ts
    expect(persistKey("command-palette")).toBe(
      "traycer-gui-app:command-palette",
    );
    // Source: src/stores/composer/composer-draft-store.ts (plural divergence)
    expect(persistKey("composer-drafts-by-task")).toBe(
      "traycer-gui-app:composer-drafts-by-task",
    );
    // Source: src/stores/composer/interview-draft-store.ts — leaf prefix only;
    // drafts persist as one key per (task, chat, block) via interviewDraftKey.
    expect(persistKey("interview-drafts-by-task")).toBe(
      "traycer-gui-app:interview-drafts-by-task",
    );
    expect(interviewDraftKeyPrefix()).toBe(
      "traycer-gui-app:interview-drafts-by-task:",
    );
    expect(interviewDraftKey("epic/1", "chat/1", "block:2")).toBe(
      "traycer-gui-app:interview-drafts-by-task:epic%2F1:chat%2F1:block%3A2",
    );
    // Source: src/stores/epics/git-panel-store.ts
    expect(persistKey("git-panel")).toBe("traycer-gui-app:git-panel");
    // Source: src/stores/epics/pr-panel-store.ts
    expect(persistKey("pr-panel")).toBe("traycer-gui-app:pr-panel");
    // Source: src/stores/epics/pr-presence-store.ts
    expect(persistKey("pr-presence")).toBe("traycer-gui-app:pr-presence");
    // Source: src/stores/epics/initial-chat-handoff-store.ts (plural divergence)
    expect(persistKey("initial-chat-handoffs")).toBe(
      "traycer-gui-app:initial-chat-handoffs",
    );
    // Source: src/stores/composer/staged-sandbox-store.ts (plural leaf)
    expect(persistKey("staged-sandbox-sends")).toBe(
      "traycer-gui-app:staged-sandbox-sends",
    );
    // Source: src/stores/sandboxes/pending-sandbox-send-store.ts (plural leaf)
    expect(persistKey("pending-sandbox-sends")).toBe(
      "traycer-gui-app:pending-sandbox-sends",
    );
    // Source: src/stores/epics/left-panel-store.ts
    expect(persistKey("left-panel")).toBe("traycer-gui-app:left-panel");
    // Source: src/stores/file-tree/file-tree-store.ts
    expect(persistKey("file-tree")).toBe("traycer-gui-app:file-tree");
    // Base leaf; the store routes through `historySearchKey` below.
    expect(persistKey("history-search")).toBe("traycer-gui-app:history-search");
    // Source: src/stores/home/landing-draft-store.ts (leaf `draft`, NOT
    // `landing-draft`).
    expect(persistKey("draft")).toBe("traycer-gui-app:draft");
    // Source: src/stores/settings/host-update-banner-store.ts
    expect(persistKey("host-update-banner")).toBe(
      "traycer-gui-app:host-update-banner",
    );
    // Source: src/stores/settings/keybinding-store.ts (plural divergence)
    expect(persistKey("keybindings")).toBe("traycer-gui-app:keybindings");
    // Source: src/stores/settings/local-snapshot-clear-store.ts (plural divergence)
    expect(persistKey("local-snapshot-clears")).toBe(
      "traycer-gui-app:local-snapshot-clears",
    );
    // Source: src/stores/providers/provider-login-terminals.ts
    expect(persistKey("provider-login-terminals")).toBe(
      "traycer-gui-app:provider-login-terminals",
    );
    // Source: src/stores/worktree/setup-terminals.ts
    expect(persistKey("setup-terminals")).toBe(
      "traycer-gui-app:setup-terminals",
    );
    // Source: src/stores/settings/settings-store.ts
    expect(persistKey("settings")).toBe("traycer-gui-app:settings");
    // Source: src/stores/tabs/settings-section-store.ts (NOT a divergence)
    expect(persistKey("settings-section")).toBe(
      "traycer-gui-app:settings-section",
    );
    // Source: src/stores/settings/worktrees-settings-view-store.ts
    expect(persistKey("worktrees-settings-view")).toBe(
      "traycer-gui-app:worktrees-settings-view",
    );
    // Source: src/stores/rate-limits/rate-limit-popover-store.ts
    expect(persistKey("rate-limit-popover")).toBe(
      "traycer-gui-app:rate-limit-popover",
    );
    // Source: src/stores/tabs/store.ts
    expect(persistKey("tabs")).toBe("traycer-gui-app:tabs");
    // Source: src/stores/workspace/workspace-folders-store.ts
    expect(persistKey("workspace-folders")).toBe(
      "traycer-gui-app:workspace-folders",
    );
    // Source: src/stores/workspace/remote-folder-picker-store.ts
    expect(persistKey("folder-picker-preferences")).toBe(
      "traycer-gui-app:folder-picker-preferences",
    );
    // Source: src/stores/notifications/notifications-popover-store.ts
    expect(persistKey("notifications-filter")).toBe(
      "traycer-gui-app:notifications-filter",
    );
    // Source: src/stores/auth/verified-profile-cache-store.ts
    expect(persistKey("verified-profile-cache")).toBe(
      "traycer-gui-app:verified-profile-cache",
    );
    // Source: src/stores/task-bots/bot-order-memory-store.ts
    expect(persistKey("bot-order-memory")).toBe(
      "traycer-gui-app:bot-order-memory",
    );
    // Source: src/stores/settings/feature-announcements-store.ts
    expect(persistKey("feature-announcements")).toBe(
      "traycer-gui-app:feature-announcements",
    );
    // Source: src/stores/onboarding/terminal-account-mention-store.ts
    expect(persistKey("terminal-account-mention")).toBe(
      "traycer-gui-app:terminal-account-mention",
    );
    // Source: src/stores/comments/attached-comment-revision-store.ts
    expect(persistKey("attached-comment-revisions")).toBe(
      "traycer-gui-app:attached-comment-revisions",
    );
  });

  it("emits the current localStorage key for each scoped persistence family", () => {
    // Source: src/stores/composer/composer-run-settings-store.ts
    // (`composerRunSettingsPersistKey`).
    expect(composerRunSettingsKey(null)).toBe(
      "traycer-gui-app:composer-run-settings:anon",
    );
    expect(composerRunSettingsKey("a@b.com")).toBe(
      "traycer-gui-app:composer-run-settings:a@b.com",
    );
    // Source: src/stores/composer/composer-harness-memory-store.ts
    // (`composerHarnessMemoryKey`).
    expect(composerHarnessMemoryKey(null)).toBe(
      "traycer-gui-app:composer-harness-memory:anon",
    );
    expect(composerHarnessMemoryKey("a@b.com")).toBe(
      "traycer-gui-app:composer-harness-memory:a@b.com",
    );
    // Source: src/stores/worktree/worktree-intent-memory-store.ts
    // (`worktreeIntentMemoryPersistKey`).
    expect(worktreeIntentMemoryKey(null)).toBe(
      "traycer-gui-app:worktree-intent-memory:anon",
    );
    expect(worktreeIntentMemoryKey("a@b.com")).toBe(
      "traycer-gui-app:worktree-intent-memory:a@b.com",
    );
    // Source: src/stores/worktree/worktree-intent-staging-store.ts
    // (`worktreeIntentStagingPersistKey`).
    expect(worktreeIntentStagingKey(null)).toBe(
      "traycer-gui-app:worktree-intent-staging:anon",
    );
    expect(worktreeIntentStagingKey("a@b.com")).toBe(
      "traycer-gui-app:worktree-intent-staging:a@b.com",
    );
    // Source: src/stores/epics/canvas/store.ts (exported `persistKey`, bucketed
    // by userId).
    expect(epicCanvasKey(null)).toBe("traycer-gui-app:epic-canvas:anon");
    expect(epicCanvasKey("u1")).toBe("traycer-gui-app:epic-canvas:u1");
    expect(epicCanvasWindowKey("u:1", "w1")).toBe(
      "traycer-gui-app:epic-canvas:u%3A1:w1",
    );
    expect(tabsWindowKey("u:1", "w1")).toBe("traycer-gui-app:tabs:u%3A1:w1");
    // Source: src/stores/home/landing-panel-store.ts.
    expect(landingTerminalsKey(null)).toBe(
      "traycer-gui-app:landing-terminals:anon",
    );
    expect(landingTerminalsKey("u1")).toBe(
      "traycer-gui-app:landing-terminals:u1",
    );
    // Source: src/stores/host/surface-host-selection-store.ts
    expect(surfaceHostSelectionKey(null)).toBe(
      "traycer-gui-app:surface-host-selection:anon",
    );
    expect(surfaceHostSelectionKey("a@b.com")).toBe(
      "traycer-gui-app:surface-host-selection:a@b.com",
    );
    // Source: src/stores/epics/open-epic/store.ts (local
    // `persistKey(epicId, userId)` emits `…:open-epic:{userBucket}:{epicId}`).
    expect(openEpicKey(null, "e1")).toBe("traycer-gui-app:open-epic:anon:e1");
    expect(openEpicKey("u1", "e1")).toBe("traycer-gui-app:open-epic:u1:e1");
    // Source: src/stores/notifications/app-local-notifications-store.ts
    expect(appLocalNotificationsKey(null)).toBe(
      "traycer-gui-app:app-local-notifications:anon",
    );
    expect(appLocalNotificationsKey("u1")).toBe(
      "traycer-gui-app:app-local-notifications:u1",
    );
    // Source: src/lib/reading-position/service.ts. This is a per-record
    // family, so the builder intentionally ends in a delimiter.
    expect(readingPositionKeyPrefix("u/1")).toBe(
      "traycer-gui-app:reading-position:u%2F1:",
    );
    // Source: src/stores/composer/held-composer-draft.ts. Each window ends the
    // key with a segment of its own, so the builder ends in a delimiter.
    expect(
      heldComposerDraftKeyPrefix("account/1", {
        epicId: "epic/1",
        chatId: "chat/1",
      }),
    ).toBe(
      "traycer-gui-app:held-composer-drafts:account%2F1:epic%2F1:chat%2F1:",
    );
    // Source: src/lib/chats/delivery-restore-ack-persistence.ts
    // (`deliveryRestoreAckKey`) - one marker per chat in its task on its host
    // for its account, percent-encoded in that order.
    expect(
      deliveryRestoreAckKey({
        accountId: "account/1",
        hostId: "host/1",
        epicId: "epic/1",
        chatId: "chat/1",
      }),
    ).toBe(
      "traycer-gui-app:delivery-restore-ack-by-task:account%2F1:host%2F1:epic%2F1:chat%2F1",
    );
  });

  it("separates model hints by viewer, computer and catalogue", () => {
    expect(computerModelLookKey("a:b", "c:d", "e:f")).toBe(
      "traycer-gui-app:computer-model-look:a%3Ab:c%3Ad:e%3Af",
    );
  });

  it("emits the current localStorage keys for the host-scoped worktree caches (non-zustand)", () => {
    // Source: src/components/settings/panels/worktrees-enrichment-persistence.ts
    // (host-scoped - a host id is always non-empty, so no `anon` bucket).
    expect(worktreeActivityCacheKey("host-1")).toBe(
      "traycer-gui-app:worktree-activity-cache:host-1",
    );
    expect(worktreeListingCacheKey("host-1")).toBe(
      "traycer-gui-app:worktree-listing-cache:host-1",
    );
  });

  it("scopes app-local display receipts by user and exact row version", () => {
    expect(appLocalNotificationDisplayReceiptPrefix("user-1")).toBe(
      "traycer-gui-app:app-local-notification-display-receipt:user-1",
    );
    expect(
      appLocalNotificationDisplayReceiptNotificationPrefix({
        userId: "user-1",
        notificationId: "host.error:transport",
      }),
    ).toBe(
      "traycer-gui-app:app-local-notification-display-receipt:user-1:host.error%3Atransport",
    );
    expect(
      appLocalNotificationDisplayReceiptKey({
        userId: "user-1",
        notificationId: "host.error:transport",
        updatedAt: 42,
      }),
    ).toBe(
      "traycer-gui-app:app-local-notification-display-receipt:user-1:host.error%3Atransport:42",
    );
  });

  it("scopes completion receipts by user, host, and occurrence", () => {
    expect(appLocalNotificationCompletionReceiptPrefix("user/1")).toBe(
      "traycer-gui-app:app-local-notification-completion-receipt:user%2F1",
    );
    expect(
      appLocalNotificationCompletionReceiptHostPrefix({
        userId: "user/1",
        originHostId: "host:1",
      }),
    ).toBe(
      "traycer-gui-app:app-local-notification-completion-receipt:user%2F1:host%3A1",
    );
    expect(
      appLocalNotificationCompletionReceiptKey({
        userId: "user/1",
        originHostId: "host:1",
        occurrenceKey: "agent.stopped:chat-1@42",
      }),
    ).toBe(
      "traycer-gui-app:app-local-notification-completion-receipt:user%2F1:host%3A1:agent.stopped%3Achat-1%4042",
    );
  });

  it("keys interview drafts per (task, chat, block), percent-encoding segments", () => {
    expect(interviewDraftKeyPrefix()).toBe(
      "traycer-gui-app:interview-drafts-by-task:",
    );
    expect(interviewDraftKey("epic-1", "chat-1", "block-1")).toBe(
      "traycer-gui-app:interview-drafts-by-task:epic-1:chat-1:block-1",
    );
    // A `:` or `/` inside an id must be encoded so it can never split the key.
    expect(interviewDraftKey("e:f", "a:b", "c/d")).toBe(
      "traycer-gui-app:interview-drafts-by-task:e%3Af:a%3Ab:c%2Fd",
    );
  });

  it("buckets identity values, collapsing null and empty to `anon`", () => {
    expect(scopeBucket(null)).toBe("anon");
    expect(scopeBucket("")).toBe("anon");
    expect(scopeBucket("a@b.com")).toBe("a@b.com");
  });

  it("scopes history search and landing drafts to an account", () => {
    expect(historySearchKey("synthetic-user")).toBe(
      "traycer-gui-app:history-search:synthetic-user",
    );
    expect(historySearchKey(null)).toBe("traycer-gui-app:history-search:anon");
    expect(landingDraftKey("synthetic-user")).toBe(
      "traycer-gui-app:draft:account:synthetic-user",
    );
    expect(landingDraftKey(null)).toBe("traycer-gui-app:draft:account:anon");
  });

  it("keeps open-epic segment order bucket-then-epicId", () => {
    // Today's arg order is (userId, epicId); the emitted string must stay
    // `…:open-epic:{bucket}:{epicId}`.
    expect(openEpicKey(null, "e1")).toBe("traycer-gui-app:open-epic:anon:e1");
  });

  it("emits the machine-level last-local-host-id localStorage key", () => {
    expect(lastLocalHostIdKey()).toBe("traycer-gui-app:last-local-host-id");
  });

  it("emits the account-scoped remembered-hosts key", () => {
    expect(rememberedHostsKey("synthetic-user")).toBe(
      "traycer-gui-app:remembered-hosts:synthetic-user",
    );
  });

  it("has no two catalog entries sharing a leaf", () => {
    const leaves = PERSIST_STORES.map((entry) => entry.leaf);
    expect(new Set(leaves).size).toBe(leaves.length);
  });
});
