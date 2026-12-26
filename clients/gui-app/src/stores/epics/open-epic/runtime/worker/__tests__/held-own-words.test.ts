import { describe, expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  AcknowledgedBodyCutReader,
  type CapturedRendererBodyCut,
  type RendererBodyCutRef,
} from "../renderer-body-cut";
import { stageBodyObligation } from "../stage-artifact-body-replay";
import { BodyCarryAttempt, OwedBodyWork } from "../owed-body-work";
import { stageBodyCarries } from "../stage-body-carries";
import { NO_SESSION_RECORDS, type SessionRecords } from "../../session-records";

const artifactId = "held-own-words";
const bodyName = artifactBodyFragmentName(artifactId);
const history = "history";
/** The document the held edits are placed in. */
const placedGuid = "placed";
const binding = "binding";
const base = "Draft notes";
const typed = "abcdefgh";

interface Node {
  readonly name: string;
  readonly text?: string;
  readonly children?: readonly Node[];
}

const P = (text: string): Node => ({ name: "paragraph", text });
const list = (...items: string[]): Node => ({
  name: "bulletList",
  children: items.map((item) => ({ name: "listItem", children: [P(item)] })),
});
const table = (...cells: string[]): Node => ({
  name: "table",
  children: [
    {
      name: "tableRow",
      children: cells.map((cell) => ({
        name: "tableCell",
        children: [P(cell)],
      })),
    },
  ],
});

function build(node: Node): Y.XmlElement {
  const element = new Y.XmlElement(node.name);
  if (node.children !== undefined) element.insert(0, node.children.map(build));
  else if (node.text !== undefined && node.text !== "")
    element.insert(0, [new Y.XmlText(node.text)]);
  return element;
}

function html(node: Node): string {
  const inner =
    node.children === undefined
      ? (node.text ?? "")
      : node.children.map(html).join("");
  const tag = node.name.toLowerCase();
  return `<${tag}>${inner}</${tag}>`;
}

/** Numbers from 0 to 1, the same ones on every run (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

function replica(client: number, nodes: readonly Node[]): Y.Doc {
  const doc = new Y.Doc({ guid: history });
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  doc.getXmlFragment(bodyName).insert(0, nodes.map(build));
  return doc;
}

function copy(doc: Y.Doc, client: number): Y.Doc {
  const next = new Y.Doc({ guid: history });
  next.clientID = client;
  onTestFinished(() => next.destroy());
  Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
  return next;
}

function render(parent: Y.XmlFragment): string[] {
  return Array.from({ length: parent.length }, (_, index) => {
    const child = parent.get(index);
    if (child instanceof Y.XmlText) return child.toJSON();
    if (!(child instanceof Y.XmlElement)) throw new Error("expected element");
    const tag = child.nodeName.toLowerCase();
    return `<${tag}>${render(child).join("")}</${tag}>`;
  });
}

function shape(doc: Y.Doc): string[] {
  return render(doc.getXmlFragment(bodyName));
}

function withParagraph(
  doc: Y.Doc,
  path: readonly number[],
  visit: (paragraph: Y.XmlFragment) => void,
): void {
  let node: Y.XmlFragment = doc.getXmlFragment(bodyName);
  for (const index of path) {
    const child = node.get(index);
    if (!(child instanceof Y.XmlElement)) throw new Error("expected element");
    node = child;
  }
  if (!(node instanceof Y.XmlElement)) throw new Error("expected paragraph");
  visit(node);
}

/** A theirs-side change: someone else typed `text` at the end of a paragraph. */
function appendAt(doc: Y.Doc, path: readonly number[], text: string): void {
  withParagraph(doc, path, (paragraph) => {
    const leaf = paragraph.get(0);
    if (leaf instanceof Y.XmlText) leaf.insert(leaf.length, text);
    else paragraph.insert(0, [new Y.XmlText(text)]);
  });
}

/** A theirs-side change: someone else ended a paragraph with a hard break. */
function hardBreakAt(doc: Y.Doc, path: readonly number[]): void {
  withParagraph(doc, path, (paragraph) =>
    paragraph.insert(paragraph.length, [new Y.XmlElement("hardBreak")]),
  );
}

/** A theirs-side change: someone else moved the first paragraph below the second. */
function swapFirstTwo(doc: Y.Doc): void {
  const body = doc.getXmlFragment(bodyName);
  const first = body.get(0);
  if (!(first instanceof Y.XmlElement)) throw new Error("expected element");
  const moved = first.clone();
  doc.transact(() => {
    body.delete(0, 1);
    body.insert(1, [moved]);
  });
}

interface Held {
  readonly sequence: number;
  readonly raw: Uint8Array;
  readonly capture: CapturedRendererBodyCut;
  readonly cut: RendererBodyCutRef;
}

/** The writer: one document, one captured renderer edit per key. */
class Writer {
  readonly held: Held[] = [];
  private readonly reader = new AcknowledgedBodyCutReader();
  private next: number;

  constructor(
    readonly doc: Y.Doc,
    first: number,
  ) {
    this.next = first;
    onTestFinished(() => this.reader.destroy());
  }

  edit(mutate: () => void): void {
    const sequence = this.next++;
    const basis = { previous: null, update: Y.encodeStateAsUpdate(this.doc) };
    // As the editor sends it: with the deletions of this edit alone.
    const sent: Uint8Array[] = [];
    const record = (update: Uint8Array): void => {
      sent.push(update);
    };
    this.doc.on("update", record);
    this.doc.transact(mutate);
    this.doc.off("update", record);
    const raw = Y.mergeUpdates(sent);
    const capture = this.reader.capture(history, sequence, basis, raw);
    this.held.push({
      sequence,
      raw,
      capture,
      cut: {
        artifactId,
        binding,
        cutId: String(sequence),
        attachment: "old",
        sequence,
        capture: () => capture,
        state: () => "recoverable",
        isOwed: () => true,
        workerAttachment: () => null,
        retire: () => {},
      },
    });
  }

  type(path: readonly number[], keys: string): void {
    for (const key of keys) this.edit(() => appendAt(this.doc, path, key));
  }

  /** Types `keys` one by one from `at` in a paragraph's text. */
  typeAt(path: readonly number[], at: number, keys: string): void {
    for (const [index, key] of Array.from(keys).entries())
      this.edit(() =>
        withParagraph(this.doc, path, (paragraph) => {
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
          leaf.insert(at + index, key);
        }),
      );
  }

  deleteAt(path: readonly number[], at: number): void {
    this.edit(() =>
      withParagraph(this.doc, path, (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.delete(at, 1);
      }),
    );
  }

  backspace(path: readonly number[]): void {
    this.edit(() => {
      withParagraph(this.doc, path, (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.delete(leaf.length - 1, 1);
      });
    });
  }

  enter(index: number): void {
    this.edit(() =>
      this.doc.getXmlFragment(bodyName).insert(index, [build(P(""))]),
    );
  }
}

