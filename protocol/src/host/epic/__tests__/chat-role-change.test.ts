import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  CHAT_ROLE_CHANGE_REASONS,
  roleChangePreviewFor,
  roleChangeResultsFor,
} from "@traycer/protocol/host/epic/chat-role-change";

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
const connection = { provider: "slack", kind: "channel" as const };
const zeroCounts = {
  workers: 0,
  threadsToBots: 0,
  archivedThreadsToBots: 0,
  threadsMovedUp: 0,
};

type TopologyCounts = {
  readonly workers: number;
  readonly threadsToBots: number;
  readonly archivedThreadsToBots: number;
  readonly threadsMovedUp: number;
};

function previewChangeAnswer(input: {
  readonly epicId?: string;
  readonly mark?: string | null;
  readonly stopped?: {
    readonly reason: string;
    readonly connections: readonly object[];
  } | null;
  readonly chats?: readonly object[];
}) {
  return {
    kind: "change" as const,
    epicId: input.epicId ?? "epic-1",
    mark: input.mark === undefined ? "mark-1" : input.mark,
    maxChats: 200,
    stopped: input.stopped ?? null,
    chats: input.chats ?? [{ chatId: "chat-1", status: "already-there" }],
  };
}

function canChange(chatId: string, counts: TopologyCounts) {
  return { chatId, status: "can-change" as const, ...counts };
}

