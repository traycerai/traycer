import { APP_DATA_PERSON_KEY } from "@traycer-clients/shared/auth/web-session/app-data-person";
import { removeWebConnectorAttempts } from "@traycer-clients/shared/auth/web-session/connector-attempts";
import { LAST_COMPUTER_KEY } from "@traycer-clients/shared/host-client/last-computer";
import { HOST_HELLO_KEY } from "@/lib/host/kept-host-hello";
import { RETURNING_BOX_KEY } from "@/lib/composer/returning-box";
import { shownAlertsKey } from "@traycer-clients/shared/notifications/shown-alerts";
import type { ITokenStore } from "@traycer-clients/shared/platform/runner-host";
import { clearTranscriptImageBytesFor } from "@/lib/attachments/transcript-image-bytes-store";
import {
  browserChatPartCacheStorage,
  clearChatPartCache,
} from "@/lib/chats/cloud-chat-part-cache";
import { DELETED_EPIC_NOTIFICATION_STORAGE_KEY } from "@/lib/epics/deleted-epic-events";
import { appLogger, describeLogError } from "@/lib/logger";
import { clearAppLocalCompletionReceipts } from "@/lib/notifications/app-local-completion-receipts";
import { clearAppLocalDisplayReceipts } from "@/lib/notifications/app-local-display-receipts";
import {
  appLocalNotificationsKey,
  landingTerminalsKey,
  readingPositionKeyPrefix,
  settingsEnvironmentPickKey,
  worktreeActivityCacheKey,
  worktreeListingCacheKey,
} from "@/lib/persist";
import { forgetAccountPreferenceBuckets } from "@/lib/persist/preference-storage";
import { LEDGER_KEY_PREFIX } from "@/lib/rate-limits/rate-limit-read-ledger";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useVerifiedProfileCacheStore } from "@/stores/auth/verified-profile-cache-store";
import { clearAllSkeletonsForResume } from "@/stores/chats/skeleton-resume-cache";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { forgetCourierDetailedViews } from "@/stores/courier/courier-detailed-view-store";
import { useBrowserPanelStore } from "@/stores/epics/browser-panel-store";
import { deleteAccountRows } from "@/stores/epics/canvas/canvas-browser-storage";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePrPresenceStore } from "@/stores/epics/pr-presence-store";
import { useFileTreeStore } from "@/stores/file-tree/file-tree-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useProviderLoginTerminalsStore } from "@/stores/providers/provider-login-terminals";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import { useHostUpdateBannerStore } from "@/stores/settings/host-update-banner-store";
import { forgetKeptLocal } from "@/stores/settings/one-plan-move-store";
import { useProvidersWorkspaceSelectionStore } from "@/stores/settings/providers-workspace-selection-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreesSettingsViewStore } from "@/stores/settings/worktrees-settings-view-store";
import { forgetAllChatGreetings } from "@/stores/task-bots/chat-greeting-store";
import { releaseChatDrafts } from "@/stores/task-bots/chat-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useSetupTerminalsStore } from "@/stores/worktree/setup-terminals";

const LONGEST_WAIT_MS = 1_000;

/**
 * What is kept for everybody and names a person's computers, folders, tasks,
 * chats, team or provider account. Emptied through the stores: a page that has
 * loaded them would otherwise go on showing what they hold, and write it back.
 * What only says how the app looks stays.
 */
function forgetWhatNamesThem(): void {
  useWatchHostStore.getState().setScopedHostId(null);
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useProvidersWorkspaceSelectionStore.setState({ selectedByHostId: {} });
  useFileTreeStore.setState({
    selectedWorkspaceByEpicAndHost: {},
    expandedPathsByScope: {},
  });
  useSandboxShapeMemoryStore.setState({
    byHost: {},
    lastConfigurationByHost: {},
  });
  useProviderLoginTerminalsStore.setState({
    providerBySessionKey: {},
    recentKeys: [],
  });
  useSetupTerminalsStore.setState({ trackedBySessionKey: {}, recentKeys: [] });
  useHostUpdateBannerStore.setState({
    snoozeUntilByVersion: {},
    landingDismissedAttemptIds: [],
  });
  // Its headings, when grouped by environment, name computers.
  useSideTabStripStore.setState({
    foldedSectionKeys: [],
    sectionOrderByGroup:
      useSideTabStripStore.getInitialState().sectionOrderByGroup,
    sectionWeightsByKey: {},
  });
  useImportedUnseenStore.setState({ unseen: {} });
  useGitPanelStore.setState({ stateByEpicId: {} });
  useLeftPanelStore.setState({
    activePanelIdByTabId: {},
    mainCollapsedByTabId: {},
    chatFilterByEpicId: {},
    chatArchiveVisibilityByEpicId: {},
    chatSortByEpicId: {},
    artifactSortByEpicId: {},
  });
  useBrowserPanelStore.setState({ preferences: {} });
  usePrPresenceStore.setState({ hasItemsByScopeKey: {} });
  useCommandPaletteStore.setState({ recentIds: [], pinnedIds: [] });
  forgetAllChatGreetings();
  forgetCourierDetailedViews();
  useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
  useWorktreesSettingsViewStore.setState({ searchText: "" });
  // Of the settings, only these name the person; none follows the account.
  useSettingsStore.setState(({ defaultSelection }) => ({
    worktreeBranchPrefix:
      useSettingsStore.getInitialState().worktreeBranchPrefix,
    browserDevOrigins: [],
    defaultSelection: { ...defaultSelection, profileId: null },
  }));
}