/** `held` as the app reads it back from the device after it was closed. */
function readBack(held: readonly Held[]): Held[] {
  const reader = new AcknowledgedBodyCutReader();
  onTestFinished(() => reader.destroy());
  return held.map(({ sequence, raw, capture: typed, cut }) => {
    const basis = {
      update: typed.baseUpdate,
      previous: null,
      restored: true,
    } as const;
    const capture = reader.capture(history, sequence, basis, raw);
    const readHeld = () => ({ docGuid: history, basis, update: raw });
    return {
      sequence,
      raw,
      capture,
      cut: { ...cut, capture: () => capture, readHeld },
    };
  });
}

const paths = ["install", "carry"] as const;
type Path = (typeof paths)[number];

/** What the server says once it took in the first `arrived` of the edits. */
function recordOf(held: readonly Held[], arrived: number): SessionRecords {
  const session = new Y.Doc();
  onTestFinished(() => session.destroy());
  Y.applyUpdate(
    session,
    arrived === 0
      ? held[0].capture.baseUpdate
      : held[arrived - 1].capture.localUpdate,
  );
  return new Map([[history, [Y.snapshot(session)]]]);
}

/** Held edits, and what the server says of the documents it was asked about. */
interface Named {
  readonly held: readonly Held[];
  readonly records: SessionRecords;
}

/** `held`, the first `arrived` of which the server's record names. */
function named(held: readonly Held[], arrived: number): Named {
  return { held, records: recordOf(held, arrived) };
}

interface Staged {
  readonly after: Y.Doc;
  readonly update: Uint8Array | null;
  readonly attempt: BodyCarryAttempt | null;
}

/** Place held edits on a copy of `head`, returning the head after the write. */
function stage(
  path: Path,
  head: Y.Doc,
  edits: readonly Held[] | Named,
  work: OwedBodyWork,
): Staged {
  const { held, records } =
    "records" in edits ? edits : { held: edits, records: NO_SESSION_RECORDS };
  const candidate = new Y.Doc({ guid: placedGuid });
  candidate.clientID = 901;
  onTestFinished(() => candidate.destroy());
  Y.applyUpdate(candidate, Y.encodeStateAsUpdate(head));
  let update: Uint8Array | null;
  let attempt: BodyCarryAttempt | null = null;
  if (path === "install") {
    const settled = stageBodyObligation({
      key: artifactId,
      fresh: candidate,
      work,
      sources: [],
      edits: held.map(({ sequence, raw, cut }) => ({
        source: { docGuid: history, attachment: "old" },
        sequence,
        update: raw,
        cut,
      })),
      target: { docGuid: placedGuid, attachment: "fresh", hold: "fresh-hold" },
      previous: null,
      records,
    });
    update = settled === null ? null : settled.update;
  } else {
    attempt = new BodyCarryAttempt();
    const staged = stageBodyCarries(
      artifactId,
      {
        candidate,
        authority: Y.snapshot(head),
        attempt,
        records,
      },
      held.map(({ capture, cut }) => ({
        work,
        sourceBinding: binding,
        source: capture,
        authored: cut,
      })),
    );
    expect(staged.unplacedCarries).toEqual([]);
    update = staged.update;
  }
  if (update !== null && update.byteLength === 0) update = null;
  const after = copy(head, 902);
  if (update !== null) Y.applyUpdate(after, update);
  return { after, update, attempt };
}

/** The text a staged update inserts. It must be plain inserted text only. */
function insertedText(update: Uint8Array | null): string {
  if (update === null) return "";
  const { structs, ds } = Y.decodeUpdate(update);
  expect(ds.clients.size).toBe(0);
  return structs
    .map((struct) => {
      if (!(struct instanceof Y.Item)) throw new Error("expected an item");
      if (!(struct.content instanceof Y.ContentString))
        throw new Error("expected inserted text");
      return struct.content.str;
    })
    .join("");
}

function writerOf(nodes: readonly Node[]): Writer {
  return new Writer(replica(101, nodes), 1);
}

