import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  chatSubscribeV169,
  chatSubscribeV170,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chatLocateRowV10,
  chatLocateRowV11,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  projectChatServerFrameForVersion,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";

/**
 * `chat.subscribe@1.70` and `chat.locateRow@1.1`: Focused view's own index.
 * `1.69` and below never see `snapshot.focusedIndex`, an entry's Focused
 * fields or `derived` on an index change.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V169 = { major: 1, minor: 69 } as const;
const V170 = { major: 1, minor: 70 } as const;

const plainEntry = {
  rowId: "t:turn-1:0",
  createdAt: 10,
  role: "assistant",
  byteLength: 120,
  bodyDigest: "digest-1",
} as const;
const focusedEntry = {
  ...plainEntry,
  focusedClass: "exchange",
  focusedExchangeAgentIds: ["bot-1"],
} as const;

function chunkFrame(entry: unknown) {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    chunk: { epoch: 4, fromOrdinal: 0, entries: [entry], isFinal: true },
  } as const;
}

function indexChangedFrame(entry: unknown) {
  return {
    kind: "indexChanged",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    epoch: 4,
    rowCount: 3,
    indexRevision: 7,
    changes: [
      { type: "appended", entries: [entry] },
      { type: "updated", entries: [{ ordinal: 1, entry }] },
    ],
  } as const;
}

function snapshotFrame(extra: Record<string, unknown>) {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: { rowCount: 3, ...extra },
  } as const;
}

describe("chat.subscribe@1.70", () => {
  it("is the newest line, with 1.69's client frames", () => {
    expect(CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR).toBe(70);
    expect(line.latestMinor).toBe(70);
    expect(line.versions[70].contract).toBe(chatSubscribeV170);
    expect(chatSubscribeV170.clientFrameSchema).toBe(
      chatSubscribeV169.clientFrameSchema,
    );
  });

  it("an open may ask for a Focused index, and 1.69's open has no field for it", () => {
    const open = {
      epicId: "epic-1",
      chatId: "chat-1",
      resume: null,
      expected: null,
    };
    const asked = { ...open, focused: { ruleVersion: 12 } };

    expect(chatSubscribeV170.openRequestSchema.parse(asked)).toEqual(asked);
    expect(chatSubscribeV170.openRequestSchema.parse(open)).toEqual(open);
    expect(chatSubscribeV169.openRequestSchema.parse(asked)).toEqual(open);
  });

  it.each([
    ["1.70", chatSubscribeV170.serverFrameSchema],
    ["live open", openChatSubscribeWindowedServerFrameSchema],
    ["live windowed", chatSubscribeWindowedServerFrameSchema],
  ])("%s skeleton frames keep an entry's Focused fields", (_, schema) => {
    expect(schema.parse(chunkFrame(focusedEntry))).toEqual(
      chunkFrame(focusedEntry),
    );
    expect(schema.parse(indexChangedFrame(focusedEntry))).toEqual(
      indexChangedFrame(focusedEntry),
    );
    expect(schema.parse(chunkFrame(plainEntry))).toEqual(
      chunkFrame(plainEntry),
    );
  });

  it("1.69's own schema has no field for them", () => {
    expect(
      chatSubscribeV169.serverFrameSchema.parse(chunkFrame(focusedEntry)),
    ).toEqual(chunkFrame(plainEntry));
    expect(
      chatSubscribeV169.serverFrameSchema.parse(
        indexChangedFrame(focusedEntry),
      ),
    ).toEqual(indexChangedFrame(plainEntry));
  });

  it("refuses a class the rule does not have", () => {
    expect(
      chatSubscribeV170.serverFrameSchema.safeParse(
        chunkFrame({ ...plainEntry, focusedClass: "shown" }),
      ).success,
    ).toBe(false);
  });
});

describe("projectChatServerFrameForVersion", () => {
  const focusedIndex = { ruleVersion: 12 };

  it("sends the snapshot's Focused index from 1.70", () => {
    const frame = snapshotFrame({ focusedIndex });
    expect(projectChatServerFrameForVersion(frame, V170).snapshot).toEqual(
      frame.snapshot,
    );
  });

  it("strips it for 1.69", () => {
    expect(
      projectChatServerFrameForVersion(snapshotFrame({ focusedIndex }), V169)
        .snapshot,
    ).toEqual(snapshotFrame({}).snapshot);
  });

  it("sends an index change's derived values from 1.70 and strips them for 1.69", () => {
    const plain = indexChangedFrame(plainEntry);
    const withDerived = { ...plain, derived: { pinnedTodo: null } };

    expect(projectChatServerFrameForVersion(withDerived, V170)).toEqual(
      withDerived,
    );
    expect(projectChatServerFrameForVersion(withDerived, V169)).toEqual(plain);
  });
});

describe("chat.locateRow@1.1", () => {
  const locate = hostRpcRegistry["chat.locateRow"][1];
  const request = {
    epicId: "epic-1",
    chatId: "chat-1",
    target: { kind: "message", messageId: "message-1" },
  } as const;

  it("is the newest line and upgrades a 1.0 exchange unchanged", () => {
    expect(locate.latestMinor).toBe(1);
    expect(locate.versions[0].contract).toBe(chatLocateRowV10);
    expect(locate.versions[1].contract).toBe(chatLocateRowV11);
  });

  it("a request may ask for Focused positions, and 1.0's has no field for it", () => {
    const asked = { ...request, focused: { ruleVersion: 12 } };

    expect(chatLocateRowV11.requestSchema.parse(asked)).toEqual(asked);
    expect(chatLocateRowV10.requestSchema.parse(asked)).toEqual(request);
  });

  it("answers a listed row with its id and the block the target resolved to", () => {
    const listed = {
      found: true,
      ordinal: 4,
      epoch: 9,
      rowId: "t:turn-1:0",
      blockId: null,
    };

    expect(chatLocateRowV11.responseSchema.parse(listed)).toEqual(listed);
    expect(chatLocateRowV10.responseSchema.parse(listed)).toEqual({
      found: true,
      ordinal: 4,
      epoch: 9,
    });
  });

  it("tells a row Focused does not list from a row that does not exist", () => {
    const hidden = {
      found: false,
      hiddenInFocused: {
        epoch: 9,
        rowId: "t:turn-1:1",
        blockId: "block-1",
        lastListedOrdinal: 3,
      },
    };

    expect(chatLocateRowV11.responseSchema.parse(hidden)).toEqual(hidden);
    expect(chatLocateRowV11.responseSchema.parse({ found: false })).toEqual({
      found: false,
    });
    expect(chatLocateRowV10.responseSchema.parse(hidden)).toEqual({
      found: false,
    });
  });
});
