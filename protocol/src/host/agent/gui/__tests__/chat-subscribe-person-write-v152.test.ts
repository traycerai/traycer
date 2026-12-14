import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeServerFrameSchema,
  chatSubscribeV151,
  chatSubscribeV152,
  chatSubscribeV154,
  chatSubscribeV155,
  chatSubscribeV156,
  chatSubscribeV157,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
  CHAT_SUBSCRIBE_PERSON_WRITE_MINOR,
  CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR,
  chatSubscribeSupportsPersonWrite,
  chatSubscribeSupportsRetirementHold,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";

/**
 * `chat.subscribe@1.52`: the snapshot states the chat's committed kind and the
 * host's answer to a person's write, and `personWriteChanged` restates them.
 * Absent means the host does not say, so a value a reader cannot read decodes
 * as absent, never as `null` (which would read as "open").
 */

const recordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

const REFUSAL = {
  code: "CHAT_BEING_UPDATED",
  reason: "This chat is read-only until its update finishes.",
};

describe("the retirement hold on 1.55", () => {
  it("keeps the retirement, reactions, external-message, and proposal boundaries distinct", () => {
    expect([
      CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR,
      CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR,
      CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
      CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
    ]).toEqual([55, 56, 57, 58]);
    expect(chatSubscribeV155.schemaVersion).toEqual({ major: 1, minor: 55 });
  });

  it("is available only on the negotiated 1.55 line or later", () => {
    expect(chatSubscribeSupportsRetirementHold(null)).toBe(false);
    expect(chatSubscribeSupportsRetirementHold({ major: 1, minor: 54 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsRetirementHold({ major: 1, minor: 55 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsRetirementHold({ major: 2, minor: 55 })).toBe(
      false,
    );
  });
  it.each([null, { kind: "previous_run" }] as const)(
    "carries %s on snapshots and turn states",
    (retirementHold) => {
      const snapshot = chatSubscribeV155.serverFrameSchema.parse(
        snapshotFrame({ retirementHold }),
      );
      expect(asRecord(asRecord(snapshot).snapshot).retirementHold).toEqual(
        retirementHold,
      );
      const changed = chatSubscribeV155.serverFrameSchema.parse({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-1",
        runStatus: "running",
        activeTurn: null,
        retirementHold,
      });
      expect(asRecord(changed).retirementHold).toEqual(retirementHold);
    },
  );

  it("keeps account wait on the wire and strips it from normalized turn states", () => {
    const accountWait = {
      reason: "needs-sign-in",
      source: { providerId: "claude-code", profileId: "profile-1" },
    };
    const wire = chatSubscribeV155.serverFrameSchema.parse({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      runStatus: "running",
      activeTurn: null,
      accountWait,
      retirementHold: { kind: "previous_run" },
    });
    expect(asRecord(wire).accountWait).toEqual(accountWait);
    for (const schema of [
      openChatSubscribeWindowedServerFrameSchema,
      chatSubscribeWindowedServerFrameSchema,
      chatSubscribeServerFrameSchema,
    ]) {
      const normalized = asRecord(schema.parse(wire));
      expect(normalized).not.toHaveProperty("accountWait");
      expect(normalized.retirementHold).toEqual({ kind: "previous_run" });
    }
  });

  it("keeps account wait on 1.55–1.57 wire snapshots and turn states, then strips it from live normalization", () => {
    const accountWait = {
      reason: "needs-sign-in",
      source: { providerId: "claude-code", profileId: "profile-1" },
    };
    const retirementHold = { kind: "previous_run" };
    const contracts = [chatSubscribeV155, chatSubscribeV156, chatSubscribeV157];

    for (const contract of contracts) {
      const wireSnapshot = contract.serverFrameSchema.parse(
        snapshotFrame({ accountWait, retirementHold }),
      );
      const wireSnapshotBody = asRecord(asRecord(wireSnapshot).snapshot);
      expect(wireSnapshotBody.accountWait).toEqual(accountWait);
      expect(wireSnapshotBody.retirementHold).toEqual(retirementHold);

      const wireTurnState = contract.serverFrameSchema.parse({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: "chat-1",
        runStatus: "running",
        activeTurn: null,
        accountWait,
        retirementHold,
      });
      expect(asRecord(wireTurnState).accountWait).toEqual(accountWait);
      expect(asRecord(wireTurnState).retirementHold).toEqual(retirementHold);

      for (const liveSchema of [
        openChatSubscribeWindowedServerFrameSchema,
        chatSubscribeWindowedServerFrameSchema,
      ]) {
        const liveSnapshot = asRecord(liveSchema.parse(wireSnapshot));
        const liveSnapshotBody = asRecord(liveSnapshot.snapshot);
        expect(liveSnapshotBody).not.toHaveProperty("accountWait");
        expect(liveSnapshotBody.retirementHold).toEqual(retirementHold);

        const liveTurnState = asRecord(liveSchema.parse(wireTurnState));
        expect(liveTurnState).not.toHaveProperty("accountWait");
        expect(liveTurnState.retirementHold).toEqual(retirementHold);
      }
    }
  });

  it("leaves old hosts absent and rejects other kinds", () => {
    expect(
      asRecord(
        asRecord(chatSubscribeV155.serverFrameSchema.parse(snapshotFrame({})))
          .snapshot,
      ),
    ).not.toHaveProperty("retirementHold");
    expect(
      chatSubscribeV155.serverFrameSchema.safeParse(
        snapshotFrame({ retirementHold: { kind: "other" } }),
      ).success,
    ).toBe(false);
  });

  it("keeps the frozen 1.54 decoder free of the field", () => {
    expect(
      asRecord(
        asRecord(
          chatSubscribeV154.serverFrameSchema.parse(
            snapshotFrame({ retirementHold: { kind: "previous_run" } }),
          ),
        ).snapshot,
      ),
    ).not.toHaveProperty("retirementHold");
    const frame = chatSubscribeV154.serverFrameSchema.parse({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      runStatus: "running",
      activeTurn: null,
      retirementHold: { kind: "previous_run" },
    });
    expect(asRecord(frame)).not.toHaveProperty("retirementHold");
  });
});

function snapshotFrame(
  fields: Record<string, unknown>,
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
      ...fields,
    },
  };
}

/** The snapshot's own part of what 1.52 decoded from `fields`. */
function snapshotOf(fields: Record<string, unknown>): Record<string, unknown> {
  const decoded = chatSubscribeV152.serverFrameSchema.parse(
    snapshotFrame(fields),
  );
  return asRecord(asRecord(decoded).snapshot);
}

function changedFrame(
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "personWriteChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    ...fields,
  };
}

describe("the 1.52 snapshot's chatKind and personWriteRefusal", () => {
  it("decodes both keys when the host states them", () => {
    const snapshot = snapshotOf({
      chatKind: "agent",
      personWriteRefusal: REFUSAL,
    });

    expect(snapshot.chatKind).toBe("agent");
    expect(snapshot.personWriteRefusal).toEqual(REFUSAL);
  });

  it("decodes null as the host's own statement: no kind stated, and a write accepted", () => {
    const snapshot = snapshotOf({ chatKind: null, personWriteRefusal: null });

    expect(snapshot.chatKind).toBeNull();
    expect(snapshot.personWriteRefusal).toBeNull();
  });

  it("keeps both keys absent when the host states neither", () => {
    const snapshot = snapshotOf({});

    expect(Object.hasOwn(snapshot, "chatKind")).toBe(false);
    expect(Object.hasOwn(snapshot, "personWriteRefusal")).toBe(false);
  });

  it.each([
    ["an unknown kind", { chatKind: "robot" }, "chatKind"],
    [
      "a refusal with no code",
      { personWriteRefusal: { code: "" } },
      "personWriteRefusal",
    ],
    [
      "a refusal with no sentence",
      { personWriteRefusal: { code: "X", reason: "" } },
      "personWriteRefusal",
    ],
    [
      "a refusal that is a string",
      { personWriteRefusal: "no" },
      "personWriteRefusal",
    ],
  ])("decodes %s as absent, never as null", (_name, fields, key) => {
    const snapshot = snapshotOf(fields);

    expect(snapshot[key]).toBeUndefined();
    expect(snapshot[key]).not.toBeNull();
  });

  it("is read the same on the live and the windowed lines' snapshots", () => {
    const frame = snapshotFrame({
      chatKind: "thread",
      personWriteRefusal: null,
    });
    const windowed = asRecord(
      asRecord(chatSubscribeWindowedServerFrameSchema.parse(frame)).snapshot,
    );
    expect(windowed.chatKind).toBe("thread");
    expect(windowed.personWriteRefusal).toBeNull();
    expect(
      chatSubscribeServerFrameSchema.safeParse(
        changedFrame({
          chatKind: "bot",
          personWriteRefusal: null,
        }),
      ).success,
    ).toBe(true);
  });
});

describe("the personWriteChanged frame", () => {
  it("decodes at 1.52 with the kind and the refusal, null meaning none", () => {
    const stated = chatSubscribeV152.serverFrameSchema.parse(
      changedFrame({ chatKind: "agent", personWriteRefusal: REFUSAL }),
    );
    expect(stated).toMatchObject({
      kind: "personWriteChanged",
      chatKind: "agent",
      personWriteRefusal: REFUSAL,
    });

    const open = chatSubscribeV152.serverFrameSchema.parse(
      changedFrame({ chatKind: null, personWriteRefusal: null }),
    );
    expect(open).toMatchObject({ chatKind: null, personWriteRefusal: null });
  });

  it("is not a frame at 1.51, which rejects it", () => {
    expect(
      chatSubscribeV151.serverFrameSchema.safeParse(
        changedFrame({ chatKind: null, personWriteRefusal: null }),
      ).success,
    ).toBe(false);
  });

  it("states both fields: a frame that omits one, or carries one it cannot read, is not decoded as open", () => {
    expect(
      chatSubscribeV152.serverFrameSchema.safeParse(
        changedFrame({ chatKind: null }),
      ).success,
    ).toBe(false);
    expect(
      chatSubscribeV152.serverFrameSchema.safeParse(
        changedFrame({ chatKind: "robot", personWriteRefusal: null }),
      ).success,
    ).toBe(false);
  });
});

describe("the 1.51 line", () => {
  it("decodes a snapshot that carries the keys, with the keys gone", () => {
    const decoded = asRecord(
      chatSubscribeV151.serverFrameSchema.parse(
        snapshotFrame({ chatKind: "agent", personWriteRefusal: REFUSAL }),
      ),
    );
    const snapshot = asRecord(decoded.snapshot);

    expect(Object.hasOwn(snapshot, "chatKind")).toBe(false);
    expect(Object.hasOwn(snapshot, "personWriteRefusal")).toBe(false);
  });
});

describe("chatSubscribeSupportsPersonWrite", () => {
  it("starts at 1.52 on major 1, and never for no negotiation", () => {
    expect(CHAT_SUBSCRIBE_PERSON_WRITE_MINOR).toBe(52);
    expect(chatSubscribeSupportsPersonWrite({ major: 1, minor: 51 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsPersonWrite({ major: 1, minor: 52 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsPersonWrite({ major: 1, minor: 52 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsPersonWrite({ major: 2, minor: 52 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsPersonWrite(null)).toBe(false);
  });
});