describe.each(paths)("held own words on the %s path", (path) => {
  it.each([0, 1, 4, typed.length])(
    "completes a paragraph whose head holds %i of the held keys",
    (landed) => {
      const writer = writerOf([P(base)]);
      writer.type([0], typed);
      const head = replica(201, [P(base + typed.slice(0, landed))]);
      const { after, update } = stage(
        path,
        head,
        named(writer.held, landed),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P(base + typed))]);
      expect(insertedText(update)).toBe(typed.slice(landed));
      if (landed === typed.length) expect(update).toBeNull();
    },
  );

  it("completes the writer's paragraph and leaves another person's paragraph", () => {
    const writer = writerOf([P(base), P("Second")]);
    writer.type([0], typed);
    const head = replica(201, [P(base + typed.slice(0, 3)), P("Second")]);
    appendAt(head, [1], " theirs");
    const { after, update } = stage(
      path,
      head,
      named(writer.held, 3),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      html(P(base + typed)),
      html(P("Second theirs")),
    ]);
    expect(insertedText(update)).toBe(typed.slice(3));
  });

  it("puts the writer's words into the paragraph someone else typed on in", () => {
    const writer = writerOf([P(base)]);
    writer.type([0], typed);
    const head = replica(201, [P(base)]);
    appendAt(head, [0], " theirs");
    const { after, update } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P(base + typed + " theirs"))]);
    // Their characters stay the same Yjs items.
    expect(insertedText(update)).toBe(typed);
  });

  it("puts new words after the ones someone else typed at the same place while the writer was cut off", () => {
    const writer = writerOf([P("0123 <end>")]);
    writer.type([0], " abcd efghi jk");
    const head = replica(201, [P("0123 <end> ABCD EFGHI")]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      html(P("0123 <end> ABCD EFGHI abcd efghi jk")),
    ]);
  });

  it("keeps a word that begins like the other person's", () => {
    const writer = writerOf([P("the cat")]);
    writer.type([0], " sat");
    const head = replica(201, [P("the cat sits")]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("the cat sits sat"))]);
  });

  it.each([
    ["at the end of the line", "0123 <end>", " abcd efghi", " ABCD EFGH", ""],
    ["inside a word", "a word", "xyz", "ab", " here"],
  ])(
    "adds nothing when an earlier return already put the words there %s",
    (...[, before, keys, theirs, rest]) => {
      const writer = writerOf([P(before + rest)]);
      for (const [index, key] of Array.from(keys).entries())
        writer.edit(() =>
          withParagraph(writer.doc, [0], (paragraph) => {
            const leaf = paragraph.get(0);
            if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
            leaf.insert(before.length + index, key);
          }),
        );
      const first = stage(
        path,
        replica(201, [P(before + theirs + rest)]),
        named(writer.held, 0),
        new OwedBodyWork(),
      );
      const once = [html(P(before + theirs + keys + rest))];
      expect(shape(first.after)).toEqual(once);
      const again = replica(202, [P(before + theirs + keys + rest)]);
      const second = stage(
        path,
        again,
        named(writer.held, writer.held.length),
        new OwedBodyWork(),
      );
      expect(shape(second.after)).toEqual(once);
      expect(second.update).toBeNull();
    },
  );

  it("keeps two words of which the first three letters are the same", () => {
    const writer = writerOf([P("published")]);
    writer.type([0], " preview today");
    const head = replica(201, [P("published press")]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("published press preview today"))]);
  });

  it("removes bold from a line whose typed words the server has taken", () => {
    const bold = (client: number, rest: string): Y.Doc => {
      const doc = replica(client, [P("Draft" + rest)]);
      withParagraph(doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.format(0, 5, { bold: {} });
      });
      return doc;
    };
    const writer = new Writer(bold(101, " x"), 1);
    const type = (): void => appendAt(writer.doc, [0], " abc");
    const plain = (): void =>
      withParagraph(writer.doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.format(0, 5, { bold: null });
      });
    writer.edit(type);
    writer.edit(plain);
    const head = bold(201, " x abc peer");
    const { after } = stage(
      path,
      head,
      named(writer.held, 1),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("Draft x abc peer"))]);
  });

  it("deletes a word from the paragraph someone else typed on in", () => {
    const writer = writerOf([P("published words")]);
    writer.edit(() =>
      withParagraph(writer.doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.delete(10, 5);
      }),
    );
    const head = replica(201, [P("published words vz")]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("published  vz"))]);
  });

  it("takes back a letter typed into a word someone else typed on in", () => {
    const writer = writerOf([P("a word here")]);
    writer.edit(() =>
      withParagraph(writer.doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.insert(6, "xy");
      }),
    );
    writer.edit(() =>
      withParagraph(writer.doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.delete(7, 1);
      }),
    );
    const head = replica(201, [P("a wordab here")]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("a wordabx here"))]);
  });

  it("keeps every letter once when two people type into one line and one of them was cut off", () => {
    const failures: string[] = [];
    const start = "Base line of text";
    for (let seed = 1; seed <= 40; seed++) {
      let state = seed * 7919;
      const random = (below: number): number => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return Math.floor((state / 2147483648) * below);
      };
      const place = random(start.length + 1);
      const writer = writerOf([P(start)]);
      let typed = "";
      const change = (mutate: (leaf: Y.XmlText) => void): void =>
        writer.edit(() =>
          withParagraph(writer.doc, [0], (paragraph) => {
            const leaf = paragraph.get(0);
            if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
            mutate(leaf);
          }),
        );
      for (const key of " uno dos s tres".slice(random(2))) {
        const at = place + typed.length;
        if (typed !== "" && random(6) === 0) {
          change((leaf) => leaf.delete(at - 1, 1));
          typed = typed.slice(0, -1);
          continue;
        }
        change((leaf) => leaf.insert(at, key));
        typed += key;
      }
      const other = " olive s one two".slice(random(2));
      const otherPlace = random(2) === 0 ? place : random(start.length + 1);
      const saved =
        start.slice(0, otherPlace) + other + start.slice(otherPlace);
      const { after } = stage(
        path,
        replica(201, [P(saved)]),
        named(writer.held, 0),
        new OwedBodyWork(),
      );
      const letters = (text: string): string =>
        text.replaceAll(" ", "").split("").sort().join("");
      const shown = shape(after).join(" | ");
      if (
        letters(shown.replace(/<\/?paragraph>/gu, "")) !==
        letters(saved + typed)
      )
        failures.push(
          `${String(seed)}: ${start} + ${typed} + ${other} = ${shown}`,
        );
    }
    expect(failures).toEqual([]);
  });

  it("types on beside a hard break both have", () => {
    const start = replica(101, [P(base)]);
    hardBreakAt(start, [0]);
    const writer = new Writer(start, 1);
    writer.type([0], typed);
    const head = replica(201, [P(base + " theirs")]);
    hardBreakAt(head, [0]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 0),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      `<paragraph>${base}${typed} theirs<hardbreak></hardbreak></paragraph>`,
    ]);
  });

  it.each<readonly [string, (word: Y.XmlText) => void, string]>([
    ["adds a word", (word) => word.insert(5, " local"), " local"],
    ["types on in the word", (word) => word.insert(5, "bet"), "alphabet"],
    ["makes the word bold", (word) => word.format(0, 5, { bold: {} }), ""],
  ])(
    "keeps a word deleted beside a hard break when the writer %s",
    (_name, change, kept) => {
      const lines = (client: number, first: string, last: string): Y.Doc => {
        const doc = replica(client, [P(first)]);
        hardBreakAt(doc, [0]);
        withParagraph(doc, [0], (paragraph) =>
          paragraph.insert(paragraph.length, [new Y.XmlText(last)]),
        );
        return doc;
      };
      const writer = new Writer(lines(101, "alpha", "bravo"), 1);
      writer.edit(() =>
        withParagraph(writer.doc, [0], (paragraph) => {
          const word = paragraph.get(0);
          if (!(word instanceof Y.XmlText)) throw new Error("expected text");
          change(word);
        }),
      );
      const head = lines(201, "", "bravo peer");
      const { after } = stage(
        path,
        head,
        named(writer.held, 0),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([
        `<paragraph>${kept}<hardbreak></hardbreak>bravo peer</paragraph>`,
      ]);
    },
  );

  // The server took " local", typed key by key, and its answer never came.
  // Another person's later save left nothing that names the writer's words.
  // The server took some of the keys, and its answer never came. It says which
  // ones in its record of the writer's document.
  describe("words the server took without the writer knowing", () => {
    const text = (doc: Y.Doc): string =>
      shape(doc)
        .join("\n")
        .replaceAll(/<[^>]+>/gu, "");
    const countOf = (letter: string, inText: string): number =>
      inText.split(letter).length - 1;

    it("stay once, with every letter of both, wherever the other one typed", () => {
      const random = seeded(8);
      const pick = (count: number): number => Math.floor(random() * count);
      const word = (letters: string): string =>
        Array.from(
          { length: 1 + pick(5) },
          () => letters[pick(letters.length)],
        ).join("");
      for (let round = 0; round < 300; round++) {
        const first = pick(3) ? "12345" : "blab ola";
        const keys = ` ${word("aablo")}`;
        const writer = writerOf([P(first)]);
        writer.type([0], keys);
        const took = pick(keys.length + 1);
        const saved = first + keys.slice(0, took);
        const at = [0, first.length, saved.length][pick(3)];
        const head = saved.slice(0, at) + word("aablo x") + saved.slice(at);
        const { after } = stage(
          path,
          replica(201, [P(head)]),
          named(writer.held, took),
          new OwedBodyWork(),
        );
        const wanted = head + keys.slice(took);
        const result = text(after);
        const wrong = Array.from("ablox12345").filter(
          (letter) => countOf(letter, result) !== countOf(letter, wanted),
        );
        expect(
          wrong,
          JSON.stringify({ first, keys, took, head, result }),
        ).toEqual([]);
      }
    });

    it("are written again where no record names them, even where the text reads the same", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], " local");
      const { after } = stage(
        path,
        replica(201, [P("alpha local")]),
        writer.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha local local"))]);
    });

    it("are written again where another version of the words won over them", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], " local");
      const server = copy(writer.doc, 301);
      withParagraph(server, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        leaf.delete("alpha".length, " local".length);
      });
      const { after } = stage(
        path,
        replica(201, [P("alpha theirs")]),
        {
          held: writer.held,
          records: new Map([[history, [Y.snapshot(server)]]]),
        },
        new OwedBodyWork(),
      );
      expect(text(after)).toBe("alpha theirs local");
    });

    it("are written where the record is of another document", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], "x");
      const names = recordOf(writer.held, 1).get(history) ?? [];
      const { after } = stage(
        path,
        replica(201, [P("alpha")]),
        { held: writer.held, records: new Map([["another document", names]]) },
        new OwedBodyWork(),
      );
      expect(text(after)).toBe("alphax");
    });

    it("are gone where the writer took them back and that never arrived", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], " lx");
      writer.backspace([0]);
      const { after } = stage(
        path,
        replica(201, [P("alpha lx peer")]),
        named(writer.held, 3),
        new OwedBodyWork(),
      );
      expect(text(after)).toBe("alpha l peer");
    });

    it("stay once with their typing mistakes and corrections", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], " lx");
      writer.backspace([0]);
      writer.type([0], "ocal");
      const { after, update } = stage(
        path,
        replica(201, [P("alpha local peer")]),
        named(writer.held, writer.held.length),
        new OwedBodyWork(),
      );
      expect(text(after)).toBe("alpha local peer");
      expect(update).toBeNull();
    });

    it("stay once when they were placed in a second document that is gone too", () => {
      const writer = writerOf([P("alpha")]);
      writer.type([0], " local");
      const work = new OwedBodyWork();
      const second = replica(201, [P("alpha")]);
      const placed = stage(path, second, writer.held, work);
      placed.attempt?.offered();
      expect(text(placed.after)).toBe("alpha local");
      const third = replica(301, [P("alpha local")]);
      const taken = new Map([[placedGuid, [Y.snapshot(placed.after)]]]);
      const { after, update } = stage(
        path,
        third,
        { held: writer.held, records: taken },
        work,
      );
      expect(text(after)).toBe("alpha local");
      expect(update).toBeNull();
    });

    it("are written again where a second document had them already but no longer keeps them", () => {
      const writer = writerOf([P("alpha")]);
      const older = Y.snapshot(writer.doc);
      writer.type([0], " local");
      const work = new OwedBodyWork();
      const placed = stage(path, writer.doc, writer.held, work);
      placed.attempt?.offered();
      expect(placed.update).toBeNull();
      const records = new Map([
        [history, [older]],
        [placedGuid, [older]],
      ]);
      const { after } = stage(
        path,
        replica(301, [P("alpha")]),
        { held: writer.held, records },
        work,
      );
      expect(text(after)).toBe("alpha local");
    });
  });

  // The server took every key, also the backspaces, and its answer never came.
  it("completes the writer's word where someone else typed after its landed start", () => {
    const writer = writerOf([P(base)]);
    writer.type([0], typed);
    const head = replica(201, [P(base + typed.slice(0, 3))]);
    appendAt(head, [0], " theirs");
    const { after } = stage(
      path,
      head,
      named(writer.held, 3),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P(base + typed + " theirs"))]);
  });

  /** Keys alternate paragraphs; every key landed before the server change. */
  function alternating(): { writer: Writer; head: Y.Doc } {
    const writer = writerOf([P("alpha"), P("beta")]);
    writer.type([0], " one");
    writer.type([1], " two");
    writer.type([0], "!");
    return { writer, head: replica(201, [P("alpha one!"), P("beta two")]) };
  }

  it("completes paragraphs typed in alternately when the head holds every key in place", () => {
    const { writer, head } = alternating();
    const { after, update } = stage(
      path,
      head,
      named(writer.held, writer.held.length),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("alpha one!")), html(P("beta two"))]);
    expect(update).toBeNull();
  });

  it.each([
    {
      change: "ended the writer's landed paragraph with a hard break",
      theirs: (head: Y.Doc) => hardBreakAt(head, [0]),
      expected: [
        "<paragraph>alpha one!<hardbreak></hardbreak></paragraph>",
        html(P("beta two")),
      ],
    },
    {
      change: "swapped the writer's two landed paragraphs",
      theirs: swapFirstTwo,
      expected: [html(P("beta two")), html(P("alpha one!"))],
    },
  ])(
    "shows what they left and loses nothing of the writer's when they $change",
    ({ theirs, expected }) => {
      const { writer, head } = alternating();
      theirs(head);
      const { after } = stage(
        path,
        head,
        named(writer.held, writer.held.length),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual(expected);
    },
  );

  /** "Hel" of a new paragraph landed; then they added a paragraph at `at`. */
  function newParagraphWithTheirs(at: number): {
    writer: Writer;
    head: Y.Doc;
  } {
    const writer = writerOf([P(base)]);
    writer.enter(1);
    writer.type([1], "Hello");
    const head = replica(201, [P(base), P("Hel")]);
    head.getXmlFragment(bodyName).insert(at, [build(P("Theirs"))]);
    return { writer, head };
  }

  it("completes the writer's landed new paragraph when they added a paragraph below it", () => {
    const { writer, head } = newParagraphWithTheirs(2);
    const { after, update } = stage(
      path,
      head,
      named(writer.held, 4),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      html(P(base)),
      html(P("Hello")),
      html(P("Theirs")),
    ]);
    expect(insertedText(update)).toBe("lo");
  });

  it("completes the writer's landed new paragraph when they added a paragraph above it", () => {
    const { writer, head } = newParagraphWithTheirs(1);
    const { after } = stage(
      path,
      head,
      named(writer.held, 4),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      html(P(base)),
      html(P("Theirs")),
      html(P("Hello")),
    ]);
  });

  it.each([0, 3])(
    "completes a new paragraph in place when the head holds %i of its keys",
    (landed) => {
      const writer = writerOf([P(base)]);
      writer.enter(1);
      writer.type([1], typed);
      const head = replica(201, [P(base), P(typed.slice(0, landed))]);
      const { after } = stage(
        path,
        head,
        named(writer.held, landed === 0 ? 0 : landed + 1),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P(base)), html(P(typed))]);
    },
  );

  it.each([
    {
      name: "a list item",
      doc: (own: string, other: string) => [list("one" + own, other)],
      at: [0, 0, 0],
      expected: [list("one" + typed, "two")],
      theirs: false,
    },
    {
      name: "a table cell",
      doc: (own: string, other: string) => [table("one" + own, other)],
      at: [0, 0, 0, 0],
      expected: [table("one" + typed, "two")],
      theirs: false,
    },
    {
      name: "a list item while someone else changed another item",
      doc: (own: string, other: string) => [list("one" + own, other)],
      at: [0, 0, 0],
      expected: [list("one" + typed, "two theirs")],
      theirs: true,
    },
  ])("completes $name in place", ({ doc, at, expected, theirs }) => {
    const writer = writerOf(doc("", "two"));
    writer.type(at, typed);
    const head = replica(
      201,
      doc(typed.slice(0, 3), theirs ? "two theirs" : "two"),
    );
    const { after } = stage(
      path,
      head,
      named(writer.held, 3),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual(expected.map(html));
  });

  it("completes the second of two identical paragraphs and leaves the first", () => {
    const writer = writerOf([P("Same"), P("Same")]);
    writer.type([1], typed);
    const head = replica(201, [P("Same"), P("Same" + typed.slice(0, 3))]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 3),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([html(P("Same")), html(P("Same" + typed))]);
  });

  it("takes the paragraph aligned with the writer's, not a lookalike of its later state", () => {
    const writer = writerOf([P("Same"), P("Same")]);
    writer.type([1], typed.slice(0, 4));
    const head = replica(201, [
      P("Same" + typed.slice(0, 2)),
      P("Same" + typed.slice(0, 3)),
    ]);
    const { after } = stage(
      path,
      head,
      named(writer.held, 3),
      new OwedBodyWork(),
    );
    expect(shape(after)).toEqual([
      html(P("Same" + typed.slice(0, 2))),
      html(P("Same" + typed.slice(0, 4))),
    ]);
  });

  it.each(["a", "ab"])(
    "completes typing that was deleted back when the head holds %s",
    (landed) => {
      const writer = writerOf([P(base)]);
      writer.type([0], "abc");
      writer.backspace([0]);
      writer.backspace([0]);
      writer.type([0], "d");
      const head = replica(201, [P(base + landed)]);
      const { after } = stage(
        path,
        head,
        named(writer.held, landed.length),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P(base + "ad"))]);
    },
  );

  it("writes a later change into a paragraph the head already matched", () => {
    const writer = writerOf([P(base)]);
    writer.type([0], "abc");
    const work = new OwedBodyWork();
    const head = replica(201, [P(base + "a")]);
    const first = stage(path, head, named(writer.held.slice(0, 1), 1), work);
    expect(first.update).toBeNull();
    const second = stage(path, first.after, writer.held.slice(1), work);
    expect(shape(second.after)).toEqual([html(P(base + "abc"))]);
  });
});

