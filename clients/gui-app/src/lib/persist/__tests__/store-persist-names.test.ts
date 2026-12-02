import { describe, expect, it } from "vitest";
import { useBotDraftsStore } from "@/stores/bots/bot-drafts-store";
import { useBotColumnLayoutStore } from "@/stores/bots/bot-column-layout-store";
import { useBotPaneWidthsStore } from "@/stores/bots/bot-pane-widths-store";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePrPanelStore } from "@/stores/epics/pr-panel-store";
import { usePrPresenceStore } from "@/stores/epics/pr-presence-store";
import { useFileTreeStore } from "@/stores/file-tree/file-tree-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useRateLimitPopoverStore } from "@/stores/rate-limits/rate-limit-popover-store";
import { useResourceMonitorStore } from "@/stores/resources/resource-monitor-store";
import { useHostUpdateBannerStore } from "@/stores/settings/host-update-banner-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useLocalSnapshotClearStore } from "@/stores/settings/local-snapshot-clear-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreesSettingsViewStore } from "@/stores/settings/worktrees-settings-view-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useRemoteFolderPickerStore } from "@/stores/workspace/remote-folder-picker-store";
import { useSetupTerminalsStore } from "@/stores/worktree/setup-terminals";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useHostAccessPromptsStore } from "@/stores/hosts/host-access-prompts-store";
import { useTerminalAccountMentionStore } from "@/stores/onboarding/terminal-account-mention-store";

// Call-site regression guard for the full persist-name chain:
//   catalog leaf (keys.ts) → STORE_KEYS[camelName] → the store's persist call.
// Each expected name below is a HAND-WRITTEN literal, NOT derived from the
// builders or STORE_KEYS — deriving it would make the test circular and unable
// to catch a divergence. A wrong leaf, a typo'd STORE_KEYS access, or a store
// that stops routing through the catalog must fail HERE.
//
// The scoped singletons (composer-run-settings, composer-harness-memory,
// worktree-intent-memory, worktree-intent-staging, epic-canvas,
// app-local-notifications, surface-host-selection, bot-box-drafts) are constructed
// at module load in their initial `anon` bucket; the persist lifecycle bridges
// retarget them at runtime. The construction-time name asserted here is
// therefore the `anon` one.

// The persist middleware's `getOptions()` returns a `Partial<PersistOptions>`,
// so `name` is structurally optional here even though every store configures it.
interface StorePersistHandle {
  readonly persist: {
    readonly getOptions: () => { readonly name?: string };
  };
}

const STORE_PERSIST_NAME_CASES: ReadonlyArray<
  [label: string, store: StorePersistHandle, expectedName: string]
