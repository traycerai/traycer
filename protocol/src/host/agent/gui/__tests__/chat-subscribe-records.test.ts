import { expect, it } from "vitest";
import { hostStreamRpcRegistry } from "../../../registry";
import {
  chatSubscribeV181,
  chatSubscribeWindowedServerFrameSchemaV182,
} from "../subscribe";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const latest = line.versions[line.latestMinor].contract;
const base = { epicId: "e", chatId: "c", hasBinaryPayload: false };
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
