import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import {
  ChatSessionRegistry,
  MAX_ACTIVE_CHAT_IDLE_DEFER_MS,
} from "@/stores/chats/session-registry";
import {
  installHostDirectoryRows,
  plainHostEntry,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { DESKTOP_RETENTION_PROFILE } from "@/stores/replica-memory/retention-profile";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityHealthForTests,
  __setHostAgentActivityStateForTests,
} from "@/stores/agent-activity-store";

const TTL_MS = 10 * 60 * 1_000;
// High enough that existing TTL-focused tests (≤2 sessions) never hit the cap.
const WARM_CAP = 8;
const SCOPE = "test-scope:user:host:transport";
const SCOPE_A = "test-scope:user:host:transport-a";
const SCOPE_B = "test-scope:user:host:transport-b";
const HOST = "host-1";
const HOST_B = "host-2";

function createHandle(epicId: string, chatId: string) {
  let closeCount = 0;
  return {
    handle: createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-a",
      epicId,
      chatId,
      userId: null,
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
          closeCount += 1;
        },
      }),
    }),
    closeCount: () => closeCount,
  };
}

describe("ChatSessionRegistry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    __resetAgentActivityStoreForTests();
    vi.useRealTimers();
  });

  it("keeps a lease-free session warm until the idle TTL elapses", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);

    // Just below the TTL: still warm (websocket open), so a switch-back reuses
    // the loaded snapshot instead of re-subscribing.
    vi.advanceTimersByTime(TTL_MS - 1);
    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);

    // Past the TTL: dropped.
    vi.advanceTimersByTime(1);
    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
  });

  it("re-acquiring before the TTL revives the session and cancels eviction", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);

    vi.advanceTimersByTime(TTL_MS / 2);
    const revived = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => createHandle("epic-1", "chat-1").handle,
    );
    expect(revived).toBe(acquired);

    // The original eviction timer must not fire after the revive.
    vi.advanceTimersByTime(TTL_MS);
    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
  });

  it("never expires a leased session, however long it stays open", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );

    vi.advanceTimersByTime(TTL_MS * 10);
    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).not.toBeNull();
  });

  // Two tiles, ONE (epic, chat), TWO hosts - which
  // is reachable in production (post-fork twins keep the source's chat id) and
  // trivially reachable in dev (`--adopt-store` copies one identity store onto
  // a second host). The pre-fix registry keyed entries on `epic:chat` only, so
  // the second `acquire` found the first host's entry, read a scope key that
  // legitimately differed (the scope carries the host), and DISPOSED a session
  // whose tile was still mounted and still holding the handle.
  it("does not dispose a live session when the same chat is opened on another host", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const onHostA = createHandle("epic-1", "chat-1");
    const onHostB = createHandle("epic-1", "chat-1");

    const handleA = registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: HOST,
        scopeKey: `${SCOPE}:${HOST}`,
      },
      () => onHostA.handle,
    );
    const handleB = registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: HOST_B,
        scopeKey: `${SCOPE}:${HOST_B}`,
      },
      () => onHostB.handle,
    );

    // Two distinct sessions, both live: the second open must not close the
    // first tile's websocket.
    expect(handleA).toBe(onHostA.handle);
    expect(handleB).toBe(onHostB.handle);
    expect(handleB).not.toBe(handleA);
    expect(onHostA.closeCount()).toBe(0);
    expect(onHostB.closeCount()).toBe(0);
    expect(registry.size()).toBe(2);

    // And each host's peek answers with ITS OWN session, never the other's.
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(handleA);
    expect(registry.peek("epic-1", "chat-1", HOST_B)).toBe(handleB);

    // Releasing one leaves the other leased and untouched: host A's tile
    // closes, host B's stays open past the idle TTL that would have expired an
    // unleased session.
    registry.releaseHandle("epic-1", "chat-1", HOST, handleA);
    vi.advanceTimersByTime(TTL_MS);
    expect(onHostA.closeCount()).toBe(1);
    expect(onHostB.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
    expect(registry.peek("epic-1", "chat-1", HOST_B)).toBe(handleB);
  });

  // The other half of the same rule: within ONE host the old semantics are
  // unchanged - a same-scope re-acquire still dedups onto the live session,
  // and a genuine scope change (user / transport / owner-identity) still
  // rebuilds it in place.
  it("still dedups and still rebuilds on scope change within one host", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const original = createHandle("epic-1", "chat-1");
    const rebuilt = createHandle("epic-1", "chat-1");

    const first = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      () => original.handle,
    );
    const deduped = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      () => createHandle("epic-1", "chat-1").handle,
    );
    expect(deduped).toBe(first);
    expect(original.closeCount()).toBe(0);

    const replacement = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_B },
      () => rebuilt.handle,
    );
    expect(replacement).toBe(rebuilt.handle);
    expect(original.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(replacement);
  });

  it("reuses a same-scope session without recreating the stream client", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const createFirst = vi.fn(() => owned.handle);
    const createReplacement = vi.fn(
      () => createHandle("epic-1", "chat-1").handle,
    );

    const first = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      createFirst,
    );
    const second = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      createReplacement,
    );

    expect(second).toBe(first);
    expect(createFirst).toHaveBeenCalledTimes(1);
    expect(createReplacement).not.toHaveBeenCalled();
    expect(owned.closeCount()).toBe(0);
  });

  it("recreates a session on scope change and ignores stale releases", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const oldTransport = createHandle("epic-1", "chat-1");
    const newTransport = createHandle("epic-1", "chat-1");

    const firstLease = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      () => oldTransport.handle,
    );
    const secondLease = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_A },
      () => createHandle("epic-1", "chat-1").handle,
    );
    const replacement = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE_B },
      () => newTransport.handle,
    );

    expect(secondLease).toBe(firstLease);
    expect(replacement).toBe(newTransport.handle);
    expect(replacement).not.toBe(firstLease);
    expect(oldTransport.closeCount()).toBe(1);
    expect(newTransport.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(replacement);

    registry.releaseHandle("epic-1", "chat-1", HOST, firstLease);
    registry.releaseHandle("epic-1", "chat-1", HOST, secondLease);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(replacement);
    expect(newTransport.closeCount()).toBe(0);

    registry.releaseHandle("epic-1", "chat-1", HOST, replacement);
    vi.advanceTimersByTime(TTL_MS);
    expect(newTransport.closeCount()).toBe(1);
  });

  it("keeps a lease-free active turn past idle TTL, then evicts once settled", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const hostIds = new WeakMap<object, string>();

    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    hostIds.set(acquired, "host-original");
    markRunning(acquired);

    // The tile lease can disappear during a transient offline/null directory
    // state. The active turn must keep the retained session handle alive past
    // the normal idle TTL instead of closing the GUI stream handle.
    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);

    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);

    // Same host becomes available again: re-opening revives the exact handle,
    // preserving any external host-id association for the bound chat tab.
    const revived = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => createHandle("epic-1", "chat-1").handle,
    );
    expect(revived).toBe(acquired);
    expect(hostIds.get(revived)).toBe("host-original");

    // Once the turn has settled and the tile unmounts again, idle eviction
    // returns to normal and the session is disposed after the TTL.
    revived.store.setState({
      runStatus: "idle",
      activeTurn: null,
    });
    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);

    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
  });

  it("expires a lease-free session whose run is held only by background work", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    // The host's frame once a turn ends with a shell still running: `runStatus`
    // stays "running" (its managed-command arm), with no turn in progress and
    // nothing queued.
    markRunningOnBackgroundOnly(acquired);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);

    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
  });

  it("keeps a slot-only stale-session retry while the host activity plane calls it a turn", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    // The failed attempt has ended. The replacement is owed, but no turn,
    // queue, or native background item exists in this chat snapshot.
    setAccess(acquired, "owner");
    markRunningOnBackgroundOnly(acquired);
    setLocalActivity(HOST, "epic-1", "chat-1", true);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
    expect(owned.closeCount()).toBe(0);

    // Once the retry settles and the host removes the turn tier, the next
    // bounded idle check can reclaim this warm stream.
    setLocalActivity(HOST, "epic-1", "chat-1", false);
    vi.advanceTimersByTime(TTL_MS);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
    expect(owned.closeCount()).toBe(1);
  });

  it("uses the chat signal when an activity frame is stale or covers another host", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const onUncoveredHost = createHandle("epic-1", "chat-1");
    const uncovered = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST_B, scopeKey: SCOPE },
      () => onUncoveredHost.handle,
    );
    setAccess(uncovered, "owner");
    markRunningOnBackgroundOnly(uncovered);
    setLocalActivity(HOST, "epic-1", "chat-1", true);
    registry.release("epic-1", "chat-1", HOST_B);
    vi.advanceTimersByTime(TTL_MS);
    expect(onUncoveredHost.closeCount()).toBe(1);

    const onStaleHost = createHandle("epic-1", "chat-2");
    const stale = registry.acquire(
      { epicId: "epic-1", chatId: "chat-2", hostId: HOST, scopeKey: SCOPE },
      () => onStaleHost.handle,
    );
    setAccess(stale, "owner");
    markRunningOnBackgroundOnly(stale);
    setLocalActivity(HOST, "epic-1", "chat-2", true);
    __setHostAgentActivityHealthForTests(HOST, {
      connectionStatus: "reconnecting",
      stateFrameSeenThisEpoch: false,
    });
    registry.release("epic-1", "chat-2", HOST);
    vi.advanceTimersByTime(TTL_MS);
    expect(onStaleHost.closeCount()).toBe(1);
  });

  it("prefers an attested local host slice over a colliding chat id in the fleet union", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST_B, scopeKey: SCOPE },
      () => owned.handle,
    );
    setAccess(acquired, "owner");
    markRunningOnBackgroundOnly(acquired);
    setLocalActivity(HOST_B, "epic-1", "chat-1", false);
    __setHostAgentActivityHealthForTests(HOST, {
      connectionStatus: "open",
      servedBy: "cloud",
      cloudSyncStatus: "connected",
      stateFrameSeenThisEpoch: true,
    });
    __setHostAgentActivityStateForTests(
      HOST,
      { "epic-1": { working: ["chat-1"], turn: ["chat-1"] } },
      "cloud",
      "connected",
    );

    registry.release("epic-1", "chat-1", HOST_B);
    vi.advanceTimersByTime(TTL_MS);
    expect(owned.closeCount()).toBe(1);
  });

  it("uses a fleet-spanning frame for a chat whose host has no direct slice", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST_B, scopeKey: SCOPE },
      () => owned.handle,
    );
    setAccess(acquired, "owner");
    markRunningOnBackgroundOnly(acquired);
    __setHostAgentActivityHealthForTests(HOST, {
      connectionStatus: "open",
      servedBy: "cloud",
      cloudSyncStatus: "connected",
      stateFrameSeenThisEpoch: true,
    });
    __setHostAgentActivityStateForTests(
      HOST,
      { "epic-1": { working: ["chat-1"], turn: ["chat-1"] } },
      "cloud",
      "connected",
    );

    registry.release("epic-1", "chat-1", HOST_B);
    vi.advanceTimersByTime(TTL_MS);
    expect(registry.peek("epic-1", "chat-1", HOST_B)).toBe(acquired);
    expect(owned.closeCount()).toBe(0);
  });

  it("keeps a newly visible native item while the activity stream has an older background frame", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    setAccess(acquired, "owner");
    markRunningOnBackgroundOnly(acquired);
    acquired.store.setState({
      backgroundItems: [
        {
          taskId: "native-1",
          title: "new native item",
          blockId: "block-1",
          parentTaskId: null,
          kind: "workflow",
          phase: null,
          activeLabel: null,
          agentsStarted: null,
          agentsFinished: null,
        },
      ],
    });
    setLocalActivity(HOST, "epic-1", "chat-1", false);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
    expect(owned.closeCount()).toBe(0);
  });

  it("keeps an arriving runnable queue while its activity turn frame is coalescing", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 1,
    });
    const owned = createHandle("epic-1", "chat-1");
    const idle = createHandle("epic-1", "chat-2");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-2", hostId: HOST, scopeKey: SCOPE },
      () => idle.handle,
    );
    setAccess(acquired, "owner");
    markRunningOnBackgroundOnly(acquired);
    setLocalActivity(HOST, "epic-1", "chat-1", false);
    // The chat stream has published the queue, but the independently
    // coalesced activity stream still shows background. Chat state cannot
    // distinguish this from a queue under closed host admission, so a
    // positive queue signal conservatively holds in both cases.
    acquired.store.setState({
      queue: {
        status: "running",
        items: [
          {
            kind: "managed-command",
            queueItemId: "queue-1",
            commandId: "command-1",
            description: "new delivery",
            monitoring: false,
            hostId: null,
            delivery: "next_turn",
            targetTurnId: null,
            status: "pending",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    });

    registry.release("epic-1", "chat-1", HOST);
    // Overflow the warm pool before the activity stream publishes its next
    // frame. The new idle chat should yield to the runnable queued chat.
    registry.release("epic-1", "chat-2", HOST);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
    expect(owned.closeCount()).toBe(0);
    expect(idle.closeCount()).toBe(1);
  });

  describe("a docked send that the host queues, through real frames", () => {
    const DOCKED_SETTINGS = {
      ultracode: false,
      harnessId: "claude" as const,
      model: "claude-sonnet-4-5",
      permissionMode: "supervised" as const,
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "epic" as const,
      profileId: null,
    };

    function openDocked(chatId: string) {
      const captured: { callbacks: ChatStreamCallbacks | null } = {
        callbacks: null,
      };
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "host-a",
        epicId: "epic-1",
        chatId,
        userId: "owner-1",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
          captured.callbacks = nextCallbacks;
          return {
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => false,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          };
        },
      });
      if (captured.callbacks === null) throw new Error("expected callbacks");
      const stream: ChatStreamCallbacks = captured.callbacks;
      const chat: Chat = {
        id: chatId,
        parentId: null,
        userId: "owner-1",
        hostId: "host-a",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      };
      stream.onConnectionStatus("open", null, null, null);
      stream.onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId,
        snapshot: {
          chat,
          access: { role: "owner", ownerUserId: "owner-1", canAct: true },
          queue: { status: "idle", items: [] },
          runStatus: "idle",
          turnInProgress: false,
          sendWouldQueue: true,
          activeTurn: null,
          pendingApprovals: [],
          pendingInterviews: [],
          pendingRequests: [],
          worktreeBinding: null,
          missingWorktreePaths: [],
          pendingFileEditApprovals: [],
          accumulatedFileChanges: [],
          managedCommands: [],
          heldUpdates: [],
          portForwards: [],
        },
      });
      const content = {
        type: "doc" as const,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "queued" }] },
        ],
      };
      const action = handle.store.getState().sendMessage({
        content,
        sender: { type: "user", userId: "owner-1" },
        settings: DOCKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: { content, browserAnnotations: [] },
      });
      if (action === null) throw new Error("sendMessage was refused");
      const item = {
        kind: "prompt" as const,
        queueItemId: `queue-${action.messageId}`,
        messageId: action.messageId,
        message: { kind: "user" as const, content, browserAnnotations: [] },
        sender: { type: "user" as const, userId: "owner-1" },
        settings: DOCKED_SETTINGS,
        accountContext: { type: "PERSONAL" as const },
        sentFromHostId: null,
        delivery: "next_turn" as const,
        status: "pending" as const,
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      };
      const emitQueue = (items: ReadonlyArray<typeof item>): void => {
        stream.onQueueChanged({
          kind: "queueChanged",
          hasBinaryPayload: false,
          epicId: "epic-1",
          chatId,
          queue: { status: "running", items: [...items] },
        });
      };
      return { handle, item, emitQueue };
    }

    function overflowWarmPool(registry: ChatSessionRegistry) {
      const idle = createHandle("epic-1", "chat-idle");
      registry.acquire(
        {
          epicId: "epic-1",
          chatId: "chat-idle",
          hostId: HOST,
          scopeKey: SCOPE,
        },
        () => idle.handle,
      );
      registry.release("epic-1", "chat-idle", HOST);
      return idle;
    }

    it("keeps a carry-only, raw-idle session warm: no named turn, no pendingTurn, no latch", () => {
      const registry = new ChatSessionRegistry({
        idleTtlMs: TTL_MS,
        maxWarmSessions: 1,
      });
      const docked = openDocked("chat-docked");
      const acquired = registry.acquire(
        {
          epicId: "epic-1",
          chatId: "chat-docked",
          hostId: HOST,
          scopeKey: SCOPE,
        },
        () => docked.handle,
      );
      setLocalActivity(HOST, "epic-1", "chat-docked", false);
      docked.emitQueue([docked.item]);
      docked.emitQueue([]);
      const state = acquired.store.getState();
      expect(state.drainingQueueItems?.length).toBe(1);
      expect(state.queue.items).toEqual([]);
      expect(state.runStatus).toBe("idle");
      expect(state.pendingTurn).toBeNull();
      expect(state.queueTurnContinuity ?? false).toBe(false);

      registry.release("epic-1", "chat-docked", HOST);
      const idle = overflowWarmPool(registry);

      expect(registry.peek("epic-1", "chat-docked", HOST)).toBe(acquired);
      expect(idle.closeCount()).toBe(1);
    });

    it("does not keep a raw idle session whose only queued prompt is parked in the dock", () => {
      const registry = new ChatSessionRegistry({
        idleTtlMs: TTL_MS,
        maxWarmSessions: 1,
      });
      const docked = openDocked("chat-parked");
      const acquired = registry.acquire(
        {
          epicId: "epic-1",
          chatId: "chat-parked",
          hostId: HOST,
          scopeKey: SCOPE,
        },
        () => docked.handle,
      );
      setLocalActivity(HOST, "epic-1", "chat-parked", false);
      docked.emitQueue([docked.item]);
      expect(acquired.store.getState().drainingQueueItems ?? []).toEqual([]);

      registry.release("epic-1", "chat-parked", HOST);
      overflowWarmPool(registry);

      expect(registry.peek("epic-1", "chat-parked", HOST)).toBeNull();
    });
  });

  it("keeps a shared viewer's native work when their activity plane cannot see the owner", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    setAccess(acquired, "viewer");
    markRunningOnBackgroundOnly(acquired);
    acquired.store.setState({
      backgroundItems: [
        {
          taskId: "native-1",
          title: "owner workflow",
          blockId: "block-1",
          parentTaskId: null,
          kind: "workflow",
          phase: null,
          activeLabel: null,
          agentsStarted: null,
          agentsFinished: null,
        },
      ],
    });
    // This stream belongs to the VIEWER. Its covering local frame cannot
    // report the chat registered under the owner's user id.
    setLocalActivity(HOST, "epic-1", "other-chat", false);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
    expect(owned.closeCount()).toBe(0);
  });

  it("keeps a running session against a host that sends no turnInProgress, even with a background item visible", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    setAccess(acquired, "owner");
    // An older host: no `turnInProgress`. A turn activating (running, no
    // `activeTurn` yet) beside a visible background item reads exactly like
    // background-only work, so the gate must keep the raw `runStatus`.
    acquired.store.setState({
      runStatus: "running",
      activeTurn: null,
      turnInProgress: undefined,
      backgroundItems: [
        {
          taskId: "bg-1",
          title: "dev server",
          blockId: "block-1",
          parentTaskId: null,
          kind: "command",
          scheduledFor: null,
          individualStopUnavailable: null,
        },
      ],
    });
    // The activity stream has its last background frame while the chat
    // stream already reports a new activation. Their delivery is independent.
    setLocalActivity(HOST, "epic-1", "chat-1", false);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);

    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
  });

  it("keeps a lease-free session past the TTL while the host reports a turn activating", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    // Activating: the host has requested the turn but not built it yet, so
    // `activeTurn` is still null - only `turnInProgress` says so.
    acquired.store.setState({
      runStatus: "running",
      activeTurn: null,
      turnInProgress: true,
    });

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);

    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(acquired);
  });

  it("does not report background-only work as unsettled for an epic park", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );

    markRunningOnBackgroundOnly(acquired);
    expect(registry.unsettledWorkForEpic("epic-1").unsettled).toBe(false);

    markRunning(acquired);
    expect(registry.unsettledWorkForEpic("epic-1").unsettled).toBe(true);
  });

  it("evicts a lease-free active session after the active defer cap", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    const acquired = registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    markRunning(acquired);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(MAX_ACTIVE_CHAT_IDLE_DEFER_MS + TTL_MS);

    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();
  });

  it("restarts the idle window each time the session is re-opened", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS - 1);

    // Re-open + leave again just before expiry: the window resets.
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);

    vi.advanceTimersByTime(TTL_MS - 1);
    expect(owned.closeCount()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(owned.closeCount()).toBe(1);
  });

  it("does not extend the idle window on a passive peek", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);

    vi.advanceTimersByTime(TTL_MS - 1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBe(owned.handle);
    vi.advanceTimersByTime(1);
    expect(owned.closeCount()).toBe(1);
  });

  it("force-releases a kept-alive session unconditionally", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => owned.handle,
    );
    registry.release("epic-1", "chat-1", HOST);
    expect(owned.closeCount()).toBe(0);

    registry.forceRelease("epic-1", "chat-1", HOST);
    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", HOST)).toBeNull();

    // The cancelled timer must not double-dispose later.
    vi.advanceTimersByTime(TTL_MS);
    expect(owned.closeCount()).toBe(1);
  });

  it("caps lease-free warm sessions, disposing oldest-released first", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 2,
    });
    const a = createHandle("epic-1", "chat-a");
    const b = createHandle("epic-1", "chat-b");
    const c = createHandle("epic-1", "chat-c");
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-a", hostId: HOST, scopeKey: SCOPE },
      () => a.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-b", hostId: HOST, scopeKey: SCOPE },
      () => b.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-c", hostId: HOST, scopeKey: SCOPE },
      () => c.handle,
    );

    registry.release("epic-1", "chat-a", HOST);
    vi.advanceTimersByTime(1_000);
    registry.release("epic-1", "chat-b", HOST);
    vi.advanceTimersByTime(1_000);
    // Two warm sessions: exactly at the cap, nothing evicted yet.
    expect(a.closeCount()).toBe(0);
    expect(b.closeCount()).toBe(0);

    // A third release overflows the cap; the oldest-released (a) goes.
    registry.release("epic-1", "chat-c", HOST);
    expect(a.closeCount()).toBe(1);
    expect(b.closeCount()).toBe(0);
    expect(c.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-a", HOST)).toBeNull();
    expect(registry.peek("epic-1", "chat-b", HOST)).toBe(b.handle);
    expect(registry.peek("epic-1", "chat-c", HOST)).toBe(c.handle);
  });

  function releaseAtWarmCap() {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 1,
    });
    const oldest = createHandle("epic-1", "chat-oldest");
    const next = createHandle("epic-1", "chat-next");
    const oldestTarget = {
      epicId: "epic-1",
      chatId: "chat-oldest",
      hostId: HOST,
      scopeKey: SCOPE,
    };
    registry.acquire(oldestTarget, () => oldest.handle);
    registry.release("epic-1", "chat-oldest", HOST);
    registry.acquire(
      { ...oldestTarget, chatId: "chat-next" },
      () => next.handle,
    );
    registry.releaseHandle("epic-1", "chat-next", HOST, next.handle);
    return { registry, oldestTarget, oldest, next };
  }

  it("lets a same-turn acquire reclaim the oldest warm chat before enforcing the cap", async () => {
    const { registry, oldestTarget, oldest, next } = releaseAtWarmCap();
    const recreateOldest = vi.fn(
      () => createHandle("epic-1", "chat-oldest").handle,
    );
    const reacquired = registry.acquire(oldestTarget, recreateOldest);
    await Promise.resolve();

    expect(reacquired).toBe(oldest.handle);
    expect(recreateOldest).not.toHaveBeenCalled();
    expect(registry.peek("epic-1", "chat-next", HOST)).toBe(next.handle);
    expect(oldest.closeCount()).toBe(0);
    expect(next.closeCount()).toBe(0);
  });

  it("evicts the oldest chat if the same turn leaves the warm pool over cap", async () => {
    const { registry, oldest, next } = releaseAtWarmCap();
    expect(oldest.closeCount()).toBe(0);
    await Promise.resolve();

    expect(oldest.closeCount()).toBe(1);
    expect(next.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-oldest", HOST)).toBeNull();
    expect(registry.peek("epic-1", "chat-next", HOST)).toBe(next.handle);
  });

  it("does not evict lease-free active sessions to satisfy the warm cap", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 2,
    });
    const active = createHandle("epic-1", "chat-active");
    const b = createHandle("epic-1", "chat-b");
    const c = createHandle("epic-1", "chat-c");
    registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-active",
        hostId: HOST,
        scopeKey: SCOPE,
      },
      () => active.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-b", hostId: HOST, scopeKey: SCOPE },
      () => b.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-c", hostId: HOST, scopeKey: SCOPE },
      () => c.handle,
    );

    markRunning(active.handle);

    registry.release("epic-1", "chat-active", HOST);
    vi.advanceTimersByTime(1_000);
    registry.release("epic-1", "chat-b", HOST);
    vi.advanceTimersByTime(1_000);
    registry.release("epic-1", "chat-c", HOST);

    expect(active.closeCount()).toBe(0);
    expect(b.closeCount()).toBe(1);
    expect(c.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-active", HOST)).toBe(active.handle);
    expect(registry.peek("epic-1", "chat-b", HOST)).toBeNull();
    expect(registry.peek("epic-1", "chat-c", HOST)).toBe(c.handle);
  });

  it("keeps active chat work through the epic-only unknown-activity grace", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 1,
    });
    const active = createHandle("epic-1", "chat-active-grace");
    const clean = createHandle("epic-1", "chat-clean-grace");
    registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-active-grace",
        hostId: HOST,
        scopeKey: SCOPE,
      },
      () => active.handle,
    );
    markRunning(active.handle);
    registry.release("epic-1", "chat-active-grace", HOST);
    vi.advanceTimersByTime(
      DESKTOP_RETENTION_PROFILE.unknownActivityCapGraceMs + 1,
    );
    registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-clean-grace",
        hostId: HOST,
        scopeKey: SCOPE,
      },
      () => clean.handle,
    );
    registry.release("epic-1", "chat-clean-grace", HOST);

    expect(active.closeCount()).toBe(0);
    expect(clean.closeCount()).toBe(1);
  });

  it("never evicts leased sessions to satisfy the warm cap", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: 1,
    });
    const leased = createHandle("epic-1", "chat-a");
    const b = createHandle("epic-1", "chat-b");
    const c = createHandle("epic-1", "chat-c");
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-a", hostId: HOST, scopeKey: SCOPE },
      () => leased.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-b", hostId: HOST, scopeKey: SCOPE },
      () => b.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-c", hostId: HOST, scopeKey: SCOPE },
      () => c.handle,
    );

    registry.release("epic-1", "chat-b", HOST);
    vi.advanceTimersByTime(1_000);
    registry.release("epic-1", "chat-c", HOST);

    // Warm cap of 1: b (older warm) is evicted, c kept, the leased session
    // untouched no matter how the cap is squeezed.
    expect(leased.closeCount()).toBe(0);
    expect(b.closeCount()).toBe(1);
    expect(c.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-a", HOST)).toBe(leased.handle);
  });

  it("notifies subscribers when sessions appear and expire", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId: HOST, scopeKey: SCOPE },
      () => createHandle("epic-1", "chat-1").handle,
    );
    expect(listener).toHaveBeenCalledTimes(1);

    registry.release("epic-1", "chat-1", HOST);
    vi.advanceTimersByTime(TTL_MS);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    registry.acquire(
      { epicId: "epic-2", chatId: "chat-2", hostId: HOST, scopeKey: SCOPE },
      () => createHandle("epic-2", "chat-2").handle,
    );
    registry.disposeAll();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("membershipIdsForHost lists session keys of that host only", () => {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });

    registry.acquire(
      { epicId: "epic-1", chatId: "chat-a", hostId: HOST, scopeKey: SCOPE },
      () => createHandle("epic-1", "chat-a").handle,
    );
    registry.acquire(
      { epicId: "epic-2", chatId: "chat-b", hostId: HOST_B, scopeKey: SCOPE },
      () => createHandle("epic-2", "chat-b").handle,
    );

    const hostA = registry.membershipIdsForHost(HOST);
    const hostB = registry.membershipIdsForHost(HOST_B);
    expect(hostA).toHaveLength(1);
    expect(hostB).toHaveLength(1);
    expect(hostA[0]).not.toBe(hostB[0]);
    expect(registry.membershipIdsForHost("host-none")).toEqual([]);
    registry.disposeAll();
  });

  it("re-reads maxWarmSessions on every warm-pool walk when given as a function", () => {
    let cap = 2;
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: () => cap,
    });
    const a = createHandle("epic-1", "chat-a");
    const b = createHandle("epic-1", "chat-b");
    const c = createHandle("epic-1", "chat-c");
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-a", hostId: HOST, scopeKey: SCOPE },
      () => a.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-b", hostId: HOST, scopeKey: SCOPE },
      () => b.handle,
    );
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-c", hostId: HOST, scopeKey: SCOPE },
      () => c.handle,
    );

    registry.release("epic-1", "chat-a", HOST);
    vi.advanceTimersByTime(1_000);
    registry.release("epic-1", "chat-b", HOST);
    vi.advanceTimersByTime(1_000);
    // Two warm sessions: exactly at the cap of 2, nothing evicted yet.
    expect(a.closeCount()).toBe(0);
    expect(b.closeCount()).toBe(0);

    // A third release overflows the cap of 2; the oldest-released (a) goes.
    registry.release("epic-1", "chat-c", HOST);
    expect(a.closeCount()).toBe(1);
    expect(b.closeCount()).toBe(0);
    expect(c.closeCount()).toBe(0);

    // Lower the cap and force a fresh walk: the NEW limit is read, not the
    // one captured when the registry was constructed.
    cap = 1;
    const d = createHandle("epic-1", "chat-d");
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-d", hostId: HOST, scopeKey: SCOPE },
      () => d.handle,
    );
    registry.release("epic-1", "chat-d", HOST);

    expect(b.closeCount()).toBe(1);
    expect(c.closeCount()).toBe(1);
    expect(d.closeCount()).toBe(0);
  });
});

