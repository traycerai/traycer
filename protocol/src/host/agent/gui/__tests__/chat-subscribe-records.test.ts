import { z } from "zod";
import { assistantRow, rangeFrame } from "./chat-subscribe-frame-fixtures";
import { liveSnapshot } from "./outside-conversations-fixtures";
import { projectChatServerFrameForVersion } from "../chat-frame-compat";
import { expect, it } from "vitest";
import { hostStreamRpcRegistry } from "../../../registry";
import {
  chatSubscribeV181,
  chatSubscribeWindowedServerFrameSchemaV182,
} from "../subscribe";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const latest = line.versions[line.latestMinor].contract;
const base = { epicId: "e", chatId: "c", hasBinaryPayload: false } as const;
const ref = { kind: "message", id: "x", tag: "a" };
const group = {
  turnId: "t/a",
  order: [ref],
  terminal: false,
  state: "present",
  placement: { epoch: 1, indexRevision: null, afterRowId: null, rows: [] },
};
const move = {
  ...base,
  kind: "turn",
  turns: [
    { ...group, order: [], state: "removed" },
    { ...group, turnId: "t/b" },
  ],
  bodies: {
    messages: [],
    events: [],
    recordTags: { messages: {}, events: {} },
  },
  answer: null,
};

it("negotiates a grouped move and demand only at 1.82", () => {
  expect(line.latestMinor).toBe(82);
  const read = {
    ...base,
    kind: "readTurn",
    request: { requestId: "r", turnId: "t/a", want: "all", held: [ref] },
  };
  expect(latest.clientFrameSchema.parse(read)).toEqual(read);
  expect(latest.serverFrameSchema.parse(move)).toEqual(move);
  expect(chatSubscribeV181.clientFrameSchema.safeParse(read).success).toBe(
    false,
  );
  expect(chatSubscribeV181.serverFrameSchema.safeParse(move).success).toBe(
    false,
  );
});

it("checks typed owners and preserves notice versus retag on both decoders", () => {
  const record = {
    ...base,
    kind: "record",
    turnId: "t/a",
    recordKind: "message",
    id: "x",
    from: "a",
    to: "b",
  };
  for (const schema of [
    latest.serverFrameSchema,
    chatSubscribeWindowedServerFrameSchemaV182,
  ]) {
    for (const op of ["notice", "retag"]) {
      const change = { ...record, change: { op } };
      expect(schema.parse(change)).toEqual(change);
    }
    expect(
      schema.safeParse({ ...move, turns: [group, move.turns[1]] }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...move,
        turns: [{ ...group, order: [ref, { ...ref, kind: "event" }] }],
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...move,
        bodies: { ...move.bodies, recordTags: { messages: { x: "a" } } },
      }).success,
    ).toBe(false);
    const part = {
      ...base,
      kind: "part",
      frameKind: "record",
      ref,
      requestId: null,
      transferId: "a",
      offset: 0,
      totalBytes: 2,
      data: "e30=",
    };
    expect(schema.parse(part)).toEqual(part);
    expect(schema.safeParse({ ...part, offset: 2 }).success).toBe(false);
  }
});

it("requires tags on ranges but preserves omission indices", () => {
  const range = {
    requestId: "r",
    epoch: 1,
    fromOrdinal: 0,
    rowIds: ["a"],
    messages: [],
    events: [],
    reachedStart: true,
    reachedEnd: true,
    omitted: [{ ...ref, index: 0 }],
  };
  const frame = { ...base, kind: "range", range };
  expect(chatSubscribeV181.serverFrameSchema.safeParse(frame).success).toBe(
    true,
  );
  expect(latest.serverFrameSchema.safeParse(frame).success).toBe(false);
  const tagged = {
    ...frame,
    range: { ...range, recordTags: move.bodies.recordTags },
  };
  expect(latest.serverFrameSchema.parse(tagged)).toMatchObject(tagged);
});

const assistant = assistantRow([]);
const owner = {
  ...group,
  turnId: "t/turn-1",
  order: [{ ...ref, id: "assistant-1" }],
};
const tags = { messages: { "assistant-1": "a" }, events: {} };
const bodies = { messages: [assistant], events: [], recordTags: tags };
const answer = {
  requestId: "r",
  turnId: owner.turnId,
  status: "ok",
  unchanged: [],
  unavailable: [],
};
const reply = { ...move, turns: [owner], bodies, answer };
const old = liveSnapshot(assistant);
const snapshot = z.record(z.string(), z.unknown()).parse(old.snapshot);
const tail = {
  ...z.record(z.string(), z.unknown()).parse(snapshot.tail),
  recordTags: tags,
};
const current = {
  ...old,
  snapshot: { ...snapshot, tail, turns: [owner], liveTurnIds: [owner.turnId] },
};
const heldTurn = {
  generation: "g",
  turnId: "turn-1",
  messageId: "assistant-1",
  blocksVersion: 7,
  digest: "d",
};

