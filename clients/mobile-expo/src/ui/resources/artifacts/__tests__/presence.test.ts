import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { updateYFragment } from "@tiptap/y-tiptap";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { documentReader, elementOf, nodeKey } from "../document/node";
import { openPresence, type Presence } from "../document/presence";

const { schema } = artifactDocumentBundle;

function words(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

const CONTENT: JsonContent[] = [
  words("intro"),
  {
    type: "bulletList",
    content: [{ type: "listItem", content: [words("item")] }],
  },
];
const PARAGRAPH = 0;
const LIST = 1;

function built(): Y.Doc {
  const doc = new Y.Doc();
  updateYFragment(
    doc,
    doc.getXmlFragment("default"),
    schema.nodeFromJSON({ type: "doc", content: CONTENT }),
    { mapping: new Map(), isOMark: new Map() },
  );
  return doc;
}

function copyOf(source: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

interface Room {
  readonly presence: Presence;
  readonly read: () => readonly JsonContent[];
  /** How many times this room has spoken. */
  readonly sent: () => number;
}

let rooms: Room[] = [];

function join(doc: Y.Doc): Room {
  const fragment = doc.getXmlFragment("default");
  let sent = 0;
  const presence = openPresence(
    doc,
    fragment,
    (bytes) => {
      sent++;
      for (const other of rooms)
        if (other.presence !== presence) other.presence.receive(bytes);
    },
    () => undefined,
  );
  const room = {
    presence,
    read: documentReader(fragment),
    sent: () => sent,
  };
  rooms.push(room);
  return room;
}

function stand(room: Room, part: number): void {
  const element = elementOf(room.read()[part]);
  if (element === null) throw new Error("No element.");
  room.presence.stand({ name: "Sam", color: "#123456" }, element);
}

/** The names a room sees, by which part they are in. */
function seen(room: Room): string[][] {
  const carets = room.presence.carets();
  return room
    .read()
    .map((node) => (carets.get(nodeKey(node)) ?? []).map(({ name }) => name));
}

beforeEach(() => {
  rooms = [];
});
afterEach(() => {
  rooms.forEach((room) => room.presence.leave());
});

describe("presence", () => {
  it.each([
    ["a paragraph", PARAGRAPH, [["Sam"], []]],
    ["a list", LIST, [[], ["Sam"]]],
  ])(
    "shows a person in %s to others, whether or not their doc was copied",
    (_, part, expected) => {
      const source = built();
      const mine = join(source);
      const copied = join(copyOf(source));
      const separate = join(built());
      stand(mine, part);
      expect(seen(copied)).toEqual(expected);
      expect(seen(separate)).toEqual(expected);
      expect(seen(mine)).toEqual([[], []]);
    },
  );

  it.each<[string, (room: Room) => void]>([
    [
      "stops standing",
      (room) => room.presence.stand({ name: "Sam", color: "" }, null),
    ],
    ["leaves", (room) => room.presence.leave()],
  ])("removes a person who %s", (_, go) => {
    const source = built();
    const mine = join(source);
    const other = join(copyOf(source));
    stand(mine, PARAGRAPH);
    go(mine);
    expect(seen(other)).toEqual([[], []]);
  });

  it("says it again only while standing", () => {
    const source = built();
    const mine = join(source);
    stand(mine, PARAGRAPH);
    // Someone who joins late has not heard it.
    const late = join(copyOf(source));
    mine.presence.repeat();
    expect(seen(late)).toEqual([["Sam"], []]);
    mine.presence.stand({ name: "Sam", color: "" }, null);
    const sent = mine.sent();
    mine.presence.repeat();
    expect(mine.sent()).toBe(sent);
  });

  it("sends nothing for someone who only reads", () => {
    const source = built();
    const writer = join(source);
    const reader = join(copyOf(source));
    stand(writer, PARAGRAPH);
    reader.presence.stand({ name: "Kim", color: "" }, null);
    reader.presence.repeat();
    reader.presence.leave();
    expect(reader.sent()).toBe(0);
  });
});
