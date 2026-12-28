import {
  createCompactIndexSuffix,
  expandCompactIndexSuffix,
  compactIndexSuffixSchema,
} from "@traycer/protocol/persistence/chat-transcript/compact-index-suffix";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSubscribeV172,
  chatSubscribeV173,
  chatSubscribeV174,
  chatSubscribeV175,
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  projectChatServerFrameForVersion,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";

/**
 * `chat.subscribe@1.73`: `snapshot.indexSuffix`, the tail of the index on the
 * snapshot. `1.72` and below never see it.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

const entry = {
  rowId: "t:turn-1:0",
  createdAt: 10,
  role: "assistant",
  byteLength: 120,
  bodyDigest: "digest-1",
  focusedClass: "exchange",
  focusedExchangeAgentIds: ["bot-1"],
} as const;

const bridge = {
  base: { epoch: 4, indexRevision: 7 },
  indexRevision: 2,
  fromOrdinal: 2,
  entries: [entry],
} as const;
const priming = { ...bridge, base: null };

function snapshotFrame(indexSuffix: unknown, indexRevision: number | null) {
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
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 5,
      rowCount: 3,
      indexRevision,
      tail: { fromOrdinal: 2, messages: [], events: [] },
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
      indexSuffix,
    },
  } as const;
}

const live = [
  ["1.73", chatSubscribeV173.serverFrameSchema],
  ["1.74", chatSubscribeV174.serverFrameSchema],
  ["live open", openChatSubscribeWindowedServerFrameSchema],
  ["live windowed", chatSubscribeWindowedServerFrameSchema],
] as const;

describe("chat.subscribe@1.73", () => {
  it("introduces the suffix with 1.72's open and client frames", () => {
    expect(CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR).toBe(73);
    expect(line.versions[73].contract).toBe(chatSubscribeV173);
    expect(line.versions[72].contract).toBe(chatSubscribeV172);
    expect(chatSubscribeV173.openRequestSchema).toBe(
      chatSubscribeV172.openRequestSchema,
    );
    expect(chatSubscribeV173.clientFrameSchema).toBe(
      chatSubscribeV172.clientFrameSchema,
    );
  });

  it.each(live)("%s keeps a bridge and a priming suffix", (_, schema) => {
    for (const frame of [
      snapshotFrame(bridge, 2),
      snapshotFrame(priming, null),
    ]) {
      expect(schema.parse(frame)).toMatchObject({
        snapshot: { indexSuffix: frame.snapshot.indexSuffix },
      });
    }
  });

  it.each(live)(
    "%s refuses a suffix that does not say where it lands",
    (_, schema) => {
      for (const missing of [
        "base",
        "indexRevision",
        "fromOrdinal",
        "entries",
      ]) {
        const partial = Object.fromEntries(
          Object.entries(bridge).filter(([key]) => key !== missing),
        );
        expect(
          schema.safeParse(snapshotFrame(partial, 2)).success,
          missing,
        ).toBe(false);
      }
    },
  );

  it("1.72's frozen schema has no field for it", () => {
    const parsed = chatSubscribeV172.serverFrameSchema.parse(
      snapshotFrame(bridge, 2),
    );
    expect(parsed).toHaveProperty("snapshot");
    expect(parsed).not.toHaveProperty("snapshot.indexSuffix");
  });
});

it.each([
  chatSubscribeV176,
  chatSubscribeV177,
  chatSubscribeV178,
  chatSubscribeV179,
  chatSubscribeV180,
  chatSubscribeV181,
])(
  "describes a long folded screen only when priming at 1.$schemaVersion.minor",
  (method) => {
    const entries = Array.from({ length: 4096 }, () => entry);
    const frame = snapshotFrame({ ...priming, entries }, null);
    expect(chatSubscribeV175.serverFrameSchema.safeParse(frame).success).toBe(
      false,
    );
    const schema = method.serverFrameSchema;
    expect(schema.safeParse(frame).success).toBe(true);
    expect(
      schema.safeParse(snapshotFrame({ ...bridge, entries }, 2)).success,
    ).toBe(false);
    expect(
      schema.safeParse(
        snapshotFrame({ ...priming, entries: [...entries, entry] }, null),
      ).success,
    ).toBe(false);
  },
);

describe("projectChatServerFrameForVersion", () => {
  it.each([chatSubscribeV173, chatSubscribeV174, chatSubscribeV175])(
    "omits an oversized primer for the previous wire format %#",
    (method) => {
      const entries = Array.from({ length: 598 }, () => entry);
      const projected = projectChatServerFrameForVersion(
        snapshotFrame({ ...priming, entries }, null),
        method.schemaVersion,
      );
      expect(method.serverFrameSchema.safeParse(projected).success).toBe(true);
      expect(projected).not.toHaveProperty("snapshot.indexSuffix");
    },
  );

  it("sends the suffix from 1.73", () => {
    const frame = snapshotFrame(bridge, 2);
    expect(
      projectChatServerFrameForVersion(frame, { major: 1, minor: 73 }),
    ).toEqual(frame);
  });

  it.each([72, 71])("strips it for 1.%i", (minor) => {
    const projected = projectChatServerFrameForVersion(
      snapshotFrame(bridge, 2),
      { major: 1, minor },
    );
    expect(projected).toHaveProperty("snapshot.rowCount", 3);
    expect(projected).not.toHaveProperty("snapshot.indexSuffix");
  });
});

it("serves named first-screen runs from 1.76 and bounds their total", () => {
  const frame = snapshotFrame(
    { ...priming, fromOrdinal: 0, entries: [entry, entry, entry] },
    null,
  );
  const run = { ...frame.snapshot.tail, fromOrdinal: 0, rowIds: [entry.rowId] };
  const snapshot = {
    ...frame.snapshot,
    focusedIndex: { ruleVersion: 17 },
    openingRows: [run],
  };
  const served = { ...frame, snapshot };
  for (const schema of [
    chatSubscribeV176.serverFrameSchema,
    chatSubscribeV177.serverFrameSchema,
    chatSubscribeV178.serverFrameSchema,
    chatSubscribeV179.serverFrameSchema,
    chatSubscribeV180.serverFrameSchema,
    chatSubscribeV181.serverFrameSchema,
    openChatSubscribeWindowedServerFrameSchema,
    chatSubscribeWindowedServerFrameSchema,
  ]) {
    expect(schema.parse(served)).toHaveProperty("snapshot.openingRows", [run]);
    const full = Array.from({ length: 64 }, (_, fromOrdinal) => ({
      ...run,
      fromOrdinal,
      rowIds: [String(fromOrdinal)],
    }));
    expect(
      schema.parse({
        ...frame,
        snapshot: {
          ...snapshot,
          rowCount: 65,
          tail: { ...frame.snapshot.tail, fromOrdinal: 64 },
          indexSuffix: {
            ...priming,
            fromOrdinal: 0,
            entries: Array.from({ length: 65 }, (_, i) => ({
              ...entry,
              rowId: String(i),
            })),
          },
          openingRows: full,
        },
      }),
    ).toHaveProperty("snapshot.openingRows", full);
    for (const openingRows of [
      [run, run],
      [{ ...run, rowIds: [] }],
      [
        run,
        {
          ...run,
          fromOrdinal: 1,
          rowIds: Array.from({ length: 64 }, () => entry.rowId),
        },
      ],
    ]) {
      expect(
        schema.safeParse({ ...frame, snapshot: { ...snapshot, openingRows } })
          .success,
      ).toBe(false);
    }
  }
  for (const method of [
    chatSubscribeV172,
    chatSubscribeV173,
    chatSubscribeV174,
    chatSubscribeV175,
  ]) {
    const projected = projectChatServerFrameForVersion(
      served,
      method.schemaVersion,
    );
    expect(projected).not.toHaveProperty("snapshot.openingRows");
    expect(method.serverFrameSchema.safeParse(projected).success).toBe(true);
  }
});

it("accepts a compact opening only as a complete suffix from 1.76", () => {
  const frame = snapshotFrame(undefined, null);
  const compactIndexSuffix = {
    fromOrdinal: 2,
    indexRevision: 2,
    places: [
      [
        "slack",
        "eng",
        "#eng",
        "message",
        1,
        true,
        "unknown",
        "drawn",
        "hi",
        false,
      ],
    ],
    rows: [["m", 123, 54, "digest", 0, "thread"]],
  };
  const served = {
    ...frame,
    snapshot: { ...frame.snapshot, compactIndexSuffix },
  };
  for (const schema of [
    chatSubscribeV176.serverFrameSchema,
    chatSubscribeV177.serverFrameSchema,
    chatSubscribeV178.serverFrameSchema,
    chatSubscribeV179.serverFrameSchema,
    chatSubscribeV180.serverFrameSchema,
    chatSubscribeV181.serverFrameSchema,
    openChatSubscribeWindowedServerFrameSchema,
    chatSubscribeWindowedServerFrameSchema,
  ]) {
    expect(schema.parse(served)).toHaveProperty(
      "snapshot.compactIndexSuffix",
      compactIndexSuffix,
    );
    for (const change of [
      { indexSuffix: priming },
      { rowCount: 4 },
      { compactIndexSuffix: { ...compactIndexSuffix, places: [] } },
    ]) {
      expect(
        schema.safeParse({
          ...served,
          snapshot: { ...served.snapshot, ...change },
        }).success,
      ).toBe(false);
    }
  }
  for (const method of [
    chatSubscribeV173,
    chatSubscribeV174,
    chatSubscribeV175,
  ]) {
    const projected = projectChatServerFrameForVersion(
      served,
      method.schemaVersion,
    );
    expect(projected).not.toHaveProperty("snapshot.compactIndexSuffix");
    expect(method.serverFrameSchema.safeParse(projected).success).toBe(true);
  }
});
function arrivalEntry(rowId: string, createdAt: number): RowSkeletonEntry {
  return {
    rowId,
    createdAt,
    role: "user",
    byteLength: 712,
    bodyDigest: "digest-1",
    focusedClass: "drawn",
    preview: 'Use the "café" 🧁',
    outside: {
      kind: "arrival",
      messageId: rowId,
      provider: "slack",
      placeId: "eng",
      name: "#eng",
      conversation: "thread-" + rowId,
      category: "message",
      count: 1,
      replyable: true,
      activity: "unknown",
    },
  };
}

it("round trips every newest-first prefix with exact UTF-8 costs and full exceptional rows", () => {
  const latest = arrivalEntry("m1", 5000);
  if (latest.outside?.kind !== "arrival")
    throw new Error("Expected an arrival");
  const arrival = latest.outside;
  const rows: RowSkeletonEntry[] = [
    latest,
    arrivalEntry("m2", 4980),
    {
      ...latest,
      outside: { ...arrival, workerAnswer: { chatId: "Jo", sendId: "réply" } },
    },
    {
      ...latest,
      sentByAgent: true,
      outside: { ...arrival, workerAnswer: { chatId: "李", sendId: "other" } },
    },
    { ...latest, preview: "different", outside: { ...arrival, at: 5000 } },
    { ...entry, focusedExchangeAgentIds: ["abc"] },
    { ...latest, sentByAgent: true },
    { ...latest, outside: { ...arrival, messageId: "other" } },
    { ...latest, outside: { ...arrival, at: 4990 } },
    {
      ...latest,
      outside: { ...arrival, incidents: [{ id: "i", resolved: true, at: 31 }] },
    },
    arrivalEntry("fractional", 3.5),
    arrivalEntry("whole", 3),
    arrivalEntry("fractional-base", 0.5),
    {
      ...latest,
      createdAt: 4503599627370497,
      outside: { ...arrival, at: 4503599627370497 },
    },
    {
      rowId: "system",
      role: "system",
      createdAt: 4,
      byteLength: 0,
      bodyDigest: "empty",
    },
    arrivalEntry("older", 2),
  ];
  const builder = createCompactIndexSuffix(109, 9);
  for (const row of rows) builder.append(row);
  expect(builder.result(2).places).toHaveLength(1);
  for (let count = 1; count <= rows.length; count++) {
    const wire = JSON.stringify(builder.result(count));
    expect(builder.byteLength(count)).toBe(
      new TextEncoder().encode(wire).byteLength,
    );
    const legacy = builder.withoutWorkerAnswers;
    expect(legacy.byteLength(count)).toBe(
      new TextEncoder().encode(JSON.stringify(legacy.result(count))).byteLength,
    );
    const decoded = compactIndexSuffixSchema.parse(JSON.parse(wire));
    expect(expandCompactIndexSuffix(decoded)).toStrictEqual({
      fromOrdinal: 109 - count,
      indexRevision: 9,
      base: null,
      entries: rows.slice(0, count).reverse(),
    });
  }
});

it("bounds the compact reader and rejects unsafe times", () => {
  const builder = createCompactIndexSuffix(8193, 7);
  for (let i = 0; i < 8192; i++)
    builder.append(arrivalEntry(String(i), 9000 - i));
  const all = builder.result(8192);
  expect(compactIndexSuffixSchema.safeParse(all).success).toBe(true);
  expect(() => builder.append(arrivalEntry("too-many", 0))).toThrow(RangeError);
  expect(
    compactIndexSuffixSchema.safeParse({
      ...all,
      rows: [...all.rows, all.rows[0]],
    }).success,
  ).toBe(false);
  const one = builder.result(1);
  for (const rows of [
    [[1, 0, "send"]],
    [[0, 1, "send"]],
    [
      [0, 0, "send"],
      [0, 0, "twice"],
    ],
  ]) {
    expect(
      compactIndexSuffixSchema.safeParse({
        ...one,
        answers: { chats: ["Jo"], rows },
      }).success,
    ).toBe(false);
  }
  const newer = ["a", Number.MAX_SAFE_INTEGER, 5, "d", 0, "a"];
  expect(
    compactIndexSuffixSchema.safeParse({ ...one, rows: [newer, one.rows[0]] })
      .success,
  ).toBe(false);
});

it("fits 5,000 answered arrivals in one opening and projects older readers without credits", () => {
  const writer = createCompactIndexSuffix(5000, 1);
  const older = createCompactIndexSuffix(5000, 1);
  for (let i = 4999; i >= 0; i--) {
    const id = "12345678-abcd-1234-1234-" + String(i).padStart(12, "0");
    const row = arrivalEntry(id, 1798243200000 + i * 1000);
    if (row.outside?.kind !== "arrival") throw new Error("Expected arrival");
    const outside = { ...row.outside, conversation: "1798243200.000001" };
    older.append({ ...row, outside });
    writer.append({
      ...row,
      outside: { ...outside, workerAnswer: { chatId: "Jo", sendId: id } },
    });
  }
  expect(writer.byteLength(5000)).toBeLessThan(1048576);
  const suffix = writer.result(5000);
  const expanded = expandCompactIndexSuffix(
    compactIndexSuffixSchema.parse(suffix),
  );
  expect(expanded.entries[0].outside).toMatchObject({
    workerAnswer: { chatId: "Jo", sendId: expanded.entries[0].rowId },
  });
  for (const version of [chatSubscribeV176, chatSubscribeV177]) {
    const snapshot = { compactIndexSuffix: suffix };
    const frame = {
      kind: "snapshot",
      snapshot,
      hasBinaryPayload: false,
    } as const;
    expect(
      projectChatServerFrameForVersion(frame, version.schemaVersion),
    ).toEqual({
      ...frame,
      snapshot: { compactIndexSuffix: older.result(5000) },
    });
  }
});
