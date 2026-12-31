import { afterEach, describe, expect, it } from "vitest";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
  reopenRefusedChat,
} from "@/lib/registries/chat-session-registry";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { emitLegacySnapshot } from "@/stores/chats/__tests__/chat-session-test-support";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-1";
const HOST_ID = "host-1";

afterEach(() => {
  disposeAllChatSessions();
  getOpenEpicRegistry().disposeAll();
});

interface ChatOnScreen {
  /** The streams opened for the chat so far, the newest last. */
  readonly opened: ChatStreamCallbacks[];
  readonly handle: ChatSessionStoreHandle;
  readonly closes: () => number;
  readonly refuse: () => void;
}

/**
 * A chat a tile holds, whose streams the test answers: under the chat's own
 * address, or under one tile's.
 */
function holdChat(
  address: string | { chatId: string; tileInstanceId: string },
  dial: (attempt: number) => void,
): ChatOnScreen {
  const opened: ChatStreamCallbacks[] = [];
  let attempt = 0;
  let closes = 0;
  const handle = getChatSessionRegistry().acquire(
    {
      epicId: EPIC_ID,
      hostId: HOST_ID,
      scopeKey: "scope",
      ...(typeof address === "string" ? { chatId: address } : address),
    },
    (epicId, id) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
        servingHostId: HOST_ID,
        epicId,
        chatId: id,
        userId: null,
        streamClientFactory: (_epicId, _chatId, callbacks) => {
          attempt += 1;
          dial(attempt);
          opened.push(callbacks);
          return {
            sendAction: () => undefined,
            close: () => {
              closes += 1;
            },
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
          };
        },
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
      }),
  );
  return {
    opened,
    handle,
    closes: () => closes,
    refuse: () => {
      opened.at(-1)?.onConnectionStatus(
        "reconnecting",
        null,
        {
          code: "CHAT_OPEN_FAILED",
          reason: "CHAT_OPEN_FAILED: the task is being prepared",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
        null,
      );
    },
  };
}

const dials = (): void => undefined;

/** The task's own store, held by its tab and not yet served. */
function openTask(): LaneSessionDriver {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Task",
        permissionRole: "editor",
      }),
    ),
  });
  getOpenEpicRegistry().acquire(EPIC_ID, (epicId) =>
    openStoreForTest({
      epicId,
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    }),
  );
  return lanes;
}

function invite(
  stream: ChatStreamCallbacks,
  doorReason: "owner_sign_in" | "registering",
) {
  stream.onConnectionStatus(
    "reconnecting",
    null,
    {
      code: "UNAUTHORIZED",
      doorReason,
      reason: "Host not ready",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: true,
    },
    null,
  );
}