function markRunning(handle: ChatSessionStoreHandle): void {
  handle.store.setState({
    runStatus: "running",
    activeTurn: {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId: "turn-1",
      status: "running",
      harnessId: "codex",
      model: "gpt-5-codex",
      profileId: null,
      userMessageId: "message-1",
      startedAt: 1,
      updatedAt: 1,
      reasoningEffort: null,
      serviceTier: null,
    },
  });
}

function setAccess(
  handle: ChatSessionStoreHandle,
  role: "owner" | "viewer",
): void {
  handle.store.setState({
    access: { role, ownerUserId: "owner-1", canAct: role === "owner" },
  });
}

function setLocalActivity(
  hostId: string,
  epicId: string,
  chatId: string,
  turn: boolean,
): void {
  __setHostAgentActivityHealthForTests(hostId, {
    connectionStatus: "open",
    servedBy: "local",
    cloudSyncStatus: null,
    stateFrameSeenThisEpoch: true,
  });
  __setHostAgentActivityStateForTests(
    hostId,
    { [epicId]: { working: [chatId], turn: turn ? [chatId] : [] } },
    "local",
    null,
  );
}

/**
 * The host's frame for a chat whose turn has ended while a background shell
 * it started keeps running: `runStatus` "running" through the managed-command
 * arm, `turnInProgress` false, no active turn, an empty queue.
 */
