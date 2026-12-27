import { expect, it } from "vitest";
import { ChatPartAssembly } from "../chat-part-assembly";
import { IDS } from "./chat-stream-client-test-support";
import { definition, encoder, parts, range } from "./chat-part-fixture";
const purpose = { type: "range", requestId: "range-1", at: 5 } as const;
const scope = { ...IDS, limit: 32 * 1024 * 1024, held: () => null };
const frame = encoder.encode(JSON.stringify(range("💬")));
const cut = frame.indexOf(240) + 2;
const first = frame.slice(0, cut),
  second = frame.slice(cut);
const pages = [
  { slot: 1, bytes: first, held: false },
  { slot: 2, bytes: second, held: false },
];

it("publishes only one complete answer when a split code point crosses two definitions and the prefix is late", () => {
  const { frames, begin } = parts(9, purpose, pages);
  const a = new ChatPartAssembly(scope, begin);
  const [initial, missing, ...later] = frames;
  expect(a.accept(initial.packet, initial.bytes)).toBeNull();
  for (const f of later.toReversed())
    expect(a.accept(f.packet, f.bytes)).toBeNull();
  expect(a.hole).toEqual([
    { start: 1, end: missing.packet.offset + missing.packet.length },
  ]);
  expect(a.accept(initial.packet, initial.bytes)).toBeNull();
  const sealed = a.accept(missing.packet, missing.bytes);
  expect(sealed?.decode()).toMatchObject({
    kind: "range",
    range: { messages: [{ blocks: [{ text: "💬" }] }] },
  });
  expect(sealed?.definitions).toHaveLength(2);
});
it("requires an exact held value, including its incarnation and revision", () => {
  const { frames, begin } = parts(9, purpose, [
    { ...pages[0], held: true },
    pages[1],
  ]);
  const assemble = (revision: number) => {
    const a = new ChatPartAssembly(
      {
        ...scope,
        held: () => ({
          bytes: first,
          definition: { ...definition(1, first), revision },
        }),
      },
      begin,
    );
    return frames.map((f) => a.accept(f.packet, f.bytes)).at(-1);
  };
  expect(() => assemble(2)?.decode()).toThrow();
  expect(assemble(1)?.decode()).toMatchObject({
    kind: "range",
    range: { messages: [{ blocks: [{ text: "💬" }] }] },
  });
});
it.each([
  "corrupt",
  "foreign",
  "coordinate",
  "wrong-purpose",
  "different-read",
])("keeps %s bytes out of the store", (fault) => {
  const { frames, begin } = parts(9, purpose, pages);
  const a = new ChatPartAssembly(
    { ...scope, epicId: fault === "foreign" ? "other" : IDS.epicId },
    fault === "wrong-purpose"
      ? { ...begin, purpose: { type: "opening", at: 5 } }
      : fault === "different-read"
        ? { ...begin, purpose: { ...purpose, requestId: "other" } }
        : begin,
  );
  let published = 0;
  expect(() => {
    for (const f of frames) {
      const p = f.packet;
      const sealed = a.accept(
        fault === "coordinate" && p.end
          ? { ...p, objectOffset: p.objectOffset + 1 }
          : p,
        fault === "corrupt" && p.end ? new Uint8Array(f.bytes.length) : f.bytes,
      );
      if (sealed) {
        sealed.decode();
        published++;
      }
    }
  }).toThrow();
  expect(published).toBe(0);
});
it.each([5, 20])(
  "assembles a %i MB body with no intermediate dispatch",
  (mb) => {
    const id = "x".repeat(mb * 1_000_000);
    const bytes = encoder.encode(JSON.stringify(range(id)));
    const { frames, begin } = parts(9, purpose, [
      { slot: 1, held: false, bytes },
    ]);
    const a = new ChatPartAssembly(scope, begin);
    let seals = 0;
    for (const f of frames) {
      const result = a.accept(f.packet, f.bytes);
      if (result) {
        seals++;
        expect(f.packet.end).toBe(true);
        const decoded = result.decode();
        const msg = decoded.kind === "range" ? decoded.range.messages[0] : null;
        const block = msg?.role === "assistant" ? msg.blocks[0] : null;
        expect(
          block?.type === "text" && "text" in block && block.text === id,
        ).toBe(true);
      }
    }
    expect(seals).toBe(1);
  },
);
it("rejects a raw continuation instead of adding another assistant beside the joined message", () => {
  const bytes = encoder.encode(
    JSON.stringify(range("text")).replace(
      '"messageId":"a1"',
      '"messageId":"a1:cont:2"',
    ),
  );
  const { frames, begin } = parts(9, purpose, [
    { bytes, held: false, slot: 1 },
  ]);
  const a = new ChatPartAssembly(scope, begin);
  expect(() =>
    frames.map((f) => a.accept(f.packet, f.bytes)?.decode()),
  ).toThrow();
});
