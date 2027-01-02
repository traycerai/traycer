// @vitest-environment jsdom
/**
 * The website's clean-up for a person whose sign-in ended while no page of the
 * app was open, at the next person's start.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { writeLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { HOST_HELLO_KEY } from "@/lib/host/kept-host-hello";
import { RETURNING_BOX_KEY } from "@/lib/composer/returning-box";
import { APP_DATA_PERSON_KEY } from "@traycer-clients/shared/auth/web-session/app-data-person";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ViewReplicaAddress } from "@traycer-clients/shared/view-replica/identity";
import { persistWorktreeListingSnapshot } from "@/components/settings/panels/worktrees-enrichment-persistence";
import { noteAppDataPerson } from "@/lib/auth/web-sign-out-cleanup";
import { DELETED_EPIC_NOTIFICATION_STORAGE_KEY } from "@/lib/epics/deleted-epic-events";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { worktreeActivityCacheKey } from "@/lib/persist";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  rateLimitAccountLedgerKey,
  recordManualRateLimitRetry,
} from "@/lib/rate-limits/rate-limit-read-ledger";
import {
  historyReplicaAddress,
  historyReplicaService,
} from "@/lib/view-replica/history-replica";
import {
  HOST,
  historyPage,
  taskLight,
} from "@/lib/view-replica/__tests__/replica-fixtures";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useBrowserPanelStore } from "@/stores/epics/browser-panel-store";
import { useGitPanelStore } from "@/stores/epics/git-panel-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePrPresenceStore } from "@/stores/epics/pr-presence-store";
import { useFileTreeStore } from "@/stores/file-tree/file-tree-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useProviderLoginTerminalsStore } from "@/stores/providers/provider-login-terminals";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import { useHostUpdateBannerStore } from "@/stores/settings/host-update-banner-store";
import { useProvidersWorkspaceSelectionStore } from "@/stores/settings/providers-workspace-selection-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useWorktreesSettingsViewStore } from "@/stores/settings/worktrees-settings-view-store";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useSetupTerminalsStore } from "@/stores/worktree/setup-terminals";

const EARLIER = "user-earlier";
const NEXT = "user-next";
const LATER = "user-later";

const tokenStore = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://localhost:5005",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: false,
  traycerCli: undefined,
}).tokenStore;

async function signedIn(userId: string): Promise<void> {
  await tokenStore.signIn(
    { token: `${userId}-token`, refreshToken: `${userId}-refresh` },
    { id: userId, email: `${userId}@example.invalid`, name: userId },
  );
}

function addressFor(accountId: string): ViewReplicaAddress {
  const address = historyReplicaAddress(
    accountId,
    HOST,
    LIST_CLOUD_TASKS_REQUEST,
  );
  if (address === null) throw new Error("Expected a History address");
  return address;
}

async function cachePage(accountId: string): Promise<void> {
  await viewReplicaStore.warm(accountId);
  viewReplicaStore.write<ListTasksResponse>(
    historyReplicaService,
    addressFor(accountId),
    historyPage([taskLight(`task-of-${accountId}`, null)]),
    { observedAt: 1, sourceGeneration: 1 },
  );
}

function cachedPage(accountId: string): ListTasksResponse | null {
  return (
    viewReplicaStore.read(historyReplicaService, addressFor(accountId))?.page ??
    null
  );
}

/** A value of the person "alice" in every record that is not saved by person. */
function fillWithAlicesThings(): void {
  useAccountContextStore.setState({
    accountContext: { type: "TEAM", teamId: "alices-team" },
  });
  useBrowserPanelStore.setState({
    preferences: {
      "alices-epic": {
        showOffline: false,
        collapsed: { "alices-computer": true },
      },
    },
  });
  recordChatGreeting({
    chatId: "alices-chat",
    taskId: "alices-epic",
    script: "task",
    mode: "fixed",
    at: 1,
  });
  useCommandPaletteStore.setState({
    recentIds: ["epic:alices-epic"],
    pinnedIds: ["epic:alices-other-epic"],
  });
  setCourierDetailedView("alices-chat", true);
  localStorage.setItem(
    DELETED_EPIC_NOTIFICATION_STORAGE_KEY,
    JSON.stringify({ epicIds: ["alices-epic"] }),
  );
  useFileTreeStore.setState({
    selectedWorkspaceByEpicAndHost: {
      "alices-epic": { "alices-mac": "/home/alice/repo" },
    },
    expandedPathsByScope: { "alices-scope": ["/home/alice/repo/src"] },
  });
  useGitPanelStore.getState().toggleSection("alices-epic", "staged");
  useHostUpdateBannerStore.setState({
    landingDismissedAttemptIds: ["alices-attempt"],
  });
  useLeftPanelStore.setState({
    activePanelIdByTabId: { "alices-tab": "bots" },
  });
  usePrPresenceStore.setState({
    hasItemsByScopeKey: { "alices-epic": true },
  });
  useProviderLoginTerminalsStore.setState({
    providerBySessionKey: { "alices-mac:session": "claude-code" },
    recentKeys: ["alices-mac:session"],
  });
  useProvidersWorkspaceSelectionStore.setState({
    selectedByHostId: { "alices-mac": "/home/alice/repo" },
  });
  useSandboxShapeMemoryStore.setState({
    lastConfigurationByHost: { "alices-mac": "alices-shape" },
  });
  useSettingsStore.setState({
    worktreeBranchPrefix: "alice/",
    browserDevOrigins: ["http://alice.local:3000"],
    defaultSelection: {
      harnessId: "claude",
      modelSlug: "a-model",
      profileId: "alices-profile",
    },
  });
  useSetupTerminalsStore.setState({
    trackedBySessionKey: { "alices-mac:session": true },
    recentKeys: ["alices-mac:session"],
  });
  useSideTabStripStore.setState({
    foldedSectionKeys: ["local:alices-mac"],
  });
  recordManualRateLimitRetry(
    rateLimitAccountLedgerKey("alices-mac", "claude", null),
    Date.now(),
  );
  useWorktreesSettingsViewStore.setState({ searchText: "alice/branch" });
  writeLastComputer("alice", "alices-mac");
  localStorage.setItem(
    HOST_HELLO_KEY,
    JSON.stringify({ userId: EARLIER, hostId: "alices-mac" }),
  );
  localStorage.setItem(
    RETURNING_BOX_KEY,
    JSON.stringify([{ userId: EARLIER, hostId: "alices-mac" }]),
  );
}