function markRunningOnBackgroundOnly(handle: ChatSessionStoreHandle): void {
  handle.store.setState({
    runStatus: "running",
    activeTurn: null,
    turnInProgress: false,
  });
}

describe("ChatSessionRegistry on a sandbox host", () => {
  const SANDBOX_HOST = "sbx-host";
  const COMPUTER_HOST = "computer-host";

  beforeEach(() => {
    vi.useFakeTimers();
    installHostDirectoryRows([
      sandboxHostEntry(SANDBOX_HOST, null),
      plainHostEntry(COMPUTER_HOST),
    ]);
  });

  afterEach(() => {
    resetHostDirectoryRows();
    __resetAgentActivityStoreForTests();
    vi.useRealTimers();
  });

  function acquireOn(hostId: string) {
    const registry = new ChatSessionRegistry({
      idleTtlMs: TTL_MS,
      maxWarmSessions: WARM_CAP,
    });
    const owned = createHandle("epic-1", "chat-1");
    registry.acquire(
      { epicId: "epic-1", chatId: "chat-1", hostId, scopeKey: SCOPE },
      () => owned.handle,
    );
    return { registry, owned };
  }

  it("closes the stream the moment the last lease is released, with no timer advance, and forgets the session", () => {
    const { registry, owned } = acquireOn(SANDBOX_HOST);
    expect(owned.closeCount()).toBe(0);

    registry.releaseHandle("epic-1", "chat-1", SANDBOX_HOST, owned.handle);

    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", SANDBOX_HOST)).toBeNull();
  });

  it("keeps a session on a computer warm until the idle TTL, as before", () => {
    const { registry, owned } = acquireOn(COMPUTER_HOST);

    registry.release("epic-1", "chat-1", COMPUTER_HOST);

    expect(owned.closeCount()).toBe(0);
    vi.advanceTimersByTime(TTL_MS - 1);
    expect(owned.closeCount()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(owned.closeCount()).toBe(1);
    expect(registry.peek("epic-1", "chat-1", COMPUTER_HOST)).toBeNull();
  });

  it("does not close it while another lease still holds it", () => {
    const { registry, owned } = acquireOn(SANDBOX_HOST);
    registry.acquire(
      {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: SANDBOX_HOST,
        scopeKey: SCOPE,
      },
      () => createHandle("epic-1", "chat-1").handle,
    );

    registry.release("epic-1", "chat-1", SANDBOX_HOST);
    expect(owned.closeCount()).toBe(0);

    registry.release("epic-1", "chat-1", SANDBOX_HOST);
    expect(owned.closeCount()).toBe(1);
  });

  it("keeps a chat holding a prompt not yet recorded, though it is on a sandbox", () => {
    const { registry, owned } = acquireOn(SANDBOX_HOST);
    const acquired = registry.peek("epic-1", "chat-1", SANDBOX_HOST);
    if (acquired === null) throw new Error("expected the acquired session");
    acquired.store.setState({
      failedSendRestoration: {
        clientActionId: "action-1",
        messageId: null,
        content: { type: "doc", content: [] },
        browserAnnotations: [],
        reason: "The host did not take the message.",
        stated: true,
        displacedReason: "The host did not take the message.",
        worktreeIntent: null,
        reasonIsRemovedProfile: false,
      },
    });

    registry.release("epic-1", "chat-1", SANDBOX_HOST);

    expect(owned.closeCount()).toBe(0);
    expect(registry.peek("epic-1", "chat-1", SANDBOX_HOST)).not.toBeNull();
  });
});
