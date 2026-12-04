import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { joinUpdates } from "../join-updates";

vi.mock("yjs", async (importOriginal) => {
  const yjs = await importOriginal<typeof Y>();
  return { ...yjs, mergeUpdates: vi.fn(yjs.mergeUpdates) };
});
const mergeUpdates = vi.mocked(Y.mergeUpdates);

/** One update for each key of a person who types, corrects and moves about. */
function typedUpdates(count: number): readonly Uint8Array[] {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const text = doc.getText("body");
  text.insert(0, "x".repeat(2000));
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  for (let key = 0; updates.length < count; key += 1) {
    const at = ((Math.floor(key / 200) * 37) % 1500) + (key % 200);
    text.insert(at, "a");
    if (key % 20 === 0) text.delete(at, 1);
  }
  return updates.slice(0, count);
}

it.each([1, 2, 32, 33, 1500])(
  "joins %i updates to the same bytes as one call",
  (count) => {
    const updates = typedUpdates(count);
    expect(joinUpdates(updates)).toEqual(Y.mergeUpdates([...updates]));
  },
);

it("joins later updates to a result it gave before", () => {
  const updates = typedUpdates(1500);
  const earlier = joinUpdates(updates.slice(0, 1000));
  expect(joinUpdates([earlier, joinUpdates(updates.slice(1000))])).toEqual(
    Y.mergeUpdates([...updates]),
  );
});

it("gives no call more than 32 updates, whose time grows with their square", () => {
  const updates = typedUpdates(1500);
  mergeUpdates.mockClear();
  joinUpdates(updates);
  const sizes = mergeUpdates.mock.calls.map(([group]) => group.length);
  expect(Math.max(...sizes)).toBe(32);
});
