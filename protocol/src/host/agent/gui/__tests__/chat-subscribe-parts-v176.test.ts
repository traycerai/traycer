import { expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { chatSubscribeV175, chatSubscribeV176 } from "../subscribe";
import { CHAT_PART_FRAME_BYTES } from "../chat-subscribe-parts";

const open = {
  epicId: "epic-1",
  chatId: "chat-1",
  resume: null,
  expected: null,
};
const offer = {
  attempt: 1,
  credit: 1048576,
  maxFrameBytes: CHAT_PART_FRAME_BYTES,
};
const scope = { attempt: 1, generation: 2 };
const begin = {
  purpose: { type: "snapshot", through: 0 },
  objects: 1,
  bytes: 10,
};
const packet = {
  type: "fragment",
  transfer: 3,
  begin,
  offset: 0,
  object: 0,
  objectOffset: 0,
  definition: null,
  length: 10,
  objectEnd: true,
  end: true,
};
const data = { kind: "turnData", hasBinaryPayload: true, ...scope, packet };
const control = {
  kind: "turnControl",
  hasBinaryPayload: false,
  attempt: 1,
  control: { type: "applied", generation: 2, bootstrap: 3, through: 0 },
};

it("adds optional transfers on 1.76 only, including Applied for an empty bootstrap", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];
  expect(line.versions[76].contract).toBe(chatSubscribeV176);
  const asked = { ...open, parts: offer };
  expect(chatSubscribeV176.openRequestSchema.parse(open)).toEqual(open);
  expect(chatSubscribeV176.openRequestSchema.parse(asked)).toEqual(asked);
  expect(chatSubscribeV175.openRequestSchema.parse(asked)).toEqual(open);
  expect(chatSubscribeV176.serverFrameSchema.parse(data)).toEqual(data);
  expect(chatSubscribeV176.clientFrameSchema.parse(control)).toEqual(control);
  for (const { contract } of Object.values(line.versions)) {
    if (contract.schemaVersion.minor === 76) continue;
    expect(contract.serverFrameSchema.safeParse(data).success).toBe(false);
    expect(contract.clientFrameSchema.safeParse(control).success).toBe(false);
  }
});

it("allows an object spanning frames and rejects impossible extents or state intervals", () => {
  const read = (fields: Record<string, unknown>) =>
    chatSubscribeV176.serverFrameSchema.safeParse({
      ...data,
      packet: { ...packet, ...fields },
    }).success;
  expect(read({ length: 4, objectEnd: false, end: false })).toBe(true);
  expect(read({ begin: null, offset: 4, objectOffset: 4, length: 6 })).toBe(
    true,
  );
  for (const bad of [
    { length: 0 },
    { length: 9 },
    { begin: null },
    { offset: 2 },
    { object: 1 },
    { objectEnd: false },
    { length: 600001 },
    { begin: { ...begin, purpose: { type: "state", first: 4, through: 3 } } },
    {
      begin: null,
      offset: Number.MAX_SAFE_INTEGER,
      objectOffset: Number.MAX_SAFE_INTEGER,
    },
  ]) {
    expect(read(bad)).toBe(false);
  }
  expect(
    chatSubscribeV176.serverFrameSchema.safeParse({
      ...data,
      hasBinaryPayload: false,
    }).success,
  ).toBe(false);
});

it("limits credit, recovery requests and the pre-generation vocabulary", () => {
  for (const fields of [
    { credit: 100 },
    { maxFrameBytes: 600001 },
    { attempt: 0 },
    { credit: 8388609 },
  ]) {
    expect(
      chatSubscribeV176.openRequestSchema.safeParse({
        ...open,
        parts: { ...offer, ...fields },
      }).success,
    ).toBe(false);
  }
  const accepts = (value: Record<string, unknown>) =>
    chatSubscribeV176.clientFrameSchema.safeParse({
      ...control,
      control: value,
    }).success;
  expect(accepts({ type: "repeatBegin" })).toBe(true);
  expect(accepts({ type: "repeatBegin", generation: 2 })).toBe(false);
  const receipt = {
    type: "receipt",
    generation: 2,
    transfer: 3,
    contiguous: 1,
    credit: 0,
  };
  const hole = { start: 1, end: 3 };
  expect(accepts({ ...receipt, holes: [hole] })).toBe(true);
  expect(accepts({ ...receipt, holes: [hole, hole] })).toBe(false);
  expect(
    accepts({
      ...receipt,
      holes: Array.from({ length: 65 }, (_, i) => ({
        start: i + 1,
        end: i + 2,
      })),
    }),
  ).toBe(false);
  expect(accepts({ ...receipt, holes: [], through: 9 })).toBe(false);
});

it("binds each new object to a bounded, versioned definition only at its first byte", () => {
  const definition = {
    handle: { slot: 1, incarnation: 2 },
    revision: 3,
    bytes: 10,
    kind: "part",
    witness: "tag_3",
  };
  const rest = { ...packet, begin: null, object: 1, offset: 40, definition };
  const read = (fields: Record<string, unknown>) =>
    chatSubscribeV176.serverFrameSchema.safeParse({
      ...data,
      packet: { ...rest, ...fields },
    }).success;
  expect(read({})).toBe(true);
  expect(read({ definition: null })).toBe(false);
  expect(read({ definition: { ...definition, bytes: 11 } })).toBe(false);
  expect(
    read({ definition: { ...definition, witness: "x".repeat(129) } }),
  ).toBe(false);
  expect(read({ objectOffset: 1 })).toBe(false);
});

it("requires an explicit bounded release fence even without a pending dependency", () => {
  const retired = {
    type: "retired",
    handle: { slot: 2, incarnation: 3 },
    lastUse: 54,
  };
  const read = (extra: Record<string, unknown>) =>
    chatSubscribeV176.serverFrameSchema.safeParse({
      ...data,
      hasBinaryPayload: false,
      packet: { ...retired, ...extra },
    }).success;
  expect(read({})).toBe(false);
  expect(read({ pending: [] })).toBe(true);
  expect(read({ pending: [40, 41] })).toBe(true);
  expect(read({ pending: [40, 40] })).toBe(false);
  expect(read({ pending: [1, 2, 3, 4, 5, 6, 7, 8, 9] })).toBe(false);
});
