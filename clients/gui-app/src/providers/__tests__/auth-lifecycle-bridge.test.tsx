import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import {
  markInitialChatLanded,
  useInitialChatLanded,
} from "@/lib/epics/landed-initial-chats";
import {
  clearNewTaskBots,
  isNewTaskBotPending,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { webConnectorAttemptsKey } from "@traycer-clients/shared/auth/web-session/connector-attempts";
import { shownAlertsKey } from "@traycer-clients/shared/notifications/shown-alerts";
import { setWebApp } from "@/lib/mobile-app";
import { INERT_ARTIFACT_RECORDS } from "@/stores/epics/open-epic/test-support/root-state-port-fixture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { createStore } from "zustand";

import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";

import { useConnectorLinkStore } from "@/stores/settings/connector-link-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  useLandingReturnedSandbox,
  useNewConversationReturnedSandbox,
} from "@/hooks/sandboxes/use-returned-sandbox-stage";
import {
  recoverPendingSandboxSendsAfterTaskLoss,
  returnPendingSandboxSendOnItsSandbox,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  requestSandboxPage,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  requestSandboxesPageConfiguration,
  useSandboxesPageStore,
} from "@/stores/sandboxes/sandboxes-page-store";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/** Chat sessions are keyed by (epic, chat, host); sign-out / user-switch
 *  teardown is host-agnostic, so one host id serves every fixture here. */
const CHAT_HOST_ID = "host-1";

function chatScope(userId: string): string {
  return `test-chat-scope:${userId}`;
}

function fakeOpenEpicHandle(id: string): OpenEpicStoreHandle & {
  disposeCount: number;
} {
  const h = {
    epicId: id,
    userId: null,
    hostId: "test-host",
    // A production handle has no `doc` / `awareness`: the replica lives on
    // the worker thread and a `Y.Doc` cannot cross a structured clone.
    projection: {
      accept: () => null,
      apply: () => {},
      reject: () => {},
    },
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
    store: {
      // The registry's eligibility key reads all three work fields plus the
      // transport; `as never` hides an omission, and an absent `isDirty`
      // would read as clean by accident rather than by the fixture saying so.
      getState: () =>
        ({
          isDirty: false,
          unsyncedQueueSize: 0,
          writeCommands: [],
          hostTransportStatus: "open",
          snapshotMeta: null,
          chatRecordListAnswerSequence: createStore<number>(() => 0),
        }) as never,
      subscribe: () => () => undefined,
    } as never,
    dispose: () => {
      h.disposeCount += 1;
    },
    detachTransport: () => undefined,
    requestFreshSnapshot: () => undefined,
    wakeTransport: () => undefined,
    isClean: () => true,
    hotArtifactRoomIdsForTests: () => [],
    ...INERT_ARTIFACT_RECORDS,
    disposeCount: 0,
  };
  return h;
}

function fakeChatHandle(
  epicId: string,
  chatId: string,
  userId: string | null,
): {
  readonly handle: ChatSessionStoreHandle;
  readonly closeCount: () => number;
} {
  const calls = { close: 0 };
  return {
    handle: createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-a",
      epicId,
      chatId,
      userId,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => {
          calls.close += 1;
        },
      }),
    }),
    closeCount: () => calls.close,
  };
}

function resetAuth(
  status: "signed-out" | "signing-in" | "signed-in",
  email: string | null,
  userId: string | null,
): void {
  if (status === "signed-in" && email !== null && userId !== null) {
    useAuthStore.setState({
      status,
      profile: { userId, userName: email, email },
      contextMetadata: { userId, username: email },
      signedOutCause: null,
      namedRetirementAccountId: null,
    });
    return;
  }
  if (status === "signed-out") {
    // The launch default: signed out, naming no account. A case starts from it
    // whatever the case before it did.
    useAuthStore.getState().setSignedOutUnclassified();
    return;
  }
  useAuthStore.setState({ status, profile: null, contextMetadata: null });
}

/**
 * A sign-out retires only the account it names; a signed-out status with no
 * name is held and retires nothing. `setSignedOut` names the profile's account.
 */
function signOut(): void {
  useAuthStore.getState().setSignedOut();
}