let locks: FakeWebLocks;

beforeEach(async () => {
  locks = installFakeWebLocks();
  localStorage.clear();
  await signedIn(NEXT);
});

afterEach(async () => {
  vi.restoreAllMocks();
  locks.restore();
  await viewReplicaStore.evict({ kind: "identity-retired" });
});

describe("the website's note of whose app data it holds", () => {
  it("leaves the next person none of the earlier one's computers, folders or repositories", async () => {
    useWatchHostStore
      .getState()
      .selectHost({ hostId: "host-a", name: "Alices-MacBook" });
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-a", [
      {
        path: "/home/alice/repo",
        name: "alices-repo",
        repoIdentifier: null,
        hostId: "host-a",
      },
    ]);
    useImportedUnseenStore.getState().markImported("alices-epic", "claude");
    persistWorktreeListingSnapshot({
      hostId: "host-a",
      entries: [],
      now: Date.now(),
    });
    localStorage.setItem(worktreeActivityCacheKey("host-a"), "alices-branch");
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);

    await noteAppDataPerson(NEXT, tokenStore);

    // What the Usage and Resources header names.
    expect(useWatchHostStore.getState().scopedHostId).toBeNull();
    expect(useWatchHostStore.getState().scopedHostName).toBeNull();
    expect(useWorkspaceFoldersStore.getState().byHost).toEqual({});
    expect(useImportedUnseenStore.getState().unseen).toEqual({});
    const stored = Object.entries(localStorage).join("\n");
    expect(stored).not.toMatch(/[Aa]lice|worktree-(listing|activity)-cache/);
  });

  // What is not saved by person, and names the earlier one, their computers or
  // their work.
  it("leaves nothing of the earlier one in what this browser keeps for everybody", async () => {
    fillWithAlicesThings();
    const naming = () =>
      Object.entries(localStorage)
        .filter(([key, value]) => /alice/i.test(`${key} ${String(value)}`))
        .map(([key]) => key.replace("traycer-gui-app:", ""))
        .toSorted();
    expect(naming()).toEqual([
      "account-context:v1",
      "browser-panel",
      "chat-greetings",
      "command-palette",
      "courier-detailed-view",
      "deleted-epic-events:last",
      "file-tree",
      "git-panel",
      "host-update-banner",
      "left-panel",
      "pr-presence",
      "provider-login-terminals",
      "providers-workspace-selection",
      "sandbox-shape-memory",
      "settings",
      "setup-terminals",
      "side-tab-strip",
      "traycer-web-host-hello",
      "traycer-web-last-computer",
      "traycer-web-message-boxes",
      "traycer.rateLimits.manualRead.alices-mac:claude:",
      "worktrees-settings-view",
    ]);
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);

    await noteAppDataPerson(NEXT, tokenStore);

    expect(naming()).toEqual([]);
  });

  it("drops the earlier person's cached pages and nobody else's", async () => {
    await cachePage(EARLIER);
    await cachePage(NEXT);
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);

    await noteAppDataPerson(NEXT, tokenStore);

    expect(cachedPage(EARLIER)).toBeNull();
    expect(cachedPage(NEXT)).not.toBeNull();
  });

  it("is never taken away on the way from one person to the next", async () => {
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);
    const removed = vi.spyOn(Storage.prototype, "removeItem");

    await noteAppDataPerson(NEXT, tokenStore);

    expect(removed).not.toHaveBeenCalledWith(APP_DATA_PERSON_KEY);
    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(NEXT);
  });

  it("names the last of two people when the first one's clean-up is slow", async () => {
    localStorage.setItem(APP_DATA_PERSON_KEY, EARLIER);
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const evict = vi
      .spyOn(viewReplicaStore, "evict")
      .mockImplementationOnce(() => {
        started.resolve();
        return held.promise;
      });

    const first = noteAppDataPerson(NEXT, tokenStore);
    await started.promise;
    await signedIn(LATER);
    const second = noteAppDataPerson(LATER, tokenStore);
    const { pending } = await navigator.locks.query();
    held.resolve();
    expect(pending).toContainEqual(
      expect.objectContaining({ name: "traycer-web-app-data-person" }),
    );
    await Promise.all([first, second]);

    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(LATER);
    // The first person's data, then the second's: neither is forgotten.
    expect(evict.mock.calls.map(([eviction]) => eviction)).toEqual([
      { kind: "account-refused", accountId: EARLIER },
      { kind: "account-refused", accountId: NEXT },
    ]);
  });

  it("is left alone by a late call for someone no longer signed in", async () => {
    await signedIn(LATER);
    localStorage.setItem(APP_DATA_PERSON_KEY, LATER);
    await cachePage(LATER);

    await noteAppDataPerson(NEXT, tokenStore);

    expect(localStorage.getItem(APP_DATA_PERSON_KEY)).toBe(LATER);
    expect(cachedPage(LATER)).not.toBeNull();
  });
});