// The install path stages onto the seed itself, so it has no such state.
it("keeps both paragraphs when only the window's display holds the writer's words", () => {
  const writer = writerOf([P(base)]);
  writer.type([0], typed);
  const seed = replica(201, [P(base)]);
  const display = copy(seed, 301);
  appendAt(display, [0], typed);
  const staged = stageBodyCarries(
    artifactId,
    {
      candidate: display,
      authority: Y.snapshot(seed),
      attempt: new BodyCarryAttempt(),
    },
    writer.held.map(({ capture, cut }) => ({
      work: new OwedBodyWork(),
      sourceBinding: binding,
      source: capture,
      authored: cut,
    })),
  );
  expect(staged.unplacedCarries).toEqual([]);
  expect(staged.update).not.toBeNull();
  const served = copy(seed, 302);
  if (staged.update !== null) Y.applyUpdate(served, staged.update);
  expect(shape(served)).toEqual([html(P(base)), html(P(base + typed))]);
  expect(shape(display)).toEqual([
    html(P(base + typed)),
    html(P(base + typed)),
  ]);
});

describe.each(paths)(
  "a writer's own formatting the server's copy lacks, on the %s path",
  (path) => {
    it.each([
      ["bold", { bold: {} }],
      ["comment anchor", { threadAnchor: { threadId: "thread-1" } }],
    ] as const)(
      "takes off a %s the writer removed and the server's still has",
      (_name, mark) => {
        const writer = writerOf([P("Intro")]);
        withParagraph(writer.doc, [0], (paragraph) => {
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
          leaf.format(0, 5, mark);
        });
        writer.edit(() =>
          withParagraph(writer.doc, [0], (paragraph) => {
            const leaf = paragraph.get(0);
            if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
            leaf.format(
              0,
              5,
              Object.fromEntries(Object.keys(mark).map((key) => [key, null])),
            );
          }),
        );
        const head = replica(201, [P("Intro more")]);
        withParagraph(head, [0], (paragraph) => {
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
          leaf.format(0, 5, mark);
        });
        const { after } = stage(path, head, writer.held, new OwedBodyWork());
        expect(shape(after)).toEqual([html(P("Intro more"))]);
      },
    );
  },
);