it("keeps the golden 1.81 snapshot bytes across mixed pairs", () => {
  const v181 = { major: 1, minor: 81 };
  expect(JSON.stringify(projectChatServerFrameForVersion(current, v181))).toBe(
    JSON.stringify(old),
  );
  expect(chatSubscribeV181.serverFrameSchema.parse(old)).toEqual(
    chatSubscribeV181.serverFrameSchema.parse(current),
  );
  expect(
    projectChatServerFrameForVersion(current, { major: 1, minor: 82 }),
  ).toEqual(current);
  expect(() => projectChatServerFrameForVersion(move, v181)).toThrow();
});

it("retires the held-turn shortcut in both directions only for 1.82", () => {
  const request = {
    ...base,
    kind: "loadRange",
    request: {
      epoch: 0,
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 65536,
      requestId: "r",
      heldTurn,
    },
  };
  expect(chatSubscribeV181.clientFrameSchema.safeParse(request).success).toBe(
    true,
  );
  expect(latest.clientFrameSchema.safeParse(request).success).toBe(false);
  const r = rangeFrame(assistant);
  const coverage = {
    ...r,
    range: {
      ...z.record(z.string(), z.unknown()).parse(r.range),
      recordTags: tags,
      heldTurn: { ...heldTurn, kind: "coverage", count: 1, fromOrdinal: 0 },
    },
  };
  expect(chatSubscribeV181.serverFrameSchema.safeParse(coverage).success).toBe(
    true,
  );
  for (const schema of [
    latest.serverFrameSchema,
    chatSubscribeWindowedServerFrameSchemaV182,
  ])
    expect(schema.safeParse(coverage).success).toBe(false);
});

for (const [name, schema] of [
  ["open", latest.serverFrameSchema],
  ["closed", chatSubscribeWindowedServerFrameSchemaV182],
] as const) {
  it(
    name +
      " requires owners, including the opening runs, but permits older tagged offers",
    () => {
      expect(schema.parse(current)).toMatchObject({
        snapshot: { turns: [owner], liveTurnIds: [owner.turnId] },
      });
      const missing = { ...current.snapshot, turns: [], liveTurnIds: [] };
      expect(schema.safeParse({ ...current, snapshot: missing }).success).toBe(
        false,
      );
      expect(
        schema.safeParse({
          ...current,
          snapshot: {
            ...missing,
            tail: { fromOrdinal: 1, ...move.bodies },
            openingRows: [{ ...tail, rowIds: ["r"] }],
          },
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...reply,
          turns: [{ ...owner, dependsOn: [owner.turnId] }],
        }).success,
      ).toBe(false);
      expect(
        schema.safeParse({
          ...reply,
          bodies: {
            ...bodies,
            recordTags: { ...tags, messages: { "assistant-1": "old" } },
          },
        }).success,
      ).toBe(true);
    },
  );
  it(name + " requires a complete, consistent readTurn outcome", () => {
    expect(
      schema.safeParse({ ...reply, turns: [], bodies: move.bodies }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...reply,
        turns: [{ ...owner, state: "removed", order: [] }],
        bodies: move.bodies,
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        ...reply,
        bodies: move.bodies,
        answer: {
          ...answer,
          status: "unavailable",
          unchanged: owner.order,
          unavailable: owner.order,
        },
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...reply, turns: [group] }).success).toBe(false);
  });
  it(name + " checks decoded part size against remaining bytes", () => {
    const part = {
      ...base,
      kind: "part",
      frameKind: "record",
      requestId: null,
      transferId: "z",
      ref,
      offset: 1,
      totalBytes: 2,
      data: "e30=",
    };
    expect(schema.safeParse(part).success).toBe(false);
    expect(schema.safeParse({ ...part, totalBytes: 3 }).success).toBe(true);
    const maximum = {
      ...part,
      totalBytes: 600000,
      data: "A".repeat(699051) + "=",
    };
    expect(schema.safeParse(maximum).success).toBe(true);
    expect(
      schema.safeParse({ ...maximum, data: "A".repeat(699052) }).success,
    ).toBe(false);
  });
}
