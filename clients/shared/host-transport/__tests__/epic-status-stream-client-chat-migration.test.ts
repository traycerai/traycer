import { describe, expect, it } from "vitest";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import {
  EpicStatusStreamClient,
  type EpicStatusSnapshotFrame,
  type EpicStatusTransitionFrame,
} from "../epic-status-stream-client";

describe("EpicStatusStreamClient chat migration", () => {
  it("keeps the snapshot's migration generation and hands on the chat migration's result whole", () => {
    const transport = new FakeStreamClient(true);
    const snapshots: EpicStatusSnapshotFrame[] = [];
    const transitions: EpicStatusTransitionFrame[] = [];
    new EpicStatusStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      callbacks: {
        onSnapshot: (frame) => snapshots.push(frame),
        onTransition: (frame) => transitions.push(frame),
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");
    session.emit(
      {
        kind: "snapshot",
        authorityEpoch: "epoch",
        securityEpoch: 0,
        permissionRole: null,
        cloudSyncStatus: "connected",
        dirty: false,
        migration: null,
        deletion: { state: "none" },
        chatMigrationGeneration: "generation-1",
        hasBinaryPayload: false,
      },
      null,
    );
    const result = {
      kind: "chatMigrationResult",
      authorityEpoch: "epoch",
      generation: "generation-1",
      seq: 4,
      runId: 2,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      exemptChatIds: [],
      uncheckedChatIds: [{ ownerUserId: "owner-1", chatId: "chat-1" }],
      setAsideChatIds: [{ ownerUserId: "owner-1", chatId: "chat-2" }],
      counts: { labelled: 3, unchecked: 1, setAside: 1, waiting: 0 },
      hasBinaryPayload: false,
    } as const;
    session.emit(result, null);

    expect(snapshots[0]?.chatMigrationGeneration).toBe("generation-1");
    expect(transitions).toEqual([result]);
  });

  /** A client taking a snapshot and then one chat migration result with `extra`. */
  function transitionsFor(extra: {
    readonly sortsChats?: boolean;
  }): EpicStatusTransitionFrame[] {
    const transport = new FakeStreamClient(true);
    const transitions: EpicStatusTransitionFrame[] = [];
    new EpicStatusStreamClient({
      wsStreamClient: transport,
      epicId: "epic-1",
      callbacks: {
        onSnapshot: () => {},
        onTransition: (frame) => transitions.push(frame),
        onConnectionStatus: () => {},
      },
    });
    const session = transport.sessions[0];
    if (session === undefined) throw new Error("nothing subscribed");
    session.emit(
      {
        kind: "snapshot",
        authorityEpoch: "epoch",
        securityEpoch: 0,
        permissionRole: null,
        cloudSyncStatus: "connected",
        dirty: false,
        migration: null,
        deletion: { state: "none" },
        chatMigrationGeneration: "generation-1",
        hasBinaryPayload: false,
      },
      null,
    );
    session.emit(
      {
        kind: "chatMigrationResult",
        authorityEpoch: "epoch",
        generation: "generation-1",
        seq: 1,
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        exemptChatIds: [],
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
        hasBinaryPayload: false,
        ...extra,
      },
      null,
    );
    return transitions;
  }

  it("a frame stating sortsChats false is handed on with it", () => {
    const [frame] = transitionsFor({ sortsChats: false });

    expect(frame).toMatchObject({
      kind: "chatMigrationResult",
      sortsChats: false,
    });
  });

  it("a frame without sortsChats is handed on without it", () => {
    const [frame] = transitionsFor({});

    expect(frame?.kind).toBe("chatMigrationResult");
    expect(frame).not.toHaveProperty("sortsChats");
  });
});
