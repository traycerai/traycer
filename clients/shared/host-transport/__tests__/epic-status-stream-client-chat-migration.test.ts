import { describe, expect, it } from "vitest";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import {
  EpicStatusStreamClient,
  type EpicStatusSnapshotFrame,
  type EpicStatusTransitionFrame,
} from "../epic-status-stream-client";

describe("EpicStatusStreamClient chat migration", () => {
  it("keeps the snapshot's migration generation and hands on the chat migration's result whole, each unchecked chat with its reason", () => {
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
      chatCreateReadiness: "ready",
      uncheckedChatIds: [
        { ownerUserId: "owner-1", chatId: "chat-1", reason: "team" },
        { ownerUserId: "owner-1", chatId: "chat-3", reason: "no-evidence" },
        { ownerUserId: "owner-1", chatId: "chat-4", reason: "unreachable" },
      ],
      setAsideChatIds: [{ ownerUserId: "owner-1", chatId: "chat-2" }],
      counts: { labelled: 3, unchecked: 3, setAside: 1, waiting: 0 },
      hasBinaryPayload: false,
    } as const;
    session.emit(result, null);

    expect(snapshots[0]?.chatMigrationGeneration).toBe("generation-1");
    expect(transitions).toEqual([result]);
  });
});
