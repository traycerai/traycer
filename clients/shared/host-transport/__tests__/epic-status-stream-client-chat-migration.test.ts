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

  it("hands on the kind an exempt entry states, and a null for one that states none", () => {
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
        kind: "chatMigrationResult",
        authorityEpoch: "epoch",
        generation: "generation-1",
        seq: 5,
        runId: 3,
        quiet: false,
        outcome: "waiting-for-next-open",
        reason: null,
        kindlessAreUpdating: true,
        exemptChatIds: [
          { ownerUserId: "owner-1", chatId: "chat-agent", kind: "agent" },
          { ownerUserId: "owner-1", chatId: "chat-bot", kind: "bot" },
          { ownerUserId: "owner-1", chatId: "chat-plain" },
        ],
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 3 },
        hasBinaryPayload: false,
      },
      null,
    );

    expect(
      transitions.map((frame) =>
        frame.kind === "chatMigrationResult"
          ? frame.exemptChatIds.map((entry) => [
              entry.chatId,
              entry.kind ?? null,
            ])
          : null,
      ),
    ).toEqual([
      [
        ["chat-agent", "agent"],
        ["chat-bot", "bot"],
        ["chat-plain", null],
      ],
    ]);
  });
});
