// Shared by the held own words tests: a writer's document with one captured
// edit per key, a server's copy, and a placing of the held edits on it.
import { expect, onTestFinished } from "vitest";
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

export const artifactId = "held-own-words";
export const bodyName = artifactBodyFragmentName(artifactId);
export const history = "history";
export const binding = "binding";
export const base = "Draft notes";
export const typed = "abcdefgh";

export interface Node {
  readonly name: string;
  readonly text?: string;
  readonly children?: readonly Node[];
}

export const P = (text: string): Node => ({ name: "paragraph", text });
export const list = (...items: string[]): Node => ({
  name: "bulletList",
  children: items.map((item) => ({ name: "listItem", children: [P(item)] })),
});
export const table = (...cells: string[]): Node => ({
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

export function build(node: Node): Y.XmlElement {
  const element = new Y.XmlElement(node.name);
  if (node.children !== undefined) element.insert(0, node.children.map(build));
  else if (node.text !== undefined && node.text !== "")
    element.insert(0, [new Y.XmlText(node.text)]);
  return element;
}

export function html(node: Node): string {
  const inner =
    node.children === undefined
      ? (node.text ?? "")
      : node.children.map(html).join("");
  const tag = node.name.toLowerCase();
  return `<${tag}>${inner}</${tag}>`;
}

/** Numbers from 0 to 1, the same ones on every run (mulberry32). */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function replica(client: number, nodes: readonly Node[]): Y.Doc {
  const doc = new Y.Doc({ guid: history });
  doc.clientID = client;
  onTestFinished(() => doc.destroy());
  doc.getXmlFragment(bodyName).insert(0, nodes.map(build));
  return doc;
}

export function copy(doc: Y.Doc, client: number): Y.Doc {
  const next = new Y.Doc({ guid: history });
  next.clientID = client;
  onTestFinished(() => next.destroy());
  Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
  return next;
}

export function render(parent: Y.XmlFragment): string[] {
  return Array.from({ length: parent.length }, (_, index) => {
    const child = parent.get(index);
    if (child instanceof Y.XmlText) return child.toJSON();
    if (!(child instanceof Y.XmlElement)) throw new Error("expected element");
    const tag = child.nodeName.toLowerCase();
    return `<${tag}>${render(child).join("")}</${tag}>`;
  });
}

export function shape(doc: Y.Doc): string[] {
  return render(doc.getXmlFragment(bodyName));
}

export function withParagraph(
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
export function appendAt(
  doc: Y.Doc,
  path: readonly number[],
  text: string,
): void {
  withParagraph(doc, path, (paragraph) => {
    const leaf = paragraph.get(0);
    if (leaf instanceof Y.XmlText) leaf.insert(leaf.length, text);
    else paragraph.insert(0, [new Y.XmlText(text)]);
  });
}

/** A theirs-side change: someone else ended a paragraph with a hard break. */
export function hardBreakAt(doc: Y.Doc, path: readonly number[]): void {
  withParagraph(doc, path, (paragraph) =>
    paragraph.insert(paragraph.length, [new Y.XmlElement("hardBreak")]),
  );
}

/** A theirs-side change: someone else moved the first paragraph below the second. */
export function swapFirstTwo(doc: Y.Doc): void {
  const body = doc.getXmlFragment(bodyName);
  const first = body.get(0);
  if (!(first instanceof Y.XmlElement)) throw new Error("expected element");
  const moved = first.clone();
  doc.transact(() => {
    body.delete(0, 1);
    body.insert(1, [moved]);
  });
}

export interface Held {
  readonly sequence: number;
  readonly raw: Uint8Array;
  readonly capture: CapturedRendererBodyCut;
  readonly cut: RendererBodyCutRef;
}

/** The writer: one document, one captured renderer edit per key. */
export class Writer {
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
    const before = Y.encodeStateVector(this.doc);
    this.doc.transact(mutate);
    const raw = Y.encodeStateAsUpdate(this.doc, before);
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

export const paths = ["install", "carry"] as const;
export type Path = (typeof paths)[number];

/** Place held edits on a copy of `head`, returning the head after the write. */
export function stage(
  path: Path,
  head: Y.Doc,
  held: readonly Held[],
  work: OwedBodyWork,
): {
  readonly after: Y.Doc;
  readonly update: Uint8Array | null;
  readonly attempt: BodyCarryAttempt | null;
} {
  const candidate = copy(head, 901);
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
      target: { docGuid: history, attachment: "fresh", hold: "fresh-hold" },
      previous: null,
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
export function insertedText(update: Uint8Array | null): string {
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

export function newClients(head: Y.Doc, update: Uint8Array | null): number {
  if (update === null) return 0;
  const known = Y.decodeStateVector(Y.encodeStateVector(head));
  return new Set(
    Y.decodeUpdate(update)
      .structs.map(({ id }) => id.client)
      .filter((client) => !known.has(client)),
  ).size;
}

export function writerOf(nodes: readonly Node[]): Writer {
  return new Writer(replica(101, nodes), 1);
}

/** One paragraph with a hard break between the lines. */
export const lines = (client: number, [first, ...rest]: readonly string[]) => {
  const doc = replica(client, [P(first)]);
  for (const line of rest) {
    hardBreakAt(doc, [0]);
    withParagraph(doc, [0], (paragraph) =>
      paragraph.insert(paragraph.length, [new Y.XmlText(line)]),
    );
  }
  return doc;
};
