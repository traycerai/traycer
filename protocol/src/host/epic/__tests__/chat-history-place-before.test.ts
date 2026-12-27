import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { row, stamp } from "./chat-record-row-fixture";

const listVersions = hostRpcRegistry["epic.listChatRecords"][1].versions;
const listV118 = listVersions[18].contract;
const listV110 = listVersions[10].contract;
const streamVersions =
  hostStreamRpcRegistry["host.chatRecords.subscribe"][1].versions;
const streamV116 = streamVersions[16].contract.serverFrameSchema;
const streamV19 = streamVersions[9].contract.serverFrameSchema;

const listAnswer = {
  kind: "snapshot",
  listStamp: stamp,
  chats: [row],
  publicationRedirectRevision: null,
} as const;
const listRevision = { epoch: "epoch-1", revision: 3 } as const;
const withoutAgentsRevision = { epoch: "epoch-2", revision: 9 } as const;

const placeFacts = [
  ["new with an id", { version: 1, state: "new", parentBefore: "parent-1" }],
  ["new with no parent", { version: 1, state: "new", parentBefore: null }],
  ["new without a recorded parent", { version: 1, state: "new" }],
  [
    "unfolded with an id",
    { version: 1, state: "unfolded", parentBefore: "parent-1" },
  ],
  [
    "unfolded with no parent",
    { version: 1, state: "unfolded", parentBefore: null },
  ],
  ["unfolded without a recorded parent", { version: 1, state: "unfolded" }],
  [
    "folded with an id",
    {
      version: 1,
      state: "folded",
      messageId: "msg-1",
      at: 42,
      parentBefore: "parent-1",
    },
  ],
  [
    "folded with no parent",
    {
      version: 1,
      state: "folded",
      messageId: "msg-1",
      at: 42,
      parentBefore: null,
    },
  ],
  [
    "folded without a recorded parent",
    { version: 1, state: "folded", messageId: "msg-1", at: 42 },
  ],
  [
    "made new beside a parent",
    { version: 1, state: "unfolded", parentBefore: "parent-1", madeNew: true },
  ],
] as const;

function upsert(record: object) {
  return {
    kind: "upsert",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: row.chatId,
    revision: row.revision,
    listRevision,
    listRevisionWithoutAgents: withoutAgentsRevision,
    record,
  } as const;
}

function streamRow(record: typeof row & { oldHistory: object }) {
  const { docResident: _docResident, ...stream } = record;
  return stream;
}

describe("where a chat stood before in registered list contracts", () => {
  it.each(placeFacts)(
    "round-trips %s through the list snapshot and upsert",
    (_label, oldHistory) => {
      const record = { ...row, oldHistory };
      const answer = { ...listAnswer, chats: [record] };
      expect(listV118.responseSchema.parse(answer)).toStrictEqual(answer);
      const frame = upsert(streamRow(record));
      expect(streamV116.parse(frame)).toStrictEqual(frame);
    },
  );

  it("accepts unavailable while dropping both place keys", () => {
    const oldHistory = {
      version: 1,
      state: "unavailable",
      reason: "no-evidence",
      parentBefore: "parent-1",
      madeNew: true,
    };
    const parsed = listV118.responseSchema.parse({
      ...listAnswer,
      chats: [{ ...row, oldHistory }],
    });
    expect(parsed).toStrictEqual({
      ...listAnswer,
      chats: [
        {
          ...row,
          oldHistory: {
            version: 1,
            state: "unavailable",
            reason: "no-evidence",
          },
        },
      ],
    });
  });

  it("keeps both keys at the oldest list and stream minors with history", () => {
    const oldHistory = {
      version: 1,
      state: "unfolded",
      parentBefore: null,
      madeNew: true,
    } as const;
    const { ownerEpoch: _ownerEpoch, parentKind: _parentKind, ...oldRow } = row;
    const answer = { ...listAnswer, chats: [{ ...oldRow, oldHistory }] };
    expect(listV110.responseSchema.parse(answer)).toStrictEqual(answer);
    const frame = upsert(streamRow({ ...row, oldHistory }));
    const parsed = streamV19.parse(frame);
    if (parsed.kind !== "upsert") throw new Error("expected an upsert");
    expect(parsed.record.oldHistory).toStrictEqual(oldHistory);
  });
});