describe.each(paths)(
  "edits of which the server does not say whether they arrived, on the %s path",
  (path) => {
    /** `lines` after the writer's edits are placed there without an answer. */
    function place(writer: Writer, lines: readonly Node[]): string[] {
      const head = replica(201, lines);
      return shape(stage(path, head, writer.held, new OwedBodyWork()).after);
    }

    /** The writer selects their line and types `keys` in its place. */
    function retyped(keys: string): Writer {
      const writer = writerOf([P("ship it"), P("Last")]);
      writer.edit(() =>
        withLeaf(writer.doc, [0], (leaf) => {
          leaf.delete(0, leaf.length);
          leaf.insert(0, keys[0]);
        }),
      );
      writer.type([0], keys.slice(1));
      return writer;
    }

    function withLeaf(
      doc: Y.Doc,
      at: readonly number[],
      visit: (leaf: Y.XmlText) => void,
    ): void {
      withParagraph(doc, at, (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        visit(leaf);
      });
    }

    it.each([
      ["a copy written on", "ship it now"],
      ["a copy with words in front", "please ship it"],
      ["one that resembles it", "ship this"],
    ])("leave %s alone below a line the writer retyped", (_name, theirs) => {
      const lines = [P("ask first"), P(theirs), P("Last")];
      const placed = place(retyped("ask first"), lines);
      expect(placed).toContain(html(P(theirs)));
      expect(placed).toContain(html(P("ask first")));
      expect(placed.at(-1)).toBe(html(P("Last")));
    });

    it("replace an identical copy of the old line where no record names the earlier retype (accepted cost)", () => {
      const lines = [P("ask first"), P("ship it"), P("Last")];
      expect(place(retyped("ask first"), lines)).toEqual(
        [P("ask first"), P("ask first"), P("Last")].map(html),
      );
    });

    it("replace an unchanged line in place where the retype had not arrived", () => {
      expect(place(retyped("ask first"), [P("ship it"), P("Last")])).toEqual(
        [P("ask first"), P("Last")].map(html),
      );
    });

    it.each<readonly [string, (writer: Writer) => void, readonly Node[]]>([
      ["letters", (writer) => writer.backspace([0]), [P("ship i"), P("Last")]],
      [
        "a word",
        (writer) =>
          writer.edit(() =>
            withLeaf(writer.doc, [0], (leaf) => leaf.delete(0, 5)),
          ),
        [P("it"), P("Last")],
      ],
      [
        "the line",
        (writer) =>
          writer.edit(() => writer.doc.getXmlFragment(bodyName).delete(0, 1)),
        [P("Last")],
      ],
    ])(
      "apply deleting %s when the served line is unchanged",
      (_name, change, expected) => {
        const lines = [P("ship it"), P("Last")];
        const writer = writerOf(lines);
        change(writer);
        expect(place(writer, lines)).toEqual(expected.map(html));
      },
    );

    it("apply only the remaining Backspace when the first of two had already arrived", () => {
      const writer = writerOf([P("ship it"), P("Last")]);
      writer.backspace([0]);
      writer.backspace([0]);
      expect(place(writer, [P("ship i"), P("Last")])).toEqual(
        [P("ship "), P("Last")].map(html),
      );
    });

    it("delete nothing where someone else changed the same line", () => {
      const writer = writerOf([P("ship it"), P("Last")]);
      writer.backspace([0]);
      expect(place(writer, [P("ship it colleague"), P("Last")])).toEqual(
        [P("ship it colleague"), P("Last")].map(html),
      );
    });

    it("delete a list item when the served list is unchanged", () => {
      const lines = [list("alpha", "bravo"), P("Last")];
      const writer = writerOf(lines);
      writer.edit(() =>
        withParagraph(writer.doc, [0], (items) => items.delete(1, 1)),
      );
      expect(place(writer, lines)).toEqual(
        [list("alpha"), P("Last")].map(html),
      );
    });

    it("type on at the end of a line as the writer knew it", () => {
      const writer = writerOf([P("ship it"), P("Last")]);
      writer.type([0], " now");
      expect(place(writer, [P("ship it"), P("Last")])).toEqual(
        [P("ship it now"), P("Last")].map(html),
      );
    });

    it("type inside a line as the writer knew it", () => {
      const writer = writerOf([P("ship it"), P("Last")]);
      for (const [index, key] of [..."all "].entries())
        writer.edit(() =>
          withLeaf(writer.doc, [0], (leaf) => leaf.insert(5 + index, key)),
        );
      expect(place(writer, [P("ship it"), P("Last")])).toEqual(
        [P("ship all it"), P("Last")].map(html),
      );
    });

    it("leave a modified old line alone where the app was closed since and may have placed them", () => {
      const { held } = retyped("ask first");
      const later = [P("ask first"), P("ship it now"), P("Last")];
      const notArrived = named(readBack(held), 0);
      const { after } = stage(
        path,
        replica(201, later),
        notArrived,
        new OwedBodyWork(),
      );
      expect(shape(after)).toContain(html(P("ship it now")));
      expect(shape(after)).toContain(html(P("ask first")));
    });

    it("do not type again what the writer typed and deleted", () => {
      const writer = writerOf([P("ship it"), P("Last")]);
      writer.type([0], " nwo");
      for (let count = 0; count < 2; count++) writer.backspace([0]);
      writer.type([0], "ow");
      expect(place(writer, [P("ship it"), P("Last")])).toEqual(
        [P("ship it now"), P("Last")].map(html),
      );
    });
  },
);