describe("<EpicSessionLifecycleBridge />", () => {
  beforeEach(() => {
    resetAuth("signed-in", "alice@example.com", "user-alice");
    __getOpenEpicRegistryForTests().disposeAll();
    __getChatSessionRegistryForTests().disposeAll();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    __getChatSessionRegistryForTests().disposeAll();
    resetAuth("signed-out", null, null);
    // Module-level stores: without this a leaked pick or an open dialog would
    // travel between the cases below and the assertions would stop meaning
    // anything. The watch pick PERSISTS, so it needs both halves and in this order: the store
    // first, then the storage the persist middleware just rewrote. Two cases
    // below set it and rely on the bridge's own transition to clear it - a
    // case that fails or exits before that transition would otherwise hand the
    // next one a pick, and the sign-out assertions would pass on a leak.
    useWatchHostStore.setState({ scopedHostId: null });
    window.localStorage.clear();
    useAddHostDialogStore.getState().closeDialog();
    useSettingsHostScopeStore.setState({ providerRequest: null });

    useConnectorLinkStore.getState().clear();
    useOnePlanMoveStore.getState().close();
    useMoveProgressDialogStore.getState().closeDialog();
    useMoveSheetStore.getState().closeSheet();
    useTaskMoveDialogStore.getState().reset();
  });

  it("clears every live Epic and chat session on sign-out", () => {
    const epicRegistry = __getOpenEpicRegistryForTests();
    const chatRegistry = __getChatSessionRegistryForTests();
    const h1 = fakeOpenEpicHandle("e1");
    const h2 = fakeOpenEpicHandle("e2");
    const c1 = fakeChatHandle("e1", "c1", "alice@example.com");
    const c2 = fakeChatHandle("e2", "c2", "alice@example.com");
    epicRegistry.acquire("e1", () => h1);
    epicRegistry.acquire("e2", () => h2);
    chatRegistry.acquire(
      {
        epicId: "e1",
        chatId: "c1",
        hostId: CHAT_HOST_ID,
        scopeKey: chatScope("alice@example.com"),
      },
      () => c1.handle,
    );
    chatRegistry.acquire(
      {
        epicId: "e2",
        chatId: "c2",
        hostId: CHAT_HOST_ID,
        scopeKey: chatScope("alice@example.com"),
      },
      () => c2.handle,
    );
    expect(epicRegistry.size()).toBe(2);
    expect(chatRegistry.size()).toBe(2);

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    // Flip to signed-out.
    act(() => {
      signOut();
    });

    expect(epicRegistry.size()).toBe(0);
    expect(chatRegistry.size()).toBe(0);
    expect(h1.disposeCount).toBe(1);
    expect(h2.disposeCount).toBe(1);
    expect(c1.closeCount()).toBe(1);
    expect(c2.closeCount()).toBe(1);
  });

  it("clears live sessions on user-switch and lets the next user reacquire fresh chat state", () => {
    const epicRegistry = __getOpenEpicRegistryForTests();
    const chatRegistry = __getChatSessionRegistryForTests();
    const h1 = fakeOpenEpicHandle("e1");
    const c1 = fakeChatHandle("e1", "c1", "alice@example.com");
    epicRegistry.acquire("e1", () => h1);
    chatRegistry.acquire(
      {
        epicId: "e1",
        chatId: "c1",
        hostId: CHAT_HOST_ID,
        scopeKey: chatScope("alice@example.com"),
      },
      () => c1.handle,
    );

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    // Flip to a different signed-in identity.
    act(() => {
      resetAuth("signed-in", "alice@example.com", "user-bob");
    });

    expect(epicRegistry.size()).toBe(0);
    expect(chatRegistry.size()).toBe(0);
    expect(h1.disposeCount).toBe(1);
    expect(c1.closeCount()).toBe(1);

    const c2 = fakeChatHandle("e1", "c1", "bob@example.com");
    const nextChat = chatRegistry.acquire(
      {
        epicId: "e1",
        chatId: "c1",
        hostId: CHAT_HOST_ID,
        scopeKey: chatScope("bob@example.com"),
      },
      () => c2.handle,
    );

    expect(nextChat).toBe(c2.handle);
    expect(nextChat).not.toBe(c1.handle);
    expect(nextChat.userId).toBe("bob@example.com");
    expect(chatRegistry.size()).toBe(1);
    expect(c2.closeCount()).toBe(0);
  });

  it("drops the shared watch-host pick on user-switch", () => {
    // Same account-owned rule as the Settings scope, and this one PERSISTS -
    // left standing it survives the restart into the next sign-in and opens
    // both watching surfaces on a host the new account has never seen.
    useWatchHostStore.getState().setScopedHostId("host-owned-by-alice");

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(useWatchHostStore.getState().scopedHostId).toBeNull();
  });

  it("drops every staged sandbox on user-switch", () => {
    // Left standing, the next account would send into the outgoing
    // account's team, or resubmit its create key.
    useStagedSandboxStore.getState().stage("composer:w1", {
      kind: "existing",
      hostId: "host-owned-by-alice",
      sandboxId: "sbx-alice",
      name: "alice-box",
      configuration: { kind: "team", teamId: "team-alice", teamName: "Acme" },
      verb: "resume",
    });

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(useStagedSandboxStore.getState().bySurface).toEqual({});
  });

  describe("an account's accepted sandbox create across a switch", () => {
    const SEND_ID = "send-alice";
    const PENDING = pendingSendSurfaceKey(SEND_ID);
    const NEW_TARGET: StagedSandboxTarget = {
      kind: "new",
      configuration: { kind: "personal" },
      name: "build-box",
      wakeString: null,
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: null,
      },
    };
    const locks = Object.getOwnPropertyDescriptor(navigator, "locks");

    /** Alice's send, its create accepted by the server and not yet answered. */
    function acceptedCreate(): void {
      usePendingSandboxSendStore
        .getState()
        .add(pendingSend({ id: SEND_ID, userId: "user-alice" }));
      const staged = useStagedSandboxStore.getState();
      staged.stage(PENDING, NEW_TARGET);
      staged.report(PENDING, {
        phase: "creating",
        clientRequestId: "accepted-create",
      });
    }

    function switchTo(email: string, userId: string): void {
      act(() => resetAuth("signed-in", email, userId));
    }

    beforeEach(() => {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: (
            _name: string,
            _options: LockOptions,
            callback: () => Promise<void>,
          ) => callback(),
        },
      });
    });

    afterEach(() => {
      if (locks === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", locks);
      usePendingSandboxSendStore.setState({ sends: {} });
      useStagedSandboxStore.setState({ bySurface: {} });
      useNewConversationModalStore.getState().resetForTests();
    });

    it("keeps the send's stage and create key, through a reload, for its own account to take up again", async () => {
      acceptedCreate();
      const owner = holdPendingSandboxSendOwnership(SEND_ID);
      try {
        expect(await owner.ready).toBe(true);
        render(
          <EpicSessionLifecycleBridge>
            <div />
          </EpicSessionLifecycleBridge>,
        );

        switchTo("bob@example.com", "user-bob");
        switchTo("alice@example.com", "user-alice");
        // A reload: the window's memory is gone, storage is read back.
        const storage = window.localStorage;
        const saved = Array.from({ length: storage.length }, (_, index) => {
          const key = storage.key(index) ?? "";
          return [key, storage.getItem(key) ?? ""] as const;
        });
        useStagedSandboxStore.setState({ bySurface: {} });
        storage.clear();
        for (const [key, value] of saved) storage.setItem(key, value);
        await useStagedSandboxStore.persist.rehydrate();

        expect(readStagedSandbox(PENDING)).toMatchObject({
          phase: "creating",
          target: NEW_TARGET,
          clientRequestId: "accepted-create",
        });
        expect(returnPendingSandboxSendOnItsSandbox(SEND_ID).kind).toBe("task");
        expect(
          useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
            ?.returnedSandbox,
        ).toMatchObject({
          target: NEW_TARGET,
          clientRequestId: "accepted-create",
        });
      } finally {
        owner.release();
      }
    });

    it("gives the next account nothing of it to see, stage, retry or take back", async () => {
      acceptedCreate();
      useStagedSandboxStore.getState().stage("composer:w1", NEW_TARGET);
      render(
        <EpicSessionLifecycleBridge>
          <div />
        </EpicSessionLifecycleBridge>,
      );

      switchTo("bob@example.com", "user-bob");
      const kept = readStagedSandbox(PENDING);
      renderHook(() => {
        useNewConversationReturnedSandbox("epic-1", null);
        useLandingReturnedSandbox("composer:w1", null, true);
      });
      const asBob = await useStagedSandboxStore
        .getState()
        .requestRetry(PENDING, "user-bob", "retry-creation");
      const asAlice = await useStagedSandboxStore
        .getState()
        .requestRetry(PENDING, "user-alice", "retry-creation");
      recoverPendingSandboxSendsAfterTaskLoss(["epic-1"], "user-bob");
      recoverPendingSandboxSendsAfterTaskLoss(["epic-1"], "user-alice");

      expect(Object.keys(useStagedSandboxStore.getState().bySurface)).toEqual([
        PENDING,
      ]);
      expect(readStagedSandbox(PENDING)).toBe(kept);
      expect(kept).toMatchObject({ clientRequestId: "accepted-create" });
      expect(readStagedSandbox(newConversationSurfaceKey("epic-1"))).toBeNull();
      expect(asBob).toBeNull();
      expect(asAlice).toBeNull();
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toBeUndefined();
      expect(
        usePendingSandboxSendStore.getState().sends[SEND_ID],
      ).toMatchObject({ userId: "user-alice", delivery: null });
    });
  });

  it("keeps an undelivered message waiting on a sandbox for its own account on user-switch, and drops a delivered one's ready line", () => {
    // Undelivered, the send is the message's only copy: it stays, for its
    // own account's driver alone, which gives it back on that account's next
    // sign-in. Delivered, only its ready line is left, and that goes.
    const settings = {
      ultracode: false,
      harnessId: "codex",
      model: "gpt-6.1-sol",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    } as const;
    usePendingSandboxSendStore.getState().add({
      id: "send-alice-delivered",
      userId: "user-alice",
      epicId: "epic-alice",
      request: { kind: "chat", parentId: null, placement: null },
      content: { type: "doc", content: [] },
      text: "already sent",
      settings,
      createdAt: 900,
      epicConfirmed: true,
      delivery: {
        chatId: "chat-alice",
        hostId: "host-sbx",
        sandboxId: "sbx-alice",
        readySeconds: 24,
      },
    });
    usePendingSandboxSendStore.getState().add({
      id: "send-alice",
      userId: "user-alice",
      epicId: "epic-alice",
      request: { kind: "chat", parentId: null, placement: null },
      content: { type: "doc", content: [] },
      text: "fix the login bug",
      settings: {
        ultracode: false,
        harnessId: "codex",
        model: "gpt-6.1-sol",
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      createdAt: 1_000,
      epicConfirmed: true,
      delivery: null,
    });

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
      "send-alice",
    ]);
    expect(
      usePendingSandboxSendStore.getState().sends["send-alice"],
    ).toMatchObject({ userId: "user-alice", text: "fix the login bug" });
  });

  it("drops a terminal a sandbox row asked the landing panel for on user-switch", () => {
    useLandingPanelStore
      .getState()
      .requestTerminal("landing:window-alice", "host-owned-by-alice");

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(useLandingPanelStore.getState().terminalRequest).toBeNull();
  });

  it.each([
    {
      leaving: "user-switch",
      leave: () => resetAuth("signed-in", "bob@example.com", "user-bob"),
    },
    { leaving: "sign-out", leave: signOut },
  ])(
    "drops a sandbox's page request and resets the Sandboxes page on $leaving",
    ({ leave }) => {
      requestSandboxPage("sbx-alice", null);
      requestSandboxesPageConfiguration({ kind: "team", teamId: "team-alice" });

      render(
        <EpicSessionLifecycleBridge>
          <div />
        </EpicSessionLifecycleBridge>,
      );

      act(() => {
        leave();
      });

      expect(useSandboxPageRequestStore.getState().request).toBeNull();
      expect(
        useSandboxesPageStore.getState().requestedConfiguration,
      ).toBeNull();
    },
  );

  it("drops the landed-create markers on user-switch, so a chat tile waits for its record again", () => {
    markInitialChatLanded("host-1", "epic-landed", "chat-landed");
    noteNewTaskBot("host-1", "epic-landed", "chat-landed");
    const marker = renderHook(() =>
      useInitialChatLanded("host-1", "epic-landed", "chat-landed"),
    );
    expect(marker.result.current).toBe(true);
    expect(isNewTaskBotPending("host-1", "epic-landed", "chat-landed")).toBe(
      true,
    );

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );
    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(marker.result.current).toBe(false);
    expect(isNewTaskBotPending("host-1", "epic-landed", "chat-landed")).toBe(
      false,
    );
    expect(
      renderHook(() => useChatPowers("chat-landed", "host-1")).result.current,
    ).toBe("unknown");
    clearNewTaskBots();
  });

  it("stops a Settings follow started under the outgoing account from writing the next account's pick", () => {
    const pick = useSettingsEnvironmentPickStore.getState();
    pick.setPick({ kind: "personal" });
    const aliceFollow = pick.startFollow();

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(aliceFollow, { kind: "team", environmentId: "env-alice" });
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("refuses a Settings follow from the outgoing account the moment the account changes, before any effect runs", () => {
    const pick = useSettingsEnvironmentPickStore.getState();
    pick.setPick({ kind: "personal" });
    const aliceFollow = pick.startFollow();
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    // The answer lands in the same synchronous turn as the switch, ahead of
    // every effect the switch schedules.
    resetAuth("signed-in", "bob@example.com", "user-bob");
    useSettingsEnvironmentPickStore
      .getState()
      .followPick(aliceFollow, { kind: "team", environmentId: "env-alice" });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("drops the shared watch-host pick on sign-out", () => {
    useWatchHostStore.getState().setScopedHostId("host-owned-by-alice");

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      signOut();
    });

    expect(useWatchHostStore.getState().scopedHostId).toBeNull();
  });

  it("closes the Add-host dialog and drops its fleet snapshot on user-switch", () => {
    // The dialog store is module-level and carries more than `open`:
    // `knownHostIds` is the snapshot its arrival watcher diffs against to
    // decide which machine is NEW. Reset only the scope and account B mounts
    // Settings into A's open dialog holding A's fleet — so a host B already
    // owns is absent from that snapshot and gets announced as the machine that
    // just connected.
    useAddHostDialogStore.getState().openDialog(["host-owned-by-alice"]);

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(useAddHostDialogStore.getState().open).toBe(false);
    expect(useAddHostDialogStore.getState().knownHostIds).toEqual([]);
  });

  it.each([
    {
      name: "user-switch",
      leave: (): void => {
        resetAuth("signed-in", "bob@example.com", "user-bob");
      },
    },
    { name: "sign-out", leave: signOut },
  ])(
    "closes the move review, the move sheet and the move's progress dialog on $name",
    ({ leave }) => {
      // Both name the outgoing account's computer and move: left standing,
      // the next account reads "Moving Studio to Acme", possibly Done.
      useOnePlanMoveStore.getState().open({
        hostId: "host-alice",
        from: "personal",
        to: { kind: "team", teamId: "team-acme" },
      });
      useMoveProgressDialogStore.getState().openDialog({
        hostId: "host-alice",
        hostName: "Studio",
        planId: "plan-alice",
        commitGeneration: 4,
        destinationLabel: "Acme",
        destinationKind: "team",
      });

      useMoveSheetStore
        .getState()
        .openSheet({ hostId: "host-alice", hostName: "Studio" });

      render(
        <EpicSessionLifecycleBridge>
          <div />
        </EpicSessionLifecycleBridge>,
      );

      act(leave);

      expect(useMoveSheetStore.getState().target).toBeNull();
      expect(useOnePlanMoveStore.getState().request).toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
    },
  );

  it("leaves the move dialogs open when the identity has not changed", () => {
    useOnePlanMoveStore.getState().open({
      hostId: "host-alice",
      from: "personal",
      to: null,
    });
    useMoveProgressDialogStore.getState().openDialog({
      hostId: "host-alice",
      hostName: "Studio",
    });

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "user-alice");
    });

    expect(useOnePlanMoveStore.getState().request).not.toBeNull();
    expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
  });

  it("clears task move dialog and draft state when identity is torn down", () => {
    useTaskMoveDialogStore.getState().openOverview({
      taskId: "task-1",
      taskTitle: "Task",
      environmentId: "env-acme",
      teamName: "Acme",
    });
    useTaskMoveDialogStore.getState().setDraftChoices("task-1\nenv-acme", {
      targetHostId: "host-a",
      offline: {},
      privateTicked: new Set(["chat-private"]),
    });
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );
    act(signOut);
    expect(useTaskMoveDialogStore.getState().target).toBeNull();
    expect(useTaskMoveDialogStore.getState().draftsByKey.size).toBe(0);
  });

  it("closes the Add-host dialog on sign-out", () => {
    useAddHostDialogStore.getState().openDialog(["host-owned-by-alice"]);

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    act(() => {
      signOut();
    });

    expect(useAddHostDialogStore.getState().open).toBe(false);
  });

  it.each([
    { change: "sign-out", act: signOut },
    {
      change: "user-switch",
      act: () => resetAuth("signed-in", "bob@example.com", "user-bob"),
    },
  ])("drops a connector link that arrived, on $change", (given) => {
    useConnectorLinkStore
      .getState()
      .arrive({ catalogueId: "gitlab", environmentId: "env-alice" });
    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );
    expect(useConnectorLinkStore.getState().link).not.toBeNull();

    act(given.act);

    expect(useConnectorLinkStore.getState().link).toBeNull();
  });

  it("drops a pending Providers deep-link intent on user-switch", () => {
    render(
      <EpicSessionLifecycleBridge>
        <SettingsEnvironmentPickPersistLifecycleBridge />
      </EpicSessionLifecycleBridge>,
    );
    armSettingsOpenIntent({
      section: "providers",
      draft: null,
      tab: null,
      resetToGeneral: false,
      hostId: "host-owned-by-alice",
      provider: {
        harnessId: "claude",
        profileId: "profile-alice",
        startSignIn: true,
      },
    });

    act(() => {
      resetAuth("signed-in", "bob@example.com", "user-bob");
    });

    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  it("leaves a pending Providers deep-link alone when the identity has not changed", () => {
    // The counterweight. A deep link is armed by a click and consumed on the
    // next Providers mount, so a bridge that cleared it on every render would
    // break the feature outright while still passing the case above.
    render(
      <EpicSessionLifecycleBridge>
        <SettingsEnvironmentPickPersistLifecycleBridge />
      </EpicSessionLifecycleBridge>,
    );
    armSettingsOpenIntent({
      section: "providers",
      draft: null,
      tab: null,
      resetToGeneral: false,
      hostId: "host-a",
      provider: {
        harnessId: "claude",
        profileId: "profile-a",
        startSignIn: true,
      },
    });

    expect(useSettingsHostScopeStore.getState().providerRequest?.hostId).toBe(
      "host-a",
    );
    expect(
      useSettingsHostScopeStore.getState().providerRequest?.startSignIn,
    ).toBe(true);
  });

  it("leaves an open Add-host dialog alone when the identity has not changed", () => {
    // The counterweight: without it, a bridge that closed the dialog on every
    // render would satisfy both cases above while making the dialog impossible
    // to keep open.
    useAddHostDialogStore.getState().openDialog(["host-a"]);

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    expect(useAddHostDialogStore.getState().open).toBe(true);
    expect(useAddHostDialogStore.getState().knownHostIds).toEqual(["host-a"]);
  });

  it("does not clear sessions on the initial mount when already signed-in", () => {
    const epicRegistry = __getOpenEpicRegistryForTests();
    const chatRegistry = __getChatSessionRegistryForTests();
    const h1 = fakeOpenEpicHandle("e1");
    const c1 = fakeChatHandle("e1", "c1", "alice@example.com");
    epicRegistry.acquire("e1", () => h1);
    chatRegistry.acquire(
      {
        epicId: "e1",
        chatId: "c1",
        hostId: CHAT_HOST_ID,
        scopeKey: chatScope("alice@example.com"),
      },
      () => c1.handle,
    );

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );

    // Mounting the bridge while already signed-in is a hydration, not a
    // transition - existing sessions must stay alive.
    expect(epicRegistry.size()).toBe(1);
    expect(chatRegistry.size()).toBe(1);
    expect(h1.disposeCount).toBe(0);
    expect(c1.closeCount()).toBe(0);
  });
});

describe("<EpicSessionLifecycleBridge /> on a sign-out in a web page", () => {
  const attempts = webConnectorAttemptsKey("user-alice", "family-1");
  const alerts = shownAlertsKey("user-alice");

  afterEach(() => {
    cleanup();
    setWebApp(false);
    resetAuth("signed-out", null, null);
    sessionStorage.clear();
    localStorage.clear();
  });

  // The website with a sign-in page cleans up on the way there as well. A copy
  // without one has only this.
  it.each([
    { webApp: true, kept: null },
    { webApp: false, kept: "1" },
  ])(
    "keeps the connect attempts and shown alerts only off the website ($webApp)",
    ({ webApp, kept }) => {
      setWebApp(webApp);
      resetAuth("signed-in", "alice@example.com", "user-alice");
      sessionStorage.setItem(attempts, "1");
      localStorage.setItem(alerts, "1");
      render(
        <EpicSessionLifecycleBridge>
          <div />
        </EpicSessionLifecycleBridge>,
      );

      act(signOut);

      expect(sessionStorage.getItem(attempts)).toBe(kept);
      expect(localStorage.getItem(alerts)).toBe(kept);
    },
  );
});
