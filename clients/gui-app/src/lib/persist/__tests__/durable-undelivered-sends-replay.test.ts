import {
  USER,
  SENDS,
  HANDOFFS,
  SwitchableFs,
  openWindow,
  handSend,
  created,
  dispatchFor,
  claim,
  handoffFor,
  recordKey,
  stored,
  start,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatMessageDeliveryState } from "@traycer/protocol/host/agent/gui/message-delivery";
import {
  UNDELIVERED_SEND_TOMBSTONE,
  type UndeliveredSendWrite,
} from "@traycer-clients/shared/undelivered-sends-operations";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostClient: { getRequestContextUserId: () => USER },
  }),
}));

describe("undelivered sends on the desktop", () => {
  it("keeps a removed handoff marker against stale progress and allows a fresh handoff", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    main.hold("w2");
    const removed = handoffFor("epic-removed", "action-removed");
    expect(writer.handoffs.registerInitialChatHandoff(removed)).toBe(true);
    const removedRecord =
      writer.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-removed`
      ];
    // Another window removes the store: the other two windows' lists are older.
    expect(
      main.bridgeFor("w1").call({
        kind: "write",
        clearRevision: 0,
        writes: [{ kind: "remove-store", name: HANDOFFS }],
      }),
    ).toMatchObject({ kind: "written" });

    // A new epic uses a handoff key the store has never held.
    expect(
      stale.handoffs.registerInitialChatHandoff(
        handoffFor("epic-new", "action-new"),
      ),
    ).toBe(true);
    // A write from the old list that puts the removed handoff back.
    stale.handoffs.useInitialChatHandoffStore.setState((state) => ({
      handoffs: {
        ...state.handoffs,
        [`${USER}\x1fepic-removed`]: removedRecord,
      },
    }));
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-removed`))).toBe(
      UNDELIVERED_SEND_TOMBSTONE,
    );
  });

  it("saves a new handoff after the renderer consumes the previous one for that epic", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const previous = handoffFor("epic-reused", "action-previous");
    expect(window.handoffs.registerInitialChatHandoff(previous)).toBe(true);
    window.handoffs.useInitialChatHandoffStore.getState().consume(previous);

    const next = handoffFor("epic-reused", "action-next");
    expect(window.handoffs.registerInitialChatHandoff(next)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-next",
    });
  });

  it("lets a second window replace a handoff after listing its tombstone", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const previous = handoffFor("epic-reused", "action-previous");
    expect(writer.handoffs.registerInitialChatHandoff(previous)).toBe(true);
    const second = await openWindow(main, "w2");

    writer.handoffs.useInitialChatHandoffStore.getState().consume(previous);
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-reused`))).toBe(
      UNDELIVERED_SEND_TOMBSTONE,
    );
    await second.handoffs.useInitialChatHandoffStore.persist.rehydrate();

    const replacement = handoffFor("epic-reused", "action-replacement");
    expect(second.handoffs.registerInitialChatHandoff(replacement)).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-reused`)).toMatchObject({
      clientActionId: "action-replacement",
    });
  });

  it("tells the writing window what its cap evicted, and every other window all it changed", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = main.bridgeFor("w1");
    const other = main.bridgeFor("w2");
    const heard = new Map<string, string[]>([
      ["w1", []],
      ["w2", []],
    ]);
    writer.onChange((keys) => heard.get("w1")?.push(...keys));
    other.onChange((keys) => heard.get("w2")?.push(...keys));
    const deliveredAt = (id: string, createdAt: number): string =>
      JSON.stringify(
        pendingSend({
          id,
          userId: USER,
          createdAt,
          delivery: dispatchFor(`chat-${id}`).delivery,
        }),
      );
    const write = (writes: UndeliveredSendWrite[]): void => {
      expect(
        writer.call({ kind: "write", clearRevision: 0, writes }),
      ).toMatchObject({ kind: "written" });
    };
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "a"),
        value: deliveredAt("a", 1),
        expected: null,
      },
    ]);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "b"),
        value: deliveredAt("b", 2),
        expected: null,
      },
    ]);
    heard.set("w2", []);

    write([
      {
        kind: "put",
        key: recordKey(SENDS, "c"),
        value: deliveredAt("c", 3),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);

    expect(heard.get("w1")).toEqual([recordKey(SENDS, "a")]);
    expect(new Set(heard.get("w2"))).toEqual(
      new Set([recordKey(SENDS, "a"), recordKey(SENDS, "c")]),
    );

    // A put the same batch's cap evicts: the writer's own view of it is out
    // of date, so it hears it too.
    heard.set("w1", []);
    heard.set("w2", []);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "d"),
        value: deliveredAt("d", 0),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);
    expect(stored(main, SENDS, "d")).toBeNull();
    expect(heard.get("w1")).toEqual([recordKey(SENDS, "d")]);
    expect(heard.get("w2")).toEqual([recordKey(SENDS, "d")]);
  });

  it("keeps no replay request once a send is delivered", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(window, id);
    expect(await claim(window, id, "chat-1")).toBe(true);

    const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
    await ownership.ready;
    expect(
      window.pending.usePendingSandboxSendStore
        .getState()
        .markDelivered(id, dispatchFor("chat-1").delivery),
    ).toBe(true);
    ownership.release();

    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: null,
      delivery: { chatId: "chat-1" },
    });
  });

  async function openDriverSession(input: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string;
    readonly sent: ChatSubscribeClientFrame[];
    readonly deliveryMessageId: string;
    readonly deliveryState: ChatMessageDeliveryState;
  }) {
    const chatStore = await import("@/stores/chats/chat-session-store");
    const env =
      await import("@/stores/chats/test-support/chat-store-test-environment");
    const flush = await import("@/stores/chats/stream-flush-coordinator");
    const handle = chatStore.createChatSessionStore({
      environment: env.CHAT_STORE_TEST_ENVIRONMENT,
      hostId: input.hostId,
      epicId: input.epicId,
      chatId: input.chatId,
      userId: USER,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: flush.IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: () => ({
        sendAction: (frame) => {
          input.sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        accessPublicationProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      }),
    });
    handle.store.setState({
      connectionStatus: "open",
      snapshotLoaded: true,
      steerProtocolSupported: true,
      access: { role: "owner", ownerUserId: USER, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      accessVerdictEpoch: handle.store.getState().connectionEpoch,
      chat: {
        id: input.chatId,
        parentId: null,
        userId: USER,
        hostId: input.hostId,
        title: "Opening Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      messageDelivery: {
        messageId: input.deliveryMessageId,
        revision: 1,
        worktreeIntent: null,
        state: input.deliveryState,
      },
    });
    return handle;
  }

  it("does not spin on reload after a persistent save failure while clearing held opening follow-ups", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const win = await openWindow(main, "w1");
    const base = handoffFor("epic-spin", "spin");
    const scope = { hostId: base.hostId, userId: USER, epicId: base.epicId };
    expect(
      win.handoffs.registerInitialChatHandoff({
        ...base,
        opensNewTask: true,
      }),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(scope, base.chatId, base.messageId, [
          {
            text: "steer once",
            messageId: "follow-spin",
            clientActionId: "action-follow-spin",
            deliveryPolicy: "after_safe_point",
          },
        ]),
    ).toBe(true);
    const beforeFailure = win.handoffs.selectInitialChatHandoff(
      win.handoffs.useInitialChatHandoffStore.getState(),
      scope,
    );
    if (beforeFailure === null) throw new Error("expected persisted handoff");

    let hydrations = 0;
    const firstReload = Promise.withResolvers<void>();
    const stopHydrationWatch =
      win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(() => {
        hydrations += 1;
        firstReload.resolve();
      });

    const driver =
      await import("@/hooks/chats/use-initial-chat-handoff-driver");
    const restoreTarget =
      await import("@/hooks/chats/test-support/plain-restore-target");
    const epicRegistry = await import("@/lib/registries/epic-session-registry");
    const laneFixture =
      await import("@/stores/epics/open-epic/test-support/lane-session-fixture");
    const openEpicTest =
      await import("@/stores/epics/open-epic/test-support/open-store-for-test");

    const sent: ChatSubscribeClientFrame[] = [];
    const handle = await openDriverSession({
      epicId: base.epicId,
      chatId: base.chatId,
      hostId: base.hostId ?? "host-a",
      sent,
      deliveryMessageId: base.messageId,
      deliveryState: { phase: "pending" },
    });
    const epicHandle = openEpicTest.openStoreForTestAtHost(
      {
        epicId: base.epicId,
        userId: USER,
        factories: laneFixture.silentLaneFactories(),
        writeCommand: null,
      },
      base.hostId ?? "host-a",
    );
    try {
      fs.failWrites = true;
      const draftTarget = restoreTarget.plainRestoreTarget(
        base.epicId,
        base.chatId,
      );
      const getDraftBlobBridgeSupported = (): boolean => false;
      const { result } = renderHook(
        () => {
          driver.useInitialChatHandoffDriver({
            handle,
            nodeId: base.chatId,
            draftTarget,
            scope,
            profileUserId: USER,
            getDraftBlobBridgeSupported,
            isQueueEditOpen: () => false,
          });
          return win.handoffs.useInitialChatHandoffStore((state) =>
            win.handoffs.selectInitialChatHandoff(state, scope),
          );
        },
        {
          wrapper: (props: { readonly children: ReactNode }) =>
            createElement(
              epicRegistry.EpicSessionContext,
              { value: epicHandle },
              props.children,
            ),
        },
      );

      act(() => {
        handle.store.setState({
          messageDelivery: {
            messageId: base.messageId,
            revision: 2,
            worktreeIntent: null,
            state: {
              phase: "started",
              turnId: "turn-1",
              assistantMessageId: "assistant-1",
            },
          },
        });
      });

      // Wait for the failed write's reload to recreate a fresh handoff object
      // and flush the post-rehydration React render/effect + microtask queue.
      await act(async () => {
        await firstReload.promise;
      });
      const rehydrated = win.handoffs.selectInitialChatHandoff(
        win.handoffs.useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(rehydrated).not.toBeNull();
      expect(rehydrated).not.toBe(beforeFailure);
      expect(result.current).toBe(rehydrated);

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        kind: "send",
        messageId: "follow-spin",
        deliveryPolicy: "after_safe_point",
      });
      // Exactly one failed write and one reload: the unchanged record does not spin.
      expect(fs.rejectedWriteData).toHaveLength(1);
      expect(hydrations).toBe(1);

      // Once writes recover and the task snapshot loads, consume finishes cleanly
      // with still one outbound frame and no leaked settlement state.
      fs.failWrites = false;
      act(() => {
        epicHandle.store.setState({ snapshotLoaded: true });
      });
      await waitFor(() =>
        expect(
          win.handoffs.selectInitialChatHandoff(
            win.handoffs.useInitialChatHandoffStore.getState(),
            scope,
          ),
        ).toBeNull(),
      );
      expect(sent).toHaveLength(1);
      expect(main.read(recordKey(HANDOFFS, `${USER}\x1f${base.epicId}`))).toBe(
        UNDELIVERED_SEND_TOMBSTONE,
      );
      expect(
        win.handoffs.useInitialChatHandoffStore.getState().settledFollowUpIds
          .size,
      ).toBe(0);
    } finally {
      stopHydrationWatch();
      cleanup();
      handle.dispose();
      epicHandle.dispose();
    }
  });

  it("retains settled follow-ups and defers restore acknowledgement across a conflicting final consume and rehydration", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const win = await openWindow(main, "w1");
    const landingPort = await import("@/lib/persist/landing-sends-port");
    const base = handoffFor("epic-cas", "cas");
    const scope = { hostId: base.hostId, userId: USER, epicId: base.epicId };
    const recordId = `${USER}\x1f${base.epicId}`;
    const storageKey = recordKey(HANDOFFS, recordId);

    const ackObservations: Array<{
      readonly claimId: string;
      readonly storedAtAck: string | null;
    }> = [];
    landingPort.installDesktopLandingSends({
      call: (request) => {
        if (request.kind === "track-chat-draft-send") {
          return { kind: "chat-draft-send-tracked" };
        }
        if (request.kind === "acknowledge-draft-restore") {
          ackObservations.push({
            claimId: request.claim.id,
            storedAtAck: main.read(storageKey),
          });
          return { kind: "chat-draft-send-settled" };
        }
        return { kind: "unavailable", reason: "test stub" };
      },
      onRetirementsChange: () => ({ dispose: () => undefined }),
      onChange: () => ({ dispose: () => undefined }),
    });

    expect(win.handoffs.registerInitialChatHandoff(base)).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .markChatCreated(scope, base.chatId),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore.getState().markWaitingChat(scope),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(scope, base.chatId, base.messageId, [
          {
            text: "steer across cas",
            messageId: "follow-cas",
            clientActionId: "action-follow-cas",
            deliveryPolicy: "after_safe_point",
          },
        ]),
    ).toBe(true);

    // Hold cross-window notifications to w1 and let a sibling update the same
    // opening in main while retaining its follow-ups, forcing w1's first
    // consume tombstone to conflict and reload the surviving record.
    main.hold("w1");
    const currentRaw = main.read(storageKey);
    const currentStored = stored(main, HANDOFFS, recordId);
    if (currentRaw === null || currentStored === null) {
      throw new Error("expected stored opening");
    }
    const siblingRecord = {
      ...currentStored,
      status: "sending",
      updatedAt: 99,
    };
    expect(
      main.bridgeFor("w2").call({
        kind: "write",
        clearRevision: 0,
        writes: [
          {
            kind: "put",
            key: storageKey,
            value: JSON.stringify(siblingRecord),
            expected: currentRaw,
          },
        ],
      }),
    ).toMatchObject({ kind: "written", outcomes: ["written"] });

    let rehydrations = 0;
    const stopHydrationWatch =
      win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(() => {
        rehydrations += 1;
      });
    const driver =
      await import("@/hooks/chats/use-initial-chat-handoff-driver");
    const restoreTarget =
      await import("@/hooks/chats/test-support/plain-restore-target");
    const sent: ChatSubscribeClientFrame[] = [];
    const handle = await openDriverSession({
      epicId: base.epicId,
      chatId: base.chatId,
      hostId: base.hostId ?? "host-a",
      sent,
      deliveryMessageId: base.messageId,
      deliveryState: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
    });
    try {
      const draftTarget = restoreTarget.plainRestoreTarget(
        base.epicId,
        base.chatId,
      );
      const getDraftBlobBridgeSupported = (): boolean => false;
      renderHook(() =>
        driver.useInitialChatHandoffDriver({
          handle,
          nodeId: base.chatId,
          draftTarget,
          scope,
          profileUserId: USER,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: () => false,
        }),
      );

      await waitFor(() =>
        expect(
          win.handoffs.selectInitialChatHandoff(
            win.handoffs.useInitialChatHandoffStore.getState(),
            scope,
          ),
        ).toBeNull(),
      );
      // Conflicting first delete triggered a real reload before the retry
      // removed the record, yet the settled follow-up went out only once.
      expect(rehydrations).toBeGreaterThanOrEqual(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        kind: "send",
        messageId: "follow-cas",
        deliveryPolicy: "after_safe_point",
      });
      expect(main.read(storageKey)).toBe(UNDELIVERED_SEND_TOMBSTONE);
      expect(ackObservations).toEqual([
        {
          claimId: base.messageId,
          storedAtAck: UNDELIVERED_SEND_TOMBSTONE,
        },
      ]);
      expect(
        win.handoffs.useInitialChatHandoffStore.getState().settledFollowUpIds
          .size,
      ).toBe(0);
    } finally {
      stopHydrationWatch();
      cleanup();
      handle.dispose();
    }
  });

  it("releases the withdrawn opening prompt restorer once follow-ups are restored even when desktop consume fails", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const win = await openWindow(main, "w1");
    const base = handoffFor("epic-withdrawn", "withdrawn");
    const scope = { hostId: base.hostId, userId: USER, epicId: base.epicId };
    expect(win.handoffs.registerInitialChatHandoff(base)).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .markChatCreated(scope, base.chatId),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore.getState().markWaitingChat(scope),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(scope, base.chatId, base.messageId, [
          {
            text: "queued after withdrawal",
            messageId: "follow-withdrawn",
            clientActionId: "action-follow-withdrawn",
            deliveryPolicy: "after_safe_point",
          },
        ]),
    ).toBe(true);

    const driver =
      await import("@/hooks/chats/use-initial-chat-handoff-driver");
    const restoreDriver =
      await import("@/hooks/chats/use-chat-message-delivery-restore-driver");
    const restoreTarget =
      await import("@/hooks/chats/test-support/plain-restore-target");
    const composerDrafts =
      await import("@/stores/composer/composer-draft-store");
    const textExtract = await import("@/lib/composer/tiptap-json-content");

    const draftText = (): string =>
      textExtract.extractPlainTextFromComposerJSONContent(
        composerDrafts.readComposerDraftSnapshot({
          epicId: base.epicId,
          chatId: base.chatId,
        }).content,
      );

    const sent: ChatSubscribeClientFrame[] = [];
    const handle = await openDriverSession({
      epicId: base.epicId,
      chatId: base.chatId,
      hostId: base.hostId ?? "host-a",
      sent,
      deliveryMessageId: base.messageId,
      deliveryState: {
        phase: "withdrawn",
        code: "MESSAGE_START_INTERRUPTED",
        reason: "Not started",
        missingHashes: [],
        restore: { content: MESSAGE_CONTENT },
        restoreClaimed: false,
      },
    });
    const beforeFailure = win.handoffs.selectInitialChatHandoff(
      win.handoffs.useInitialChatHandoffStore.getState(),
      scope,
    );
    if (beforeFailure === null) throw new Error("expected persisted handoff");
    const firstReload = Promise.withResolvers<void>();
    let hydrations = 0;
    const stopHydrationWatch =
      win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(() => {
        hydrations += 1;
        firstReload.resolve();
      });
    try {
      fs.failWrites = true;
      const draftTarget = restoreTarget.plainRestoreTarget(
        base.epicId,
        base.chatId,
      );
      const getDraftBlobBridgeSupported = (): boolean => false;
      const { result } = renderHook(() => {
        const waitingForFollowUps = driver.useInitialChatHandoffDriver({
          handle,
          nodeId: base.chatId,
          draftTarget,
          scope,
          profileUserId: USER,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: () => false,
        });
        restoreDriver.useChatMessageDeliveryRestoreDriver({
          waitingForFollowUps,
          handle,
          draftTarget,
          profileUserId: USER,
        });
        const handoff = win.handoffs.useInitialChatHandoffStore((state) =>
          win.handoffs.selectInitialChatHandoff(state, scope),
        );
        return { waitingForFollowUps, handoff };
      });

      await act(async () => {
        await firstReload.promise;
      });
      const rehydrated = win.handoffs.selectInitialChatHandoff(
        win.handoffs.useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(rehydrated).not.toBeNull();
      expect(rehydrated).not.toBe(beforeFailure);
      expect(result.current.handoff).toBe(rehydrated);
      expect(draftText()).toBe("fix the login bug\nqueued after withdrawal");
      expect(result.current.waitingForFollowUps).toBe(false);
      // Handoff still awaits cleanup on disk without spinning or duplicating text.
      expect(rehydrated?.followUps).toHaveLength(1);
      expect(fs.rejectedWriteData).toHaveLength(1);
      expect(hydrations).toBe(1);

      // Even if a subsequent human message clears messageDelivery before disk
      // cleanup succeeds, the withdrawn waitingChat opening must stay on
      // cleanup and never re-send the original prompt.
      const secondReload = Promise.withResolvers<void>();
      const stopSecondWatch =
        win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(
          () => {
            secondReload.resolve();
          },
        );
      try {
        act(() => {
          handle.store.setState({ messageDelivery: null });
        });
        await act(async () => {
          await secondReload.promise;
        });
        expect(sent.filter((frame) => frame.kind === "send")).toEqual([]);
        expect(fs.rejectedWriteData).toHaveLength(2);
        expect(hydrations).toBe(2);
      } finally {
        stopSecondWatch();
      }

      // Once disk writes recover, consume removes the opening without
      // duplicating the restored follow-ups or sending the original prompt.
      fs.failWrites = false;
      act(() => {
        handle.store.setState({ acceptedActions: {} });
      });
      await waitFor(() =>
        expect(
          win.handoffs.selectInitialChatHandoff(
            win.handoffs.useInitialChatHandoffStore.getState(),
            scope,
          ),
        ).toBeNull(),
      );
      expect(sent.filter((frame) => frame.kind === "send")).toEqual([]);
      expect(draftText()).toBe("fix the login bug\nqueued after withdrawal");
      expect(main.read(recordKey(HANDOFFS, `${USER}\x1f${base.epicId}`))).toBe(
        UNDELIVERED_SEND_TOMBSTONE,
      );
      expect(
        win.handoffs.useInitialChatHandoffStore.getState().pendingConsumeKeys
          .size,
      ).toBe(0);
    } finally {
      stopHydrationWatch();
      cleanup();
      handle.dispose();
    }
  });

  it("does not spin on reload when partial follow-up suffix compaction fails under persistent save errors", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const win = await openWindow(main, "w1");
    const base = handoffFor("epic-partial", "partial");
    const scope = { hostId: base.hostId, userId: USER, epicId: base.epicId };
    expect(win.handoffs.registerInitialChatHandoff(base)).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .markChatCreated(scope, base.chatId),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore.getState().markWaitingChat(scope),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(scope, base.chatId, base.messageId, [
          {
            text: "first follow-up",
            messageId: "follow-a",
            clientActionId: "action-follow-a",
            deliveryPolicy: "after_safe_point",
          },
          {
            text: "second follow-up",
            messageId: "follow-b",
            clientActionId: "action-follow-b",
            deliveryPolicy: "after_safe_point",
          },
        ]),
    ).toBe(true);

    const driver =
      await import("@/hooks/chats/use-initial-chat-handoff-driver");
    const restoreTarget =
      await import("@/hooks/chats/test-support/plain-restore-target");
    const sent: ChatSubscribeClientFrame[] = [];
    const handle = await openDriverSession({
      epicId: base.epicId,
      chatId: base.chatId,
      hostId: base.hostId ?? "host-a",
      sent,
      deliveryMessageId: base.messageId,
      deliveryState: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
    });
    const realSendSeeded = handle.store.getState().sendSeededUserMessage;
    handle.store.setState({
      sendSeededUserMessage: (input) =>
        input.messageId === "follow-b" ? null : realSendSeeded(input),
    });

    const beforeFailure = win.handoffs.selectInitialChatHandoff(
      win.handoffs.useInitialChatHandoffStore.getState(),
      scope,
    );
    if (beforeFailure === null) throw new Error("expected persisted handoff");
    let hydrations = 0;
    const firstReload = Promise.withResolvers<void>();
    const stopHydrationWatch =
      win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(() => {
        hydrations += 1;
        firstReload.resolve();
      });
    try {
      fs.failWrites = true;
      const draftTarget = restoreTarget.plainRestoreTarget(
        base.epicId,
        base.chatId,
      );
      const getDraftBlobBridgeSupported = (): boolean => false;
      const { result } = renderHook(() => {
        driver.useInitialChatHandoffDriver({
          handle,
          nodeId: base.chatId,
          draftTarget,
          scope,
          profileUserId: USER,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: () => true,
        });
        return win.handoffs.useInitialChatHandoffStore((state) =>
          win.handoffs.selectInitialChatHandoff(state, scope),
        );
      });

      await act(async () => {
        await firstReload.promise;
      });
      const rehydrated = win.handoffs.selectInitialChatHandoff(
        win.handoffs.useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(rehydrated).not.toBeNull();
      expect(rehydrated).not.toBe(beforeFailure);
      expect(result.current).toBe(rehydrated);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        kind: "send",
        messageId: "follow-a",
        deliveryPolicy: "after_safe_point",
      });
      // Compaction wrote [follow-b] once when follow-a settled; the reload of
      // [follow-a, follow-b] must not repeat the failed write or resend follow-a.
      expect(fs.rejectedWriteData).toHaveLength(1);
      expect(hydrations).toBe(1);
    } finally {
      stopHydrationWatch();
      cleanup();
      handle.dispose();
    }
  });

  it("acknowledges an accepted opening send when cleanup succeeds after a failed delete", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const win = await openWindow(main, "w1");
    const base = handoffFor("epic-accepted-retry", "accepted-retry");
    const scope = { hostId: base.hostId, userId: USER, epicId: base.epicId };
    expect(win.handoffs.registerInitialChatHandoff(base)).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore
        .getState()
        .markChatCreated(scope, base.chatId),
    ).toBe(true);
    expect(
      win.handoffs.useInitialChatHandoffStore.getState().markWaitingChat(scope),
    ).toBe(true);

    const driver =
      await import("@/hooks/chats/use-initial-chat-handoff-driver");
    const restoreTarget =
      await import("@/hooks/chats/test-support/plain-restore-target");
    const chatTestSupport =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const reconciler = await import("@/stores/chats/chat-queue-reconciler");

    const identity = {
      epicId: base.epicId,
      chatId: base.chatId,
      hostId: base.hostId ?? "host-a",
      snapshotHostId: base.hostId ?? "host-a",
      userId: USER,
    };
    const harness = chatTestSupport.createLegacyChatSessionHarness(identity);
    chatTestSupport.emitLegacySnapshot(harness.callbacks(), identity, {
      pendingFallback: undefined,
      pendingReturn: undefined,
    });

    let hydrations = 0;
    const firstReload = Promise.withResolvers<void>();
    const stopHydrationWatch =
      win.handoffs.useInitialChatHandoffStore.persist.onFinishHydration(() => {
        hydrations += 1;
        firstReload.resolve();
      });
    try {
      const draftTarget = restoreTarget.plainRestoreTarget(
        base.epicId,
        base.chatId,
      );
      const getDraftBlobBridgeSupported = (): boolean => false;
      const { result } = renderHook(() => {
        driver.useInitialChatHandoffDriver({
          handle: harness.handle,
          nodeId: base.chatId,
          draftTarget,
          scope,
          profileUserId: USER,
          getDraftBlobBridgeSupported,
          isQueueEditOpen: () => false,
        });
        return win.handoffs.useInitialChatHandoffStore((state) =>
          win.handoffs.selectInitialChatHandoff(state, scope),
        );
      });

      // The driver sends the waitingChat opening and persists `sending`.
      await waitFor(() => expect(result.current?.status).toBe("sending"));
      const beforeFailure = result.current;
      expect(
        harness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1);

      // Fail the first delete when the host accepts the opening send.
      fs.failWrites = true;
      act(() => {
        harness.callbacks().onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          epicId: base.epicId,
          chatId: base.chatId,
          clientActionId: base.clientActionId,
          action: "send",
          status: "accepted",
          reason: null,
          code: null,
          backgroundStopTaskIds: [],
          token: null,
        });
      });

      await act(async () => {
        await firstReload.promise;
      });
      expect(fs.rejectedWriteData).toHaveLength(1);
      expect(hydrations).toBe(1);
      const pendingStore = win.handoffs.useInitialChatHandoffStore.getState();
      const held = win.handoffs.selectInitialChatHandoff(pendingStore, scope);
      expect(held).not.toBeNull();
      expect(held).not.toBe(beforeFailure);
      expect(result.current).toBe(held);
      expect(held?.status).toBe("sending");
      expect(win.handoffs.isOpeningPendingConsume(pendingStore, held)).toBe(
        true,
      );
      const pendingState = harness.handle.store.getState();
      const accepted = pendingState.acceptedActions[base.clientActionId];
      expect(accepted).toMatchObject({
        action: "send",
        clientActionId: base.clientActionId,
        messageId: base.messageId,
        confirmedByHost: false,
      });
      expect(
        reconciler.acceptedActionIsUnsettled(accepted, {
          queue: pendingState.queue,
        }),
      ).toBe(true);

      // Recover storage and advance delivery without confirming the message in
      // `messages` or `queue`: only the cleanup retry's `ackAcceptedAction`
      // retires the accepted send so the task can park.
      fs.failWrites = false;
      act(() => {
        harness.callbacks().onMessageDeliveryChanged({
          kind: "messageDeliveryChanged",
          hasBinaryPayload: false,
          epicId: base.epicId,
          chatId: base.chatId,
          delivery: {
            messageId: base.messageId,
            revision: 1,
            worktreeIntent: null,
            state: {
              phase: "started",
              turnId: "turn-1",
              assistantMessageId: "assistant-1",
            },
          },
        });
      });

      await waitFor(() =>
        expect(
          win.handoffs.selectInitialChatHandoff(
            win.handoffs.useInitialChatHandoffStore.getState(),
            scope,
          ),
        ).toBeNull(),
      );
      expect(harness.handle.store.getState().acceptedActions).toEqual({});
      expect(
        harness.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(1);
      expect(main.read(recordKey(HANDOFFS, `${USER}\x1f${base.epicId}`))).toBe(
        UNDELIVERED_SEND_TOMBSTONE,
      );
      expect(
        win.handoffs.useInitialChatHandoffStore.getState().pendingConsumeKeys
          .size,
      ).toBe(0);
    } finally {
      stopHydrationWatch();
      cleanup();
      harness.handle.dispose();
    }
  });
});