describe("a carry from an empty document", () => {
  /** The writer's carry onto `head`, with the server's copy known or not. */
  function carryOnto(
    head: Y.Doc,
    held: readonly Held[],
    known: boolean,
  ): { readonly after: Y.Doc; readonly update: Uint8Array | null } {
    const candidate = copy(head, 901);
    const staged = stageBodyCarries(
      artifactId,
      {
        candidate,
        authority: known ? Y.snapshot(head) : null,
        attempt: new BodyCarryAttempt(),
      },
      held.map(({ capture, cut }) => ({
        work: new OwedBodyWork(),
        sourceBinding: binding,
        source: capture,
        authored: cut,
      })),
    );
    const after = copy(head, 902);
    if (staged.update !== null) Y.applyUpdate(after, staged.update);
    return { after, update: staged.update };
  }

  it("adds no empty paragraph when the server's copy is known and holds the writer's per-key words from the same history, with later words", () => {
    const writer = writerOf([]);
    writer.enter(0);
    writer.type([0], "Doc B");
    const head = copy(writer.doc, 201);
    appendAt(head, [0], " later");

    const { after, update } = carryOnto(head, writer.held, true);

    expect(shape(after)).toEqual(["<paragraph>Doc B later</paragraph>"]);
    expect(update === null || update.byteLength === 0).toBe(true);
  });

  it("today's result with an unknown server copy: the writer's one cut from empty and later words from the same history keep both paragraphs and write", () => {
    const writer = writerOf([]);
    writer.edit(() =>
      writer.doc.getXmlFragment(bodyName).insert(0, [build(P("Doc B start."))]),
    );
    const head = copy(writer.doc, 201);
    appendAt(head, [0], " later");

    const { after, update } = carryOnto(head, writer.held, false);

    expect(shape(after)).toEqual([
      "<paragraph>Doc B start. later</paragraph>",
      "<paragraph>Doc B start.</paragraph>",
    ]);
    expect(update).not.toBeNull();
  });
});