/**
 * What the app's own bridges remove when they see a sign-in end (they see none
 * that ended while no page of the app was open), and what this browser keeps
 * about that person's computers, which is not stored by person.
 */
function removeStoredValuesOf(userId: string): void {
  localStorage.removeItem(LAST_COMPUTER_KEY);
  localStorage.removeItem(HOST_HELLO_KEY);
  localStorage.removeItem(RETURNING_BOX_KEY);
  localStorage.removeItem(shownAlertsKey(userId));
  localStorage.removeItem(landingTerminalsKey(userId));
  localStorage.removeItem(appLocalNotificationsKey(userId));
  clearAppLocalDisplayReceipts(userId);
  clearAppLocalCompletionReceipts(userId);
  forgetAccountPreferenceBuckets({ accountId: userId, legacyEmail: null });
  forgetKeptLocal(userId);
  useVerifiedProfileCacheStore.getState().forget(userId);
  forgetWhatNamesThem();
  localStorage.removeItem(DELETED_EPIC_NOTIFICATION_STORAGE_KEY);
  const prefixes = [
    // One for each computer, provider and profile.
    LEDGER_KEY_PREFIX,
    readingPositionKeyPrefix(userId),
    // One for each browser tab.
    settingsEnvironmentPickKey(userId, ""),
    // One for each computer.
    worktreeActivityCacheKey(""),
    worktreeListingCacheKey(""),
  ];
  for (const key of Object.keys(localStorage)) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) {
      localStorage.removeItem(key);
    }
  }
}

/**
 * Removes what the website keeps in this browser for a person whose sign-in
 * ended. Their unsent drafts stay. Safe to repeat. Rejects when their open tabs
 * could not be removed; the caller then keeps the note that names them.
 */
async function removeAppDataOf(userId: string): Promise<void> {
  removeStoredValuesOf(userId);
  await Promise.all([
    releaseChatDrafts(userId),
    deleteAccountRows(userId),
    // Theirs alone: the next person's start may be filling its own.
    viewReplicaStore.evict({ kind: "account-refused", accountId: userId }),
    clearAllSkeletonsForResume(),
    clearTranscriptImageBytesFor(userId),
    clearChatPartCache(browserChatPartCacheStorage()),
  ]);
}

async function removeAppDataAndNoteOf(
  userId: string,
  tokenStore: ITokenStore,
): Promise<void> {
  await removeAppDataOf(userId);
  // Signed in again meanwhile, in any tab: the browser holds their data again.
  if ((await tokenStore.get())?.user.id === userId) return;
  if (localStorage.getItem(APP_DATA_PERSON_KEY) === userId) {
    localStorage.removeItem(APP_DATA_PERSON_KEY);
  }
}

/**
 * The clean-up before a signed-out page leaves: for the person this tab saw
 * leave, and for the one an earlier page left a note about. It takes at most a
 * second of the person's time; the note has the next start finish the rest.
 */
export async function cleanUpAfterSignOut(
  tokenStore: ITokenStore,
): Promise<void> {
  // Not only for the people below: another tab's clean-up may already have
  // removed the note that named them.
  removeWebConnectorAttempts(null);
  const people = new Set(
    [
      useAuthStore.getState().namedRetirementAccountId,
      localStorage.getItem(APP_DATA_PERSON_KEY),
    ].filter((userId) => userId !== null),
  );
  const cleanUp = Promise.all(
    [...people].map((userId) => removeAppDataAndNoteOf(userId, tokenStore)),
  ).catch(reportFailure);
  await Promise.race([
    cleanUp,
    new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT_MS)),
  ]);
}

/**
 * Leaves the note that this browser holds app data of `userId`, who is signed
 * in. A sign-out while no page of the app is open is cleaned up by it: at the
 * next start, or here when somebody else signs in first. The note goes straight
 * from one person to the next, so closing the tab midway loses nothing.
 */
export async function noteAppDataPerson(
  userId: string,
  tokenStore: ITokenStore,
): Promise<void> {
  const note = async (): Promise<void> => {
    // A call that comes late, for someone no longer signed in, must not clean
    // up after the person who is.
    const current = await tokenStore.get();
    if (current !== null && current.user.id !== userId) return;
    const noted = localStorage.getItem(APP_DATA_PERSON_KEY);
    if (noted !== null && noted !== userId) await removeAppDataOf(noted);
    localStorage.setItem(APP_DATA_PERSON_KEY, userId);
  };
  // One at a time across tabs: each reads the note the one before it wrote.
  const browser: { readonly locks?: LockManager } = navigator;
  const noting =
    browser.locks === undefined
      ? note()
      : browser.locks.request("traycer-web-app-data-person", note);
  await noting.catch(reportFailure);
}

function reportFailure(error: unknown): void {
  appLogger.warn("[auth] app data of a signed-out person was not removed", {
    error: describeLogError(error),
  });
}
