import { describe, expect, it } from "vitest";
import { z } from "zod";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  CHAT_KIND_CONFLICT_CODE,
  CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR,
  chatSubscribeSupportsAccessPublication,
  chatSubscribeV162,
  chatSubscribeV163,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { selectStreamSubscribeVersion } from "@traycer/protocol/host-transport/remote/stream-codec";

const recordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

const ACCESS_PUBLICATION_FIELDS = {
  chatRole: { kind: "bot" as const },
  accessVerdict: { kind: "allowed" as const },
  publication: { kind: "published" as const },
};

function snapshotFrame(
  extraFields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: {
      chat: {
        parentId: null,
        id: "chat-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 0,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [], events: [] },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
      ...extraFields,
    },
  };
}

function changedFrame(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "accessPublicationChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    ...fields,
  };
}

describe("chat.subscribe@1.63 access and publication contract", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];

  it("registers 1.63 at the ceiling and restricts support to >= 1.63 on major 1", () => {
    expect(CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR).toBe(63);
    expect(CHAT_KIND_CONFLICT_CODE).toBe("CHAT_KIND_CONFLICT");
    expect(line.latestMinor).toBe(63);
    expect(line.versions[62].contract).toBe(chatSubscribeV162);
    expect(line.versions[63].contract).toBe(chatSubscribeV163);
    expect(chatSubscribeV163.schemaVersion).toEqual({ major: 1, minor: 63 });

    expect(chatSubscribeSupportsAccessPublication(null)).toBe(false);
    expect(
      chatSubscribeSupportsAccessPublication({ major: 1, minor: 62 }),
    ).toBe(false);
    expect(
      chatSubscribeSupportsAccessPublication({ major: 2, minor: 63 }),
    ).toBe(false);
    expect(
      chatSubscribeSupportsAccessPublication({ major: 1, minor: 63 }),
    ).toBe(true);
    expect(
      chatSubscribeSupportsAccessPublication({ major: 1, minor: 64 }),
    ).toBe(true);
  });

  it("requires chatRole, accessVerdict, and publication on 1.63 snapshots", () => {
    const valid = chatSubscribeV163.serverFrameSchema.parse(
      snapshotFrame(ACCESS_PUBLICATION_FIELDS),
    );
    const snapshot = asRecord(asRecord(valid).snapshot);
    expect(snapshot.chatRole).toEqual(ACCESS_PUBLICATION_FIELDS.chatRole);
    expect(snapshot.accessVerdict).toEqual(
      ACCESS_PUBLICATION_FIELDS.accessVerdict,
    );
    expect(snapshot.publication).toEqual(ACCESS_PUBLICATION_FIELDS.publication);

    expect(
      chatSubscribeV163.serverFrameSchema.safeParse(snapshotFrame({})).success,
    ).toBe(false);
    for (const omittedKey of [
      "chatRole",
      "accessVerdict",
      "publication",
    ] as const) {
      const partial: Record<string, unknown> = {
        ...ACCESS_PUBLICATION_FIELDS,
      };
      delete partial[omittedKey];
      expect(
        chatSubscribeV163.serverFrameSchema.safeParse(snapshotFrame(partial))
          .success,
      ).toBe(false);
    }

    const v162Decoded = asRecord(
      asRecord(
        chatSubscribeV162.serverFrameSchema.parse(
          snapshotFrame(ACCESS_PUBLICATION_FIELDS),
        ),
      ).snapshot,
    );
    expect(Object.hasOwn(v162Decoded, "chatRole")).toBe(false);
    expect(Object.hasOwn(v162Decoded, "accessVerdict")).toBe(false);
    expect(Object.hasOwn(v162Decoded, "publication")).toBe(false);
  });

  it("accepts accessPublicationChanged at 1.63 and rejects it at 1.62", () => {
    const conflictFrame = changedFrame({
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "refused", code: "conflict" },
      publication: { kind: "conflict", cloudKind: "agent" },
    });
    expect(
      chatSubscribeV163.serverFrameSchema.parse(conflictFrame),
    ).toMatchObject(conflictFrame);
    expect(
      chatSubscribeV162.serverFrameSchema.safeParse(conflictFrame).success,
    ).toBe(false);

    const unavailableFrame = changedFrame({
      chatRole: {
        kind: "historical",
        historical: { state: "unchecked", reason: "team" },
      },
      accessVerdict: { kind: "unavailable", reason: "older-host" },
      publication: { kind: "unavailable", reason: "read-error" },
    });
    expect(
      chatSubscribeV163.serverFrameSchema.parse(unavailableFrame),
    ).toMatchObject(unavailableFrame);
  });

  it("strips snapshot access/publication keys below 1.63 and preserves them at >= 1.63", () => {
    const negotiatedV163 = selectStreamSubscribeVersion(
      { major: 1, minor: line.latestMinor },
      chatSubscribeV163.schemaVersion,
    );
    expect(negotiatedV163).toEqual({ major: 1, minor: 63 });

    const liveSnapshot: ProjectedChatSubscribeServerFrame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      snapshot: asRecord(
        snapshotFrame({
          chatRole: { kind: "thread" },
          accessVerdict: { kind: "refused", code: "not-owner" },
          publication: {
            kind: "owed",
            reason: "pending-upload",
            disposition: "retryable",
          },
        }).snapshot,
      ),
    };

    for (const oldVersion of [null, { major: 1, minor: 62 }] as const) {
      const projectedOld = projectChatServerFrameForVersion(
        liveSnapshot,
        oldVersion,
      );
      const oldSnapshot = asRecord(asRecord(projectedOld).snapshot);
      expect(Object.hasOwn(oldSnapshot, "chatRole")).toBe(false);
      expect(Object.hasOwn(oldSnapshot, "accessVerdict")).toBe(false);
      expect(Object.hasOwn(oldSnapshot, "publication")).toBe(false);
      expect(
        chatSubscribeV162.serverFrameSchema.parse(projectedOld),
      ).toBeTruthy();
    }

    const projectedCurrent = projectChatServerFrameForVersion(
      liveSnapshot,
      negotiatedV163,
    );
    expect(projectedCurrent).toBe(liveSnapshot);
    expect(
      chatSubscribeV163.serverFrameSchema.parse(projectedCurrent),
    ).toMatchObject({
      snapshot: {
        chatRole: { kind: "thread" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: {
          kind: "owed",
          reason: "pending-upload",
          disposition: "retryable",
        },
      },
    });

    const projectedFuture = projectChatServerFrameForVersion(liveSnapshot, {
      major: 1,
      minor: 64,
    });
    expect(projectedFuture).toBe(liveSnapshot);

    const withoutFields: ProjectedChatSubscribeServerFrame = {
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      snapshot: asRecord(snapshotFrame({}).snapshot),
    };
    expect(
      projectChatServerFrameForVersion(withoutFields, {
        major: 1,
        minor: 62,
      }),
    ).toBe(withoutFields);
  });
});
