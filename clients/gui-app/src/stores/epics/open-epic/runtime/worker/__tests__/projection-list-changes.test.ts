import { describe, expect, it } from "vitest";
import {
  createListChangeReceiver,
  createListChangeSender,
} from "../projection-list-changes";

type Row = { readonly id: string; readonly title: string };
type List = {
  readonly byId: Readonly<Record<string, Row>>;
  readonly allIds: readonly string[];
};

const row = (id: string, title: string): Row => ({ id, title });

function listOf(...rows: readonly Row[]): List {
  return {
    byId: Object.fromEntries(rows.map((entry) => [entry.id, entry])),
    allIds: rows.map((entry) => entry.id),
  };
}

/** Both ends of one bridge, with the clone a worker message goes through. */
function bridge() {
  const send = createListChangeSender();
  const receive = createListChangeReceiver();
  return (value: Readonly<Record<string, unknown>>) => {
    const message = send(value);
    const arrived = receive(structuredClone(message)) as Record<string, List>;
    return { message, arrived };
  };
}

describe("the chat list over the worker bridge", () => {
  it("sends only the rows that moved, and leaves every other row the window holds in place", () => {
    const cross = bridge();
    const [a, b, c] = [row("a", "A"), row("b", "B"), row("c", "C")];
    const first = cross({ chats: listOf(a, b, c), isDirty: false });
    expect(first.message).toEqual({ chats: listOf(a, b, c), isDirty: false });

    const next = listOf(a, row("b", "B renamed"), row("d", "D"));
    const second = cross({ chats: next, isDirty: true });

    expect(second.message).toEqual({
      isDirty: true,
      listChanges: [
        {
          key: "chats",
          ids: { allIds: ["a", "b", "d"] },
          tables: {
            byId: {
              set: { b: row("b", "B renamed"), d: row("d", "D") },
              removed: ["c"],
            },
          },
        },
      ],
    });
    expect(second.arrived).toEqual({ chats: next, isDirty: true });
    expect(second.arrived.chats.byId.a).toBe(first.arrived.chats.byId.a);
    // What arrived before is untouched: the store may still show it.
    expect(first.arrived.chats).toEqual(listOf(a, b, c));
  });

  it("keeps up over many changes, also when a list empties and fills again", () => {
    const cross = bridge();
    const a = row("a", "A");
    for (const list of [
      listOf(a),
      listOf(a, row("b", "B")),
      listOf(),
      listOf(row("b", "B again")),
      listOf(row("b", "B again"), a),
    ]) {
      expect(cross({ chats: list }).arrived).toEqual({ chats: list });
    }
  });

  it("gives two keys that were one object one object again", () => {
    const cross = bridge();
    const both = listOf(row("a", "A"));
    cross({ chats: both, chatRecords: both });

    const next = listOf(row("a", "A renamed"));
    const { arrived } = cross({ chats: next, chatRecords: next });

    expect(arrived).toEqual({ chats: next, chatRecords: next });
    expect(arrived.chatRecords).toBe(arrived.chats);
  });

  it("leaves a message without lists, and a foreign payload, as they are", () => {
    const cross = bridge();
    expect(cross({ isDirty: true }).arrived).toEqual({ isDirty: true });
    expect(createListChangeReceiver()("not a projection")).toBe(
      "not a projection",
    );
  });
});