describe("chat role change registered contracts", () => {
  it("requires a task id on supported requests", () => {
    expect(preview.requestSchema.safeParse({ kind: "supported" }).success).toBe(
      false,
    );
    expect(
      preview.requestSchema.safeParse({ kind: "supported", epicId: "" })
        .success,
    ).toBe(false);
    const supported = { kind: "supported", epicId: "epic-a" };
    expect(preview.requestSchema.parse(supported)).toEqual(supported);
  });

  it("requires and preserves the task id on change previews", () => {
    const { epicId: _epicId, ...answerWithoutTask } = previewChangeAnswer({});
    expect(preview.responseSchema.safeParse(answerWithoutTask).success).toBe(
      false,
    );
    const first = preview.responseSchema.parse(
      previewChangeAnswer({ epicId: "epic-a" }),
    );
    const second = preview.responseSchema.parse(
      previewChangeAnswer({ epicId: "epic-b" }),
    );
    expect(JSON.parse(JSON.stringify([first, second]))).toEqual([
      previewChangeAnswer({ epicId: "epic-a" }),
      previewChangeAnswer({ epicId: "epic-b" }),
    ]);
  });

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

  it("requires the bot of a worker place, and the bot and parent of a thread place", () => {
    for (const contract of [preview, change]) {
      const base = contract === preview ? validChange : changeRequest;
      for (const place of [
        { kind: "agent" },
        { kind: "thread", parentChatId: "bot-1" },
        { kind: "thread", botChatId: "bot-1" },
        { kind: "thread", botChatId: "bot-1", parentChatId: "" },
      ]) {
        expect(
          contract.requestSchema.safeParse({ ...base, place }).success,
        ).toBe(false);
      }
      for (const place of [
        { kind: "agent", botChatId: "bot-1" },
        { kind: "thread", botChatId: "bot-1", parentChatId: "bot-1" },
        { kind: "thread", botChatId: "bot-1", parentChatId: "thread-1" },
      ]) {
        expect(contract.requestSchema.parse({ ...base, place })).toEqual({
          ...base,
          place,
        });
      }
    }
  });

  it("requires marks and UUID request ids for changes, and ids for undos", () => {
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

  it("round trips every reason and each valid preview and change result status", () => {
    const connections = ["channel", "trigger", "conversation"].map((kind) => ({
      provider: "service-x",
      kind,
    }));
    for (const reason of CHAT_ROLE_CHANGE_REASONS) {
      const stopped = { reason, connections };
      const previewAnswer = previewChangeAnswer({
        mark: null,
        stopped,
        chats: [{ chatId: "chat-1", status: "refused", reason, connections }],
      });
      expect(
        preview.responseSchema.parse(JSON.parse(JSON.stringify(previewAnswer))),
      ).toEqual(previewAnswer);
      const changeAnswer = {
        stopped,
        results: [{ chatId: "chat-1", status: "refused", reason, connections }],
        undo: null,
      };
      expect(
        change.responseSchema.parse(JSON.parse(JSON.stringify(changeAnswer))),
      ).toEqual(changeAnswer);
    }

    const previewAnswer = previewChangeAnswer({
      chats: [
        canChange("can-change", zeroCounts),
        { chatId: "already-there", status: "already-there" },
        {
          chatId: "refused",
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
    });
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(previewAnswer))),
    ).toEqual(previewAnswer);

    const results = [
      { chatId: "changed", status: "changed" },
      { chatId: "already-there", status: "already-there" },
      { chatId: "refused", status: "refused", reason: "busy", connections: [] },
      { chatId: "not-known", status: "not-known" },
    ];
    const changed = {
      stopped: null,
      results,
      undo: { undoId: "undo-1", until: 10 },
    };
    expect(
      change.responseSchema.parse(JSON.parse(JSON.stringify(changed))),
    ).toEqual(changed);
    const stopped = {
      stopped: { reason: "connected", connections: [connection] },
      results: [
        {
          chatId: "chat-1",
          status: "refused",
          reason: "connected",
          connections: [connection],
        },
        { chatId: "chat-2", status: "not-tried" },
      ],
      undo: null,
    };
    expect(
      change.responseSchema.parse(JSON.parse(JSON.stringify(stopped))),
    ).toEqual(stopped);
  });

  it("round trips all four topology counts with their distinct meanings", () => {
    const botToWorker = canChange("bot-worker", {
      workers: 3,
      threadsToBots: 1,
      archivedThreadsToBots: 2,
      threadsMovedUp: 0,
    });
    const botWithActiveThreads = canChange("bot-active", {
      workers: 3,
      threadsToBots: 3,
      archivedThreadsToBots: 0,
      threadsMovedUp: 0,
    });
    const threadToWorker = canChange("thread-worker", {
      workers: 0,
      threadsToBots: 0,
      archivedThreadsToBots: 0,
      threadsMovedUp: 2,
    });
    const threadToBot = canChange("thread-bot", zeroCounts);
    const answer = previewChangeAnswer({
      chats: [botToWorker, botWithActiveThreads, threadToWorker, threadToBot],
    });
    const parsed = preview.responseSchema.parse(
      JSON.parse(JSON.stringify(answer)),
    );
    expect(parsed).toEqual(answer);
  });

  it("refuses a missing, negative or fractional topology count", () => {
    const row = {
      ...canChange("chat-1", {
        workers: 1,
        threadsToBots: 2,
        archivedThreadsToBots: 3,
        threadsMovedUp: 4,
      }),
    };
    const answer = previewChangeAnswer({ chats: [row] });
    for (const field of [
      "workers",
      "threadsToBots",
      "archivedThreadsToBots",
      "threadsMovedUp",
    ] as const) {
      const missing = Object.fromEntries(
        Object.entries(row).filter(([key]) => key !== field),
      );
      expect(
        preview.responseSchema.safeParse({ ...answer, chats: [missing] })
          .success,
      ).toBe(false);
      expect(
        preview.responseSchema.safeParse({
          ...answer,
          chats: [{ ...row, [field]: -1 }],
        }).success,
      ).toBe(false);
      expect(
        preview.responseSchema.safeParse({
          ...answer,
          chats: [{ ...row, [field]: 1.5 }],
        }).success,
      ).toBe(false);
    }
  });

  it("requires a mark when the preview is not stopped", () => {
    expect(
      preview.responseSchema.safeParse(
        previewChangeAnswer({ mark: null, stopped: null }),
      ).success,
    ).toBe(false);
    expect(
      preview.responseSchema.parse(
        previewChangeAnswer({ mark: "mark-1", stopped: null }),
      ).kind,
    ).toBe("change");
  });

  it("rejects a preview mark together with stopped and accepts the stopped neighbour", () => {
    const stopped = { reason: "connected", connections: [connection] };
    expect(
      preview.responseSchema.safeParse(
        previewChangeAnswer({ mark: "mark-1", stopped }),
      ).success,
    ).toBe(false);
    expect(
      preview.responseSchema.parse(previewChangeAnswer({ mark: null, stopped }))
        .kind,
    ).toBe("change");
  });

  it("rejects duplicate preview chats and accepts distinct rows", () => {
    const duplicate = [
      { chatId: "chat-1", status: "already-there" },
      { chatId: "chat-1", status: "refused", reason: "busy", connections: [] },
    ];
    expect(
      preview.responseSchema.safeParse(
        previewChangeAnswer({ chats: duplicate }),
      ).success,
    ).toBe(false);
    expect(
      preview.responseSchema.parse(
        previewChangeAnswer({
          chats: [
            { chatId: "chat-1", status: "already-there" },
            { chatId: "chat-2", status: "already-there" },
          ],
        }),
      ).kind,
    ).toBe("change");
  });

  it("refuses 201 preview rows and accepts 200", () => {
    expect(
      preview.responseSchema.safeParse(
        previewChangeAnswer({
          chats: Array.from({ length: 201 }, (_, i) => ({
            chatId: `chat-${i}`,
            status: "already-there",
          })),
        }),
      ).success,
    ).toBe(false);
    expect(
      preview.responseSchema.parse(
        previewChangeAnswer({
          chats: Array.from({ length: 200 }, (_, i) => ({
            chatId: `chat-${i}`,
            status: "already-there",
          })),
        }),
      ).kind,
    ).toBe("change");
  });

  it("rejects duplicate change results and accepts distinct rows", () => {
    const changed = { chatId: "chat-1", status: "changed" };
    const base = { stopped: null, results: [changed], undo: null };
    expect(
      change.responseSchema.safeParse({
        ...base,
        results: [changed, { chatId: "chat-1", status: "already-there" }],
      }).success,
    ).toBe(false);
    expect(
      change.responseSchema.parse({
        ...base,
        results: [changed, { chatId: "chat-2", status: "already-there" }],
      }),
    ).toEqual({
      ...base,
      results: [changed, { chatId: "chat-2", status: "already-there" }],
    });
  });

  it("refuses 201 change results and accepts 200", () => {
    const base = {
      stopped: null,
      results: [{ chatId: "chat-1", status: "changed" }],
      undo: null,
    };
    expect(
      change.responseSchema.safeParse({
        ...base,
        results: Array.from({ length: 201 }, (_, i) => ({
          chatId: `chat-${i}`,
          status: "already-there",
        })),
      }).success,
    ).toBe(false);
    expect(
      change.responseSchema.parse({
        ...base,
        results: Array.from({ length: 200 }, (_, i) => ({
          chatId: `chat-${i}`,
          status: "already-there",
        })),
      }).results,
    ).toHaveLength(200);
  });

  it("rejects a changed row when the whole change is stopped", () => {
    const stopped = { reason: "connected", connections: [connection] };
    const changed = { chatId: "chat-1", status: "changed" };
    expect(
      change.responseSchema.safeParse({
        stopped,
        results: [changed],
        undo: null,
      }).success,
    ).toBe(false);
    const accepted = { stopped: null, results: [changed], undo: null };
    expect(change.responseSchema.parse(accepted)).toEqual(accepted);
  });

  it("rejects an undo attached to a stopped change and accepts stopped without undo", () => {
    const stopped = { reason: "connected", connections: [connection] };
    const refused = {
      chatId: "chat-1",
      status: "refused",
      reason: "connected",
      connections: [connection],
    };
    expect(
      change.responseSchema.safeParse({
        stopped,
        results: [refused],
        undo: { undoId: "undo-1", until: 10 },
      }).success,
    ).toBe(false);
    const accepted = { stopped, results: [refused], undo: null };
    expect(change.responseSchema.parse(accepted)).toEqual(accepted);
  });

  it("allows not-tried only on a stopped change", () => {
    const notTried = { chatId: "chat-1", status: "not-tried" };
    expect(
      change.responseSchema.safeParse({
        stopped: null,
        results: [notTried],
        undo: null,
      }).success,
    ).toBe(false);
    const accepted = {
      stopped: { reason: "connected", connections: [connection] },
      results: [notTried],
      undo: null,
    };
    expect(change.responseSchema.parse(accepted)).toEqual(accepted);
  });

  it("requires a changed result for an undo and accepts undo-over without rows", () => {
    expect(
      change.responseSchema.safeParse({
        stopped: null,
        results: [{ chatId: "chat-1", status: "already-there" }],
        undo: { undoId: "undo-1", until: 10 },
      }).success,
    ).toBe(false);
    const accepted = {
      stopped: null,
      results: [{ chatId: "chat-1", status: "changed" }],
      undo: { undoId: "undo-1", until: 10 },
    };
    expect(change.responseSchema.parse(accepted)).toEqual(accepted);
    const expired = {
      stopped: { reason: "undo-over", connections: [] },
      results: [],
      undo: null,
    };
    expect(change.responseSchema.parse(expired)).toEqual(expired);
  });

  it("preserves unknown reasons and services beside readable preview and change results", () => {
    const unknown = {
      chatId: "chat-1",
      status: "refused",
      reason: "future-reason",
      connections: [{ provider: "future-service", kind: "channel" }],
    };
    const previewAnswer = previewChangeAnswer({
      chats: [unknown, { chatId: "chat-2", status: "already-there" }],
    });
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(previewAnswer))),
    ).toEqual(previewAnswer);
    const answer = {
      stopped: null,
      results: [unknown, { chatId: "chat-2", status: "changed" }],
      undo: null,
    };
    expect(
      change.responseSchema.parse(JSON.parse(JSON.stringify(answer))),
    ).toEqual(answer);
  });

  it("reads only an exact task and chat set from a change preview", () => {
    const parsedRequest = preview.requestSchema.parse({
      kind: "change",
      epicId: "epic-a",
      chatIds: ["chat-a", "chat-b"],
      place: { kind: "bot" },
    });
    if (parsedRequest.kind !== "change")
      throw new Error("expected a change request");
    const request = parsedRequest;
    const answer = preview.responseSchema.parse(
      previewChangeAnswer({
        epicId: "epic-a",
        chats: [
          { chatId: "chat-b", status: "already-there" },
          { chatId: "chat-a", status: "already-there" },
        ],
      }),
    );
    expect(roleChangePreviewFor(request, answer)).toEqual(answer);
    expect(
      roleChangePreviewFor(
        request,
        preview.responseSchema.parse(
          previewChangeAnswer({
            epicId: "epic-b",
            chats: [
              { chatId: "chat-a", status: "already-there" },
              { chatId: "chat-b", status: "already-there" },
            ],
          }),
        ),
      ),
    ).toBeNull();
    expect(
      roleChangePreviewFor(
        request,
        preview.responseSchema.parse(
          previewChangeAnswer({
            epicId: "epic-a",
            chats: [{ chatId: "chat-a", status: "already-there" }],
          }),
        ),
      ),
    ).toBeNull();
    expect(
      roleChangePreviewFor(
        request,
        preview.responseSchema.parse(
          previewChangeAnswer({
            epicId: "epic-a",
            chats: [
              { chatId: "chat-a", status: "already-there" },
              { chatId: "chat-c", status: "already-there" },
            ],
          }),
        ),
      ),
    ).toBeNull();
    expect(
      roleChangePreviewFor(
        request,
        preview.responseSchema.parse({
          kind: "supported",
          changes: [{ from: "bot", to: "agent" }],
          undo: true,
        }),
      ),
    ).toBeNull();
  });

  it("returns ordered results, supplies missing statuses and rejects foreign answer rows", () => {
    const reversed = change.responseSchema.parse({
      stopped: null,
      results: [
        { chatId: "chat-b", status: "already-there" },
        { chatId: "chat-a", status: "changed" },
      ],
      undo: null,
    });
    expect(
      roleChangeResultsFor(["chat-a", "chat-b"], reversed, "change"),
    ).toEqual([
      { chatId: "chat-a", status: "changed" },
      { chatId: "chat-b", status: "already-there" },
    ]);
    const partial = change.responseSchema.parse({
      stopped: null,
      results: [{ chatId: "chat-b", status: "changed" }],
      undo: null,
    });
    expect(
      roleChangeResultsFor(["chat-a", "chat-b"], partial, "change"),
    ).toEqual([
      { chatId: "chat-a", status: "not-known" },
      { chatId: "chat-b", status: "changed" },
    ]);
    const stoppedUndo = change.responseSchema.parse({
      stopped: { reason: "undo-over", connections: [] },
      results: [],
      undo: null,
    });
    expect(
      roleChangeResultsFor(["chat-a", "chat-b"], stoppedUndo, "undo"),
    ).toEqual([
      { chatId: "chat-a", status: "not-tried" },
      { chatId: "chat-b", status: "not-tried" },
    ]);
    const foreign = change.responseSchema.parse({
      stopped: null,
      results: [
        { chatId: "chat-a", status: "changed" },
        { chatId: "not-asked", status: "already-there" },
      ],
      undo: null,
    });
    expect(
      roleChangeResultsFor(["chat-a", "chat-b"], foreign, "change"),
    ).toEqual([
      { chatId: "chat-a", status: "not-known" },
      { chatId: "chat-b", status: "not-known" },
    ]);
  });

  it("keeps an undo's results when it also names chats that went along", () => {
    const answer = change.responseSchema.parse({
      stopped: null,
      results: [
        { chatId: "thread-of-a", status: "changed" },
        { chatId: "bot-b", status: "changed" },
        { chatId: "bot-a", status: "changed" },
      ],
      undo: null,
    });
    expect(roleChangeResultsFor(["bot-a", "bot-b"], answer, "undo")).toEqual([
      { chatId: "bot-a", status: "changed" },
      { chatId: "bot-b", status: "changed" },
      { chatId: "thread-of-a", status: "changed" },
    ]);

    const stopped = change.responseSchema.parse({
      stopped: { reason: "busy", connections: [] },
      results: [
        {
          chatId: "thread-of-a",
          status: "refused",
          reason: "busy",
          connections: [],
        },
      ],
      undo: null,
    });
    expect(roleChangeResultsFor(["bot-a"], stopped, "undo")).toEqual([
      { chatId: "bot-a", status: "not-tried" },
      {
        chatId: "thread-of-a",
        status: "refused",
        reason: "busy",
        connections: [],
      },
    ]);
    expect(roleChangeResultsFor(["bot-a", "bot-b"], answer, "change")).toEqual([
      { chatId: "bot-a", status: "not-known" },
      { chatId: "bot-b", status: "not-known" },
    ]);
  });

  it("keeps whole-request circles consistent in either requested order", () => {
    for (const { reason, place } of [
      {
        reason: "under-itself",
        place: { kind: "agent", botChatId: "bot-under-A" },
      },
      { reason: "picked-together", place: { kind: "agent", botChatId: "A" } },
      {
        reason: "under-itself",
        place: {
          kind: "thread",
          botChatId: "bot-1",
          parentChatId: "thread-under-A",
        },
      },
      {
        reason: "picked-together",
        place: { kind: "thread", botChatId: "bot-1", parentChatId: "A" },
      },
    ]) {
      expect(
        preview.requestSchema.parse({
          kind: "change",
          epicId: "epic-1",
          chatIds: ["A", "W"],
          place,
        }),
      ).toEqual({
        kind: "change",
        epicId: "epic-1",
        chatIds: ["A", "W"],
        place,
      });
      const answer = change.responseSchema.parse({
        stopped: { reason, connections: [] },
        results: [
          { chatId: "A", status: "refused", reason, connections: [] },
          { chatId: "W", status: "not-tried" },
        ],
        undo: null,
      });
      expect(roleChangeResultsFor(["A", "W"], answer, "change")).toEqual([
        { chatId: "A", status: "refused", reason, connections: [] },
        { chatId: "W", status: "not-tried" },
      ]);
      expect(roleChangeResultsFor(["W", "A"], answer, "change")).toEqual([
        { chatId: "W", status: "not-tried" },
        { chatId: "A", status: "refused", reason, connections: [] },
      ]);
    }
  });

  it("round trips the supported role pairs", () => {
    const supported = {
      kind: "supported",
      changes: [
        { from: "agent", to: "bot" },
        { from: "agent", to: "agent" },
        { from: "bot", to: "agent" },
        { from: "agent", to: "thread" },
        { from: "thread", to: "agent" },
        { from: "thread", to: "thread" },
      ],
      undo: true,
    };
    expect(
      preview.responseSchema.parse(JSON.parse(JSON.stringify(supported))),
    ).toEqual(supported);
  });

  it("keeps the new requests distinct from both reparent versions and preserves reparent 1.0 to 1.1", () => {
    const reparent10 = reparent.versions[0].contract;
    const reparent11 = reparent.versions[1].contract;
    expect(reparent.latestMinor).toBe(1);
    expect(reparent10.requestSchema.safeParse(validChange).success).toBe(false);
    expect(reparent11.requestSchema.safeParse(validChange).success).toBe(false);
    const oldRequest = {
      epicId: "epic-1",
      chatId: "chat-1",
      newParentId: null,
    };
    expect(preview.requestSchema.safeParse(oldRequest).success).toBe(false);
    expect(change.requestSchema.safeParse(oldRequest).success).toBe(false);
    expect(reparent10.requestSchema.parse(oldRequest)).toEqual(oldRequest);
    expect(
      reparent.versions[1].upgradeFromPreviousVersion?.upgradeRequest(
        oldRequest,
      ),
    ).toEqual(oldRequest);
    expect(
      reparent11.requestSchema.safeParse({
        ...oldRequest,
        threadAction: "promote",
      }).success,
    ).toBe(true);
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