> = [
  // ── Static singletons ────────────────────────────────────────────────────
  [
    "useCommandPaletteStore",
    useCommandPaletteStore,
    "traycer-gui-app:command-palette",
  ],
  [
    "useComposerDraftStore",
    useComposerDraftStore,
    "traycer-gui-app:composer-drafts-by-task",
  ],
  [
    "useNewConversationModalStore",
    useNewConversationModalStore,
    "traycer-gui-app:new-conversation-drafts",
  ],
  // NOTE: useInterviewDraftStore is intentionally absent. It no longer uses the
  // zustand `persist` middleware (so it has no `.persist.getOptions().name`): it
  // persists one localStorage key per (task, chat, block) via `interviewDraftKey`
  // for cross-window isolation — the same reason the app-local display-receipt
  // store is not listed here.
  [
    "useArtifactReadStateStore",
    useArtifactReadStateStore,
    "traycer-gui-app:artifact-read-state",
  ],
  ["useGitPanelStore", useGitPanelStore, "traycer-gui-app:git-panel"],
  ["usePrPanelStore", usePrPanelStore, "traycer-gui-app:pr-panel"],
  ["usePrPresenceStore", usePrPresenceStore, "traycer-gui-app:pr-presence"],
  [
    "useInitialChatHandoffStore",
    useInitialChatHandoffStore,
    "traycer-gui-app:initial-chat-handoffs",
  ],
  [
    "useStagedSandboxStore",
    useStagedSandboxStore,
    "traycer-gui-app:staged-sandbox-sends",
  ],
  [
    "usePendingSandboxSendStore",
    usePendingSandboxSendStore,
    "traycer-gui-app:pending-sandbox-sends",
  ],
  ["useLeftPanelStore", useLeftPanelStore, "traycer-gui-app:left-panel"],
  ["useFileTreeStore", useFileTreeStore, "traycer-gui-app:file-tree"],
  [
    "useHistorySearchStore",
    useHistorySearchStore,
    "traycer-gui-app:history-search",
  ],
  ["useLandingDraftStore", useLandingDraftStore, "traycer-gui-app:draft"],
  [
    "useHostUpdateBannerStore",
    useHostUpdateBannerStore,
    "traycer-gui-app:host-update-banner",
  ],
  ["useKeybindingStore", useKeybindingStore, "traycer-gui-app:keybindings"],
  [
    "useLocalSnapshotClearStore",
    useLocalSnapshotClearStore,
    "traycer-gui-app:local-snapshot-clears",
  ],
  ["useSettingsStore", useSettingsStore, "traycer-gui-app:settings"],
  [
    "useSettingsSectionStore",
    useSettingsSectionStore,
    "traycer-gui-app:settings-section",
  ],
  [
    "useWorktreesSettingsViewStore",
    useWorktreesSettingsViewStore,
    "traycer-gui-app:worktrees-settings-view",
  ],
  [
    "useRateLimitPopoverStore",
    useRateLimitPopoverStore,
    "traycer-gui-app:rate-limit-popover",
  ],
  [
    "useResourceMonitorStore",
    useResourceMonitorStore,
    "traycer-gui-app:resource-monitor",
  ],
  ["useTabsStore", useTabsStore, "traycer-gui-app:tabs"],
  [
    "useWorkspaceFoldersStore",
    useWorkspaceFoldersStore,
    "traycer-gui-app:workspace-folders",
  ],
  [
    "useRemoteFolderPickerStore",
    useRemoteFolderPickerStore,
    "traycer-gui-app:folder-picker-preferences",
  ],
  [
    "useSetupTerminalsStore",
    useSetupTerminalsStore,
    "traycer-gui-app:setup-terminals",
  ],
  ["useLayoutStore", useLayoutStore, "traycer-gui-app:layout"],
  ["useWatchHostStore", useWatchHostStore, "traycer-gui-app:watch-host"],
  [
    "useHostAccessPromptsStore",
    useHostAccessPromptsStore,
    "traycer-gui-app:host-access-prompts",
  ],
  [
    "useTerminalAccountMentionStore",
    useTerminalAccountMentionStore,
    "traycer-gui-app:terminal-account-mention",
  ],

  // ── Scoped singletons (initial `anon` bucket at construction) ─────────────
  [
    "useComposerRunSettingsStore",
    useComposerRunSettingsStore,
    "traycer-gui-app:composer-run-settings:anon",
  ],
  [
    "useComposerHarnessMemoryStore",
    useComposerHarnessMemoryStore,
    "traycer-gui-app:composer-harness-memory:anon",
  ],
  [
    "useWorktreeIntentMemoryStore",
    useWorktreeIntentMemoryStore,
    "traycer-gui-app:worktree-intent-memory:anon",
  ],
  [
    "useWorktreeIntentStagingStore",
    useWorktreeIntentStagingStore,
    "traycer-gui-app:worktree-intent-staging:anon",
  ],
  [
    "useEpicCanvasStore",
    useEpicCanvasStore,
    "traycer-gui-app:epic-canvas:anon",
  ],
  [
    "useAppLocalNotificationsStore",
    useAppLocalNotificationsStore,
    "traycer-gui-app:app-local-notifications:anon",
  ],
  [
    "useSurfaceHostSelectionStore",
    useSurfaceHostSelectionStore,
    "traycer-gui-app:surface-host-selection:anon",
  ],
  [
    "useBotDraftsStore",
    useBotDraftsStore,
    "traycer-gui-app:bot-box-drafts:anon",
  ],
  [
    "useBotPaneWidthsStore",
    useBotPaneWidthsStore,
    "traycer-gui-app:bot-pane-widths",
  ],
  [
    "useBotColumnLayoutStore",
    useBotColumnLayoutStore,
    "traycer-gui-app:bot-column-layout",
  ],
];

describe("store persist names — resolved against hand-written literals", () => {
  it.each(STORE_PERSIST_NAME_CASES)(
    "%s resolves its persist name",
    (_label, store, expectedName) => {
      expect(store.persist.getOptions().name).toBe(expectedName);
    },
  );
});
