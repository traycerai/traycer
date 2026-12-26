import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { CHAT_ROLE_CHANGE_REASONS } from "@traycer/protocol/host/epic/chat-role-change";

const preview =
  hostRpcRegistry["epic.previewChatRoleChange"][1].versions[0].contract;
const change = hostRpcRegistry["epic.changeChatRole"][1].versions[0].contract;
const reparent = hostRpcRegistry["epic.reparentChat"][1];
const validChange = {
  kind: "change" as const,
  epicId: "epic-1",
  chatIds: ["chat-1"],
  place: { kind: "bot" as const },
};
const changeRequest = {
  ...validChange,
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  mark: "mark-1",
};
const validUndo = {
  kind: "undo" as const,
  epicId: "epic-1",
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  undoId: "undo-1",
};

describe("chat role change registered contracts", () => {
  it("refuses empty, duplicate and over-limit chat lists and accepts their neighbours", () => {
    for (const contract of [preview, change]) {
      const base = contract === preview ? validChange : changeRequest;
      expect(
        contract.requestSchema.safeParse({ ...base, chatIds: [] }).success,
      ).toBe(false);
      expect(
        contract.requestSchema.safeParse({
          ...base,
          chatIds: ["chat-1", "chat-1"],
        }).success,
      ).toBe(false);
      expect(
        contract.requestSchema.safeParse({
          ...base,
          chatIds: Array.from({ length: 201 }, (_, i) => `chat-${i}`),
        }).success,
      ).toBe(false);
      expect(
        contract.requestSchema.safeParse({
          ...base,
          chatIds: ["chat-1", "chat-2"],
        }).success,
      ).toBe(true);
      expect(
        contract.requestSchema.safeParse({
          ...base,
          chatIds: Array.from({ length: 200 }, (_, i) => `chat-${i}`),
        }).success,
      ).toBe(true);
    }
  });

  it("requires the selected bot for worker and thread places", () => {
    for (const contract of [preview, change]) {
      const base = contract === preview ? validChange : changeRequest;
      for (const kind of ["agent", "thread"] as const) {
        expect(
          contract.requestSchema.safeParse({ ...base, place: { kind } })
            .success,
        ).toBe(false);
        expect(
          contract.requestSchema.safeParse({
            ...base,
            place: { kind, botChatId: "bot-1" },
          }).success,
        ).toBe(true);
      }
    }
  });

  it("requires marks and request ids for changes, and ids for undos", () => {
    const { mark: _mark, ...changeWithoutMark } = changeRequest;
    const { requestId: _requestId, ...changeWithoutRequestId } = changeRequest;
    const { requestId: _undoRequestId, ...undoWithoutRequestId } = validUndo;
    const { undoId: _undoId, ...undoWithoutUndoId } = validUndo;
    expect(change.requestSchema.safeParse(changeWithoutMark).success).toBe(
      false,
    );
    expect(change.requestSchema.safeParse(changeWithoutRequestId).success).toBe(
      false,
    );
    expect(
      change.requestSchema.safeParse({
        ...changeRequest,
        requestId: "not-a-uuid",
      }).success,
    ).toBe(false);
    expect(change.requestSchema.safeParse(changeRequest).success).toBe(true);
    expect(change.requestSchema.safeParse(undoWithoutRequestId).success).toBe(
      false,
    );
    expect(change.requestSchema.safeParse(undoWithoutUndoId).success).toBe(
      false,
    );
    expect(change.requestSchema.safeParse(validUndo).success).toBe(true);
  });

  it("round trips every reason and result status with service connection kinds", () => {
    const connections = ["channel", "trigger", "conversation"].map((kind) => ({
      provider: "service-x",
      kind,
    }));
    for (const reason of CHAT_ROLE_CHANGE_REASONS) {
      const previewAnswer = {
        kind: "change",
        mark: null,
        maxChats: 200,
        stopped: { reason, connections },
        chats: [{ chatId: "chat-1", status: "refused", reason, connections }],
      };
      expect(
        preview.responseSchema.parse(JSON.parse(JSON.stringify(previewAnswer))),
      ).toEqual(previewAnswer);
      const changeAnswer = {
        stopped: { reason, connections },
        results: [{ chatId: "chat-1", status: "refused", reason, connections }],
        undo: null,
      };
      expect(
        change.responseSchema.parse(JSON.parse(JSON.stringify(changeAnswer))),
      ).toEqual(changeAnswer);
    }
    const previewStatuses = [
      {
        chatId: "can-change",
        status: "can-change",
        workers: 0,
        threadsToBots: 1,
        threadsKept: 2,
      },
      { chatId: "already-there", status: "already-there" },
      { chatId: "refused", status: "refused", reason: "busy", connections },
    ];
    const previewStatusAnswer = {
      kind: "change",
      mark: "mark-1",
      maxChats: 200,
      stopped: null,
      chats: previewStatuses,
    };
    expect(
      preview.responseSchema.parse(
        JSON.parse(JSON.stringify(previewStatusAnswer)),
      ),
    ).toEqual(previewStatusAnswer);
    const statuses = [
      "changed",
      "already-there",
      "refused",
      "not-tried",
      "not-known",
    ] as const;
    const results = statuses.map((status) =>
      status === "refused"
        ? { chatId: status, status, reason: "busy", connections: [] }
        : { chatId: status, status },
    );
    const answer = {
      stopped: null,
      results,
      undo: { undoId: "undo-1", until: 10 },
    };
    expect(
      change.responseSchema.parse(JSON.parse(JSON.stringify(answer))),
    ).toEqual(answer);
  });

  it("keeps a result for every chat when a change is stopped and accepts an expired undo", () => {
    const stopped = {
      stopped: {
        reason: "connected",
        connections: [{ provider: "slack", kind: "channel" }],
      },
      results: [
        {
          chatId: "chat-1",
          status: "refused",
          reason: "connected",
          connections: [{ provider: "slack", kind: "channel" }],
        },
        { chatId: "chat-2", status: "not-tried" },
      ],
      undo: null,
    };
    expect(change.responseSchema.parse(stopped)).toEqual(stopped);
    const expired = {
      stopped: { reason: "undo-over", connections: [] },
      results: [],
      undo: null,
    };
    expect(change.responseSchema.parse(expired)).toEqual(expired);
  });

  it("preserves unknown reasons and services alongside readable results", () => {
    const answer = {
      stopped: null,
      results: [
        {
          chatId: "chat-1",
          status: "refused",
          reason: "future-reason",
          connections: [{ provider: "future-service", kind: "channel" }],
        },
        { chatId: "chat-2", status: "changed" },
      ],
      undo: null,
    };
    expect(
      change.responseSchema.parse(JSON.parse(JSON.stringify(answer))),
    ).toEqual(answer);
    const previewAnswer = {
      kind: "change",
      mark: "mark-1",
      maxChats: 200,
      stopped: null,
      chats: [
        {
          chatId: "chat-1",
          status: "refused",
          reason: "future-reason",
          connections: [{ provider: "future-service", kind: "channel" }],
        },
        { chatId: "chat-2", status: "already-there" },
      ],
    };
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(previewAnswer))),
    ).toEqual(previewAnswer);
  });

  it("round trips supported changes and accepts a preview stopped before any mark", () => {
    const supported = {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "agent", to: "agent" },
        { from: "bot", to: "agent" },
      ],
      undo: true,
    };
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(supported))),
    ).toEqual(supported);
    const stopped = {
      kind: "change",
      mark: null,
      maxChats: 200,
      stopped: {
        reason: "connected",
        connections: [{ provider: "slack", kind: "channel" }],
      },
      chats: [
        {
          chatId: "chat-1",
          status: "refused",
          reason: "connected",
          connections: [{ provider: "slack", kind: "channel" }],
        },
      ],
    };
    expect(preview.responseSchema.parse(stopped)).toEqual(stopped);
  });

  it("round trips the three nonnegative integer counts and refuses negative or fractional counts", () => {
    const result = {
      chatId: "chat-1",
      status: "can-change",
      workers: 2,
      threadsToBots: 3,
      threadsKept: 4,
    };
    const answer = {
      kind: "change",
      mark: "mark-1",
      maxChats: 200,
      stopped: null,
      chats: [result],
    };
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(answer))),
    ).toEqual(answer);
    for (const field of ["workers", "threadsToBots", "threadsKept"] as const) {
      expect(
        preview.responseSchema.safeParse({
          ...answer,
          chats: [{ ...result, [field]: -1 }],
        }).success,
      ).toBe(false);
      expect(
        preview.responseSchema.safeParse({
          ...answer,
          chats: [{ ...result, [field]: 1.5 }],
        }).success,
      ).toBe(false);
    }
  });

  it("keeps the new requests distinct from both reparent versions and preserves reparent 1.0 to 1.1", () => {
    const reparent10 = reparent.versions[0].contract;
    const reparent11 = reparent.versions[1].contract;
    expect(reparent.latestMinor).toBe(1);
    expect(reparent10.requestSchema.safeParse(validChange).success).toBe(false);
    expect(reparent11.requestSchema.safeParse(validChange).success).toBe(false);
    expect(
      preview.requestSchema.safeParse({
        epicId: "epic-1",
        chatId: "chat-1",
        newParentId: "bot-1",
      }).success,
    ).toBe(false);
    expect(
      change.requestSchema.safeParse({
        epicId: "epic-1",
        chatId: "chat-1",
        newParentId: "bot-1",
      }).success,
    ).toBe(false);
    const legacyRequest = {
      epicId: "epic-1",
      chatId: "chat-1",
      newParentId: null,
    };
    expect(reparent10.requestSchema.parse(legacyRequest)).toEqual(
      legacyRequest,
    );
    const upgrade = reparent.versions[1].upgradeFromPreviousVersion;
    expect(upgrade?.upgradeRequest(legacyRequest)).toEqual(legacyRequest);
    const promoted = { ...legacyRequest, threadAction: "promote" };
    expect(reparent11.requestSchema.safeParse(promoted).success).toBe(true);
    expect(reparent11.responseSchema.parse({ updated: true })).toEqual({
      updated: true,
    });
  });

  it("registers both methods as optional and off the released floor", () => {
    for (const method of [
      "epic.previewChatRoleChange",
      "epic.changeChatRole",
    ] as const) {
      expect(hostRpcRegistry[method].degrade).toEqual({ kind: "unsupported" });
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    }
  });
});
