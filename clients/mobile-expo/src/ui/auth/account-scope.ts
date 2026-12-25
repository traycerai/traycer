import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { clearAppLocalCompletionReceipts } from "@/lib/notifications/app-local-completion-receipts";
import { clearAppLocalDisplayReceipts } from "@/lib/notifications/app-local-display-receipts";
import { closeAllNewChatPrestarts } from "@/lib/epics/new-chat-prestart";
import { appLocalNotificationsKey } from "@/lib/persist";
import {
  clearAndResetPersistedStore,
  retargetPersistedStore,
} from "@/lib/persist/zustand-persist-lifecycle";
import { queryClient } from "@/lib/query-client";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const listeners = new Set<() => void>();

/**
 * Runs `forget` whenever an account leaves this phone: it signed out, or
 * another took its place. For what `SignedIn.signal` does not end, such as
 * files in the cache folder. A sign-in that only expired does not run it.
 */
export function onAccountLeft(forget: () => void): void {
  listeners.add(forget);
}

const retirements = new Set<(userId: string) => void>();

/**
 * Runs `forget` when an account signs out of this phone, also one whose stored
 * sign-in never opened in this run. For what is saved under the account's id.
 */
export function onAccountRetired(forget: (userId: string) => void): void {
  retirements.add(forget);
}

function leave(): void {
  processReleasedHosts.forgetAll();
  closeAllNewChatPrestarts();
  useAgentActivityStore.getState().reset();
  useStagedSandboxStore.getState().clearAll();
  useProvidersFocusStore.getState().clearFocusHarnessId();
  useProvidersFocusStore.getState().clearFocusTab();
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
  );
  useWatchHostStore.getState().setScopedHostId(null);
  resetSandboxesPage();
  // Its keys name a computer and not who asked.
  queryClient.clear();
  for (const forget of listeners) forget();
}

let held: string | null = null;
let retired: string | null = null;

function openNotices(userId: string): void {
  retargetPersistedStore({
    store: useAppLocalNotificationsStore,
    name: appLocalNotificationsKey(userId),
    legacyName: null,
  });
}

/** Call it before the account's first screen, which reads what was saved. */
export function enterAccount(userId: string): void {
  retired = null;
  if (userId === held) return;
  if (held !== null) leave();
  held = userId;
  openNotices(userId);
}

/** Deletes what this phone holds for an account that signed out, once. */
export function retireAccount(userId: string): void {
  if (userId === retired) return;
  retired = userId;
  leave();
  clearAppLocalDisplayReceipts(userId);
  clearAppLocalCompletionReceipts(userId);
  if (userId !== held) openNotices(userId);
  held = null;
  clearAndResetPersistedStore({
    store: useAppLocalNotificationsStore,
    anonymousName: appLocalNotificationsKey(null),
  });
  useAppLocalNotificationsStore.getState().deactivateIdentity();
  useAppLocalNotificationsStore.persist.clearStorage();
  for (const forget of retirements) forget(userId);
}