describe("a task loading while its chat still awaits a first answer", () => {
  it.each([
    "invited",
    "registering",
    "open",
    "silent",
    "held",
    "resubscribed",
  ] as const)("keeps the original stream when %s", (step) => {
    const task = openTask();
    const chat = holdChat("chat-1", dials);
    const stream = chat.opened[0];
    if (step === "resubscribed" || step === "silent" || step === "held")
      chat.refuse();
    else
      invite(stream, step === "registering" ? "registering" : "owner_sign_in");
    const before = chat.handle.store.getState().preSnapshotRetries;
    if (step === "open") stream.onConnectionStatus("open", null, null, null);
    if (step === "silent")
      stream.onConnectionStatus("reconnecting", null, null, null);
    if (step === "held")
      stream.onConnectionStatus("reconnecting", null, null, "held");
    // Mux asks for subscribe params again without a connecting transition.
    if (step === "resubscribed") stream.onSubscribeAttempt?.();
    task.serve(laneTask({}));
    expect(chat.closes()).toBe(0);
    expect(chat.opened).toHaveLength(1);
    expect(chat.handle.store.getState().preSnapshotRetries).toEqual({
      ...before,
      count: step === "silent" ? 2 : 1,
    });
    emitLegacySnapshot(
      stream,
      {
        epicId: EPIC_ID,
        chatId: "chat-1",
        hostId: HOST_ID,
        snapshotHostId: HOST_ID,
        userId: "owner",
      },
      { pendingFallback: undefined, pendingReturn: undefined },
    );
    expect(chat.handle.store.getState().snapshotLoaded).toBe(true);
  });

  it("retries a later refusal even when the legacy peer omits retryable", () => {
    const task = openTask();
    const chat = holdChat("chat-1", dials);
    const stream = chat.opened[0];
    invite(stream, "owner_sign_in");
    stream.onConnectionStatus("open", null, null, null);
    stream.onConnectionStatus(
      "reconnecting",
      null,
      {
        code: "SESSION_NOT_READY",
        reason: "not yet",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
      null,
    );
    task.serve(laneTask({}));
    expect(chat.closes()).toBe(1);
    expect(chat.opened).toHaveLength(2);
  });
});

describe("a chat refused while its task could not be opened", () => {
  it("asks again as soon as the task has loaded, once", () => {
    const lanes = openTask();
    const chat = holdChat("chat-1", dials);
    chat.refuse();
    chat.refuse();
    expect(chat.opened).toHaveLength(1);

    lanes.serve(laneTask({}));
    expect(chat.opened).toHaveLength(2);

    // Refused again, it waits as before, whatever else the task tells.
    chat.refuse();
    lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      epicMeta: { revision: 2, meta: { title: "Renamed", updatedAt: 2 } },
    });
    expect(chat.opened).toHaveLength(2);
  });

  it("asks again when a task that was open is converted and loads anew", () => {
    const lanes = openTask();
    lanes.serve(laneTask({ authorityEpoch: "epoch-1" }));
    const chat = holdChat("chat-1", dials);
    chat.refuse();
    expect(chat.opened).toHaveLength(1);

    lanes.serve(laneTask({ authorityEpoch: "epoch-2" }));

    expect(chat.opened).toHaveLength(2);
  });

  it("asks again when the task's store arrives already loaded", () => {
    const chat = holdChat("chat-1", dials);
    chat.refuse();
    const lanes = createLaneSessionDriver({
      onLanesOpened: null,
      unaries: answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId: EPIC_ID,
          title: "Task",
          permissionRole: "editor",
        }),
      ),
    });
    getOpenEpicRegistry().acquire(EPIC_ID, (epicId) => {
      const handle = openStoreForTest({
        epicId,
        userId: null,
        factories: lanes.factories,
        writeCommand: null,
      });
      lanes.serve(laneTask({}));
      return handle;
    });

    expect(chat.opened).toHaveLength(2);
  });

  it("leaves alone a chat on its first try, one whose computer never answered and one closed for good", () => {
    const lanes = openTask();
    const silent = holdChat("chat-silent", dials);
    silent.opened.at(-1)?.onConnectionStatus("reconnecting", null, null, null);
    const first = holdChat("chat-first", dials);
    const closed = holdChat("chat-closed", dials);
    closed.refuse();
    closed.opened.at(-1)?.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "CHAT_NOT_FOUND",
          reason: "CHAT_NOT_FOUND",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );

    lanes.serve(laneTask({}));

    expect(first.opened).toHaveLength(1);
    expect(silent.opened).toHaveLength(1);
    expect(closed.opened).toHaveLength(1);
  });

  it("asks again for a chat whose tile the task's own screen covers", () => {
    const lanes = openTask();
    const chat = holdChat("chat-1", dials);
    chat.refuse();
    getChatSessionRegistry().release(EPIC_ID, "chat-1", HOST_ID);

    lanes.serve(laneTask({}));

    expect(chat.opened).toHaveLength(2);
  });

  it("goes on with the other chats when one cannot be dialled", () => {
    const lanes = openTask();
    const broken = holdChat("chat-broken", (attempt) => {
      if (attempt > 1) throw new Error("no transport");
    });
    const chat = holdChat("chat-1", dials);
    broken.refuse();
    chat.refuse();

    lanes.serve(laneTask({}));

    expect(broken.opened).toHaveLength(1);
    expect(chat.opened).toHaveLength(2);
  });
});

describe("a chat asked for again after its host refused it", () => {
  it("asks the other sessions of the chat when one cannot be dialled, without throwing", () => {
    const broken = holdChat("chat-1", (attempt) => {
      if (attempt > 1) throw new Error("no transport");
    });
    const chat = holdChat({ chatId: "chat-1", tileInstanceId: "tile" }, dials);
    broken.refuse();
    chat.refuse();

    expect(
      reopenRefusedChat({ epicId: EPIC_ID, chatId: "chat-1", hostId: HOST_ID }),
    ).toBe(false);

    expect(broken.opened).toHaveLength(1);
    expect(chat.opened).toHaveLength(2);
  });

  it("reopens a refused session and answers true when every dial succeeds", () => {
    const chat = holdChat("chat-1", dials);
    chat.refuse();

    expect(
      reopenRefusedChat({ epicId: EPIC_ID, chatId: "chat-1", hostId: HOST_ID }),
    ).toBe(true);
    expect(chat.opened).toHaveLength(2);
  });
});