describe.each(paths)(
  "a block the writer typed in while another person changed what is around it, on the %s path",
  (path) => {
    const heading = (text: string): Node => ({ name: "heading", text });
    const code = (text: string): Node => ({ name: "codeBlock", text });
    const rows = (...texts: string[]): Node => ({
      name: "table",
      children: texts.flatMap((text) => table(text, "end").children ?? []),
    });
    /** Each kind of block with a text in it, and the way to that text. */
    const kinds: readonly (readonly [
      string,
      (text: string) => Node,
      readonly number[],
    ])[] = [
      ["paragraph", P, []],
      ["heading", heading, []],
      ["code block", code, []],
      ["list", (text) => list("one", text, "two"), [1, 0]],
      ["table", (text) => rows("one", text), [1, 0, 0]],
    ];
    const others = {
      "added one like it directly above": (above, own, added) => [
        above,
        added,
        own,
      ],
      "added a paragraph directly above": (above, own) => [
        above,
        P("a note"),
        own,
      ],
      "added two directly above": (above, own, added) => [
        above,
        added,
        P("a note"),
        own,
      ],
      "deleted the one above": (_, own) => [own],
    } satisfies Record<
      string,
      (above: Node, own: Node, added: Node) => readonly Node[]
    >;
    const body = (blocks: readonly Node[]): Node[] => [
      P("Intro"),
      ...blocks,
      P("Last"),
    ];

    it("keeps the typing in its list where they changed the first and last item and added another list below", () => {
      const writer = writerOf(body([list("alpha", "bravo", "charlie")]));
      writer.type([1, 1, 0], " local");
      const others = list("alarm", "delta", "echo");
      const head = replica(201, body([list("first", "bravo", "last"), others]));
      const { after } = stage(path, head, writer.held, new OwedBodyWork());
      expect(shape(after)).toEqual(
        body([list("first", "bravo local", "last"), others]).map(html),
      );
    });

    it("counts an item that stands twice in its list once in another list", () => {
      for (const others of [list("one", "zzz"), list("zzz", "one")]) {
        const writer = writerOf(body([list("one", "one")]));
        writer.type([1, 1, 0], " local");
        const head = replica(201, body([list("two", "two"), others]));
        const { after } = stage(path, head, writer.held, new OwedBodyWork());
        expect(shape(after).slice(2)).toEqual([html(others), html(P("Last"))]);
        expect(shape(after)[1]).toContain("one local");
      }
    });

    it("stays one where a retyped item had arrived and a list like the old one stands below it", () => {
      const writer = writerOf(body([list("alpha")]));
      writer.edit(() =>
        withParagraph(writer.doc, [1, 0, 0], (paragraph) => {
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
          leaf.delete(0, leaf.length);
          leaf.insert(0, "omega");
        }),
      );
      const nodes = body([list("omega"), list("alpha", "other")]);
      const { after } = stage(
        path,
        replica(201, nodes),
        named(writer.held, writer.held.length),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual(nodes.map(html));
    });

    const single = {
      paragraph: P,
      heading,
      "code block": code,
      list: (text: string) => list(text),
    };
    const changesOfKind: readonly (readonly [
      keyof typeof single,
      keyof typeof single,
    ])[] = [
      ["paragraph", "heading"],
      ["paragraph", "code block"],
      ["paragraph", "list"],
      ["heading", "paragraph"],
      ["code block", "paragraph"],
      ["list", "paragraph"],
    ];
    describe.each(changesOfKind)("a %s the writer made a %s", (from, to) => {
      const change = (keys: string): Writer => {
        const writer = writerOf(body([single[from]("alpha")]));
        writer.edit(() => {
          const fragment = writer.doc.getXmlFragment(bodyName);
          fragment.delete(1, 1);
          fragment.insert(1, [build(single[to]("alpha"))]);
        });
        writer.type(to === "list" ? [1, 0, 0] : [1], keys);
        return writer;
      };

      it.each([
        ["an empty one", ""],
        ["a filled one", "other"],
        ["one that begins alike", "apple"],
      ])(
        "stays one where it had arrived and %s of the old kind stands below it",
        (_name, text) => {
          for (const keys of ["", " local"]) {
            const nodes = body([
              single[to](`alpha${keys}`),
              single[from](text),
            ]);
            const writer = change(keys);
            const { after } = stage(
              path,
              replica(201, nodes),
              named(writer.held, writer.held.length),
              new OwedBodyWork(),
            );
            expect(shape(after)).toEqual(nodes.map(html));
          }
        },
      );

      it("is made where it had not arrived and another person has the same one above", () => {
        const above = single[to]("alpha");
        const { after } = stage(
          path,
          replica(201, body([above, single[from]("alpha")])),
          named(change("").held, 0),
          new OwedBodyWork(),
        );
        expect(shape(after)).toEqual(body([above, above]).map(html));
      });

      it("stays one where it had arrived and a copy of the old one was pasted below it", () => {
        const writer = change(" local");
        const nodes = body([single[to]("alpha local"), single[from]("alpha")]);
        const { after } = stage(
          path,
          replica(201, nodes),
          named(writer.held, writer.held.length),
          new OwedBodyWork(),
        );
        expect(shape(after)).toEqual(nodes.map(html));
      });

      it("is made where it had not arrived and one of the new kind stands below it", () => {
        const below = single[to]("apple");
        const { after } = stage(
          path,
          replica(201, body([single[from]("alpha"), below])),
          named(change(" local").held, 0),
          new OwedBodyWork(),
        );
        expect(shape(after)).toEqual(
          body([single[to]("alpha local"), below]).map(html),
        );
      });
    });

    describe.each(kinds)("a %s", (_, block, at) => {
      const above = block("ship it");
      const added = block("ask again");
      const typeIn = (keys: string): Writer => {
        const writer = writerOf(body([above, block("alpha bravo")]));
        writer.type([2, ...at], keys);
        return writer;
      };

      it.each(Object.entries(others))(
        "takes the typing and stays one where they %s",
        (_name, change) => {
          const writer = typeIn(" local");
          const head = replica(
            201,
            body(change(above, block("alpha bravo"), added)),
          );
          const { after } = stage(path, head, writer.held, new OwedBodyWork());
          expect(shape(after)).toEqual(
            body(change(above, block("alpha bravo local"), added)).map(html),
          );
        },
      );

      it.each(Object.entries(others))(
        "stays one where the typing had arrived and they %s",
        (_name, change) => {
          const writer = typeIn(" local");
          const nodes = body(change(above, block("alpha bravo local"), added));
          const { after } = stage(
            path,
            replica(201, nodes),
            named(writer.held, writer.held.length),
            new OwedBodyWork(),
          );
          expect(shape(after)).toEqual(nodes.map(html));
        },
      );

      it("leaves a copy of its earlier text alone that they pasted directly below", () => {
        for (const arrived of [" lo", " local"]) {
          const writer = typeIn(" local");
          const copied = block("alpha bravo");
          const { after } = stage(
            path,
            replica(201, body([above, block(`alpha bravo${arrived}`), copied])),
            named(writer.held, arrived.length),
            new OwedBodyWork(),
          );
          expect(shape(after)).toEqual(
            body([above, block("alpha bravo local"), copied]).map(html),
          );
        }
      });

      it("leaves a copy of its earlier text alone that they added elsewhere", () => {
        const writer = typeIn(" local");
        const nodes = [
          ...body([above, block("alpha bravo local")]),
          block("alpha bravo"),
        ];
        const { after } = stage(
          path,
          replica(201, nodes),
          named(writer.held, writer.held.length),
          new OwedBodyWork(),
        );
        expect(shape(after)).toEqual(nodes.map(html));
      });
    });
  },
);

describe.each(paths)(
  "a word typed in the middle of a line as the document moves (%s)",
  (path) => {
    const word = "Zug ";
    const line = "alpha zwei one";

    function writer(): Writer {
      const typing = new Writer(replica(101, [P(line)]), 1);
      typing.typeAt([0], "alpha zwei ".length, word);
      return typing;
    }

    it("stands in the line where the server cannot say what arrived", () => {
      const { after, update } = stage(
        path,
        replica(301, [P(line)]),
        writer().held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha zwei Zug one"))]);
      expect(update && Y.decodeUpdate(update).ds.clients.size).toBe(0);
    });

    it("stands in the line someone else types in at that moment", () => {
      const head = replica(301, [P(line)]);
      const theirs = copy(head, 302);
      const { after } = stage(path, head, writer().held, new OwedBodyWork());
      appendAt(theirs, [0], " ALSO");
      Y.applyUpdate(after, Y.encodeStateAsUpdate(theirs));
      expect(shape(after)).toEqual([html(P("alpha zwei Zug one ALSO"))]);
    });

    it("stands in the line with a second word typed in it", () => {
      const typing = writer();
      typing.typeAt([0], "alpha ".length, "neu ");
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha neu zwei Zug one"))]);
    });

    it("stands in the line without the letter the writer took back", () => {
      const typing = writer();
      typing.deleteAt([0], "alpha zwei Zu".length);
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha zwei Zu one"))]);
    });

    /** The first line and its first text. */
    const first = (
      doc: Y.Doc,
      visit: (leaf: Y.XmlText, paragraph: Y.XmlFragment) => void,
    ): void =>
      withParagraph(doc, [0], (paragraph) => {
        const leaf = paragraph.get(0);
        if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
        visit(leaf, paragraph);
      });
    const deletesZwei = (typing: Writer): void => {
      const at = shape(typing.doc)[0].indexOf("zwei") - "<paragraph>".length;
      for (const key of [4, 3, 2, 1, 0]) typing.deleteAt([0], at + key);
    };
    const typesZug = (typing: Writer): void => {
      const at = shape(typing.doc)[0].indexOf("one") - "<paragraph>".length;
      typing.typeAt([0], at, word);
    };
    it.each([
      {
        name: "typed the word and then deleted another one in the line",
        edits: [typesZug, deletesZwei],
        own: [P("alpha Zug one")],
      },
      {
        name: "deleted a word in the line and then typed this one",
        edits: [deletesZwei, typesZug],
        own: [P("alpha Zug one")],
      },
      {
        name: "typed the word and pressed Enter after it",
        edits: [
          typesZug,
          (typing: Writer) =>
            typing.edit(() => {
              first(typing.doc, (leaf) =>
                leaf.delete("alpha zwei Zug".length, " one".length),
              );
              typing.doc.getXmlFragment(bodyName).insert(1, [build(P(" one"))]);
            }),
        ],
        own: [P("alpha zwei Zug"), P(" one")],
      },
      {
        name: "typed the word and set a line break after it",
        edits: [
          typesZug,
          (typing: Writer) =>
            typing.edit(() =>
              first(typing.doc, (leaf, paragraph) => {
                leaf.delete("alpha zwei Zug".length, " one".length);
                paragraph.insert(1, [
                  new Y.XmlElement("hardBreak"),
                  new Y.XmlText(" one"),
                ]);
              }),
            ),
        ],
        own: null,
      },
      {
        name: "typed the word and set a mention after it",
        edits: [
          typesZug,
          (typing: Writer) =>
            typing.edit(() =>
              first(typing.doc, (leaf, paragraph) => {
                const mention = new Y.XmlElement("mention");
                mention.setAttribute("id", "A");
                leaf.delete("alpha zwei Zug".length, " one".length);
                paragraph.insert(1, [mention, new Y.XmlText(" one")]);
              }),
            ),
        ],
        own: null,
      },
    ])(
      "updates the unchanged line in place where the writer $name",
      ({ edits, own }) => {
        const typing = new Writer(replica(101, [P(line), P("Last")]), 1);
        for (const edit of edits) edit(typing);
        const { after } = stage(
          path,
          replica(301, [P(line), P("Last")]),
          typing.held,
          new OwedBodyWork(),
        );
        const written = shape(typing.doc).slice(0, -1);
        expect(shape(after)).toEqual([...written, html(P("Last"))]);
        if (own !== null) expect(written).toEqual(own.map(html));
      },
    );

    it("keeps both the untouched prefix and the writer's later edit where someone else deleted in the line between two keys", () => {
      const typing = new Writer(replica(101, [P(line)]), 1);
      typing.typeAt([0], "alpha zwei ".length, "Zu");
      first(typing.doc, (leaf) => leaf.delete(0, "alpha ".length));
      typing.typeAt([0], "zwei Zu".length, "g ");
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha zwei Zug one"))]);
    });

    it("keeps a skipped deletion with later typing only in that paragraph", () => {
      const typing = new Writer(
        replica(101, [P("cats"), P("anchor"), P("tree")]),
        1,
      );
      typing.backspace([0]);
      typing.type([2], "s");
      typing.type([0], "!");
      const { after } = stage(
        path,
        replica(301, [P("two cats"), P("anchor"), P("old tree")]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual(
        [P("two cats"), P("cat!"), P("anchor"), P("old trees")].map(html),
      );
    });

    it("stands in the line and applies the writer's deletions in another unchanged line", () => {
      const typing = new Writer(replica(101, [P(line), P("other words")]), 1);
      typing.typeAt([0], "alpha zwei ".length, word);
      for (let count = 0; count < 6; count++) typing.backspace([1]);
      const { after } = stage(
        path,
        replica(301, [P(line), P("other words")]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual(
        [P("alpha zwei Zug one"), P("other")].map(html),
      );
    });

    it("stands in the line where the writer made it bold", () => {
      const typing = writer();
      typing.edit(() =>
        first(typing.doc, (leaf) =>
          leaf.format("alpha zwei ".length, "Zug".length, { bold: {} }),
        ),
      );
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual(shape(typing.doc));
    });

    it("is there once where one of two equal lines is gone", () => {
      const typing = new Writer(replica(101, [P(line), P(line)]), 1);
      typing.typeAt([1], "alpha zwei ".length, word);
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        typing.held,
        new OwedBodyWork(),
      );
      expect(shape(after).join().split("Zug")).toHaveLength(2);
      expect(shape(after).join()).toContain(line);
    });

    it("stands in the line where the app was closed in between", () => {
      const { after } = stage(
        path,
        replica(301, [P(line)]),
        readBack(writer().held),
        new OwedBodyWork(),
      );
      expect(shape(after)).toEqual([html(P("alpha zwei Zug one"))]);
    });

    it("stands in the line where its letters are placed one after another", () => {
      const { held } = writer();
      const work = new OwedBodyWork();
      let head = replica(301, [P(line)]);
      for (const count of held.keys()) {
        const staged = stage(path, head, held.slice(0, count + 1), work);
        staged.attempt?.offered();
        head = staged.after;
      }
      expect(shape(head)).toEqual([html(P("alpha zwei Zug one"))]);
    });

    const heads = [
      { name: "the line as it was", text: line, also: [] },
      { name: "an older version of the line", text: "alpha one", also: [] },
      {
        name: "someone else's word at the end of the line",
        text: "alpha zwei one ALSO",
        also: ["ALSO"],
      },
      {
        name: "someone else's word at the same place",
        text: "alpha zwei ALSO one",
        also: ["ALSO"],
      },
      {
        name: "someone else's word at the start of the line",
        text: "ALSO alpha zwei one",
        also: ["ALSO"],
      },
      { name: "no such line any more", text: "other", also: ["other"] },
    ];
    const answers = [
      { answer: "cannot say", read: (held: readonly Held[]) => held },
      {
        answer: "says that nothing arrived",
        read: (held: readonly Held[]) => named(held, 0),
      },
    ];
    it.each(
      answers.flatMap((answer) =>
        heads.map((head) => ({ ...answer, ...head })),
      ),
    )(
      "is there once where the server $answer and has $name",
      ({ read, text, also }) => {
        const { after } = stage(
          path,
          replica(301, [P(text)]),
          read(writer().held),
          new OwedBodyWork(),
        );
        const body = shape(after).join("\n");
        expect(body.split("Zug")).toHaveLength(2);
        for (const theirs of also) expect(body).toContain(theirs);
      },
    );

    it.each([1, 2, 3, 4])(
      "is there once where the server names its first %i letters",
      (arrived) => {
        const typing = writer();
        const saved = `alpha zwei ${word.slice(0, arrived)}one`;
        const { after } = stage(
          path,
          replica(301, [P(saved)]),
          named(typing.held, arrived),
          new OwedBodyWork(),
        );
        expect(shape(after)).toEqual([html(P("alpha zwei Zug one"))]);
      },
    );
  },
);
