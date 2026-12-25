import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { BodyChange } from "../body";
import { carryOver } from "./carry";
import { plainStart } from "./markdown";
import { attribute, elementNode, elementOf, nodeText } from "./node";

const { markdownManager, schema } = artifactDocumentBundle;

/** A node the document's rules allow. */
interface SchemaNode {
  readonly type: { readonly name: string };
}

/** One part of a document as text a person can change. */
export interface Draft {
  readonly text: string;
  /** Code, which is not markdown. */
  readonly code: boolean;
  /** The nodes that some changed text stands for. */
  readonly read: (text: string) => readonly JsonContent[];
}

const STARTS_LIST = /^\s*(?:[-*+]|\d+[.)])\s/;
const EMPTY_ITEM = /^\s*(?:[-*+]|\d+[.)])(?:\s+\[[ xX]\])?\s*$/;

function readMarkdown(source: string): readonly JsonContent[] {
  const text = source.trim();
  if (text === "") return [];
  // An item with nothing in it would end the list it stands in.
  const kept = STARTS_LIST.test(source)
    ? source
        .split("\n")
        .filter((line) => !EMPTY_ITEM.test(line))
        .join("\n")
    : text;
  return markdownManager.parse(kept).content ?? [];
}

const ESCAPE = /\\([!-/:-@[-`{-~])|&(amp|lt|gt);/g;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
};
/** Each of these is tried by reading the whole text again. */
const MOST_TRIED = 24;

/** Drops the escapes the text reads the same without. */
function relaxed(source: string): string {
  const meaning = JSON.stringify(readMarkdown(source));
  const same = (text: string): boolean =>
    JSON.stringify(readMarkdown(text)) === meaning;
  const plain = (match: RegExpMatchArray): string =>
    match[1] ?? ENTITIES[match[2]];
  const escapes = [...source.matchAll(ESCAPE)].reverse();
  const without = (text: string, match: RegExpMatchArray): string => {
    const at = match.index ?? 0;
    return text.slice(0, at) + plain(match) + text.slice(at + match[0].length);
  };
  const bare = escapes.reduce(without, source);
  if (bare === source || same(bare)) return bare;
  if (escapes.length > MOST_TRIED) return source;
  return escapes.reduce((text, match) => {
    const next = without(text, match);
    return same(next) ? next : text;
  }, source);
}

/** Whether markdown can say everything about a table, which has no merged cells. */
function isPlainTable(table: JsonContent, source: string): boolean {
  const outline = (node: JsonContent | undefined): unknown =>
    node?.content?.map((row) =>
      row.content?.map((cell) => [
        cell.type,
        cell.content?.map(({ type }) => type),
        nodeText(cell).trim(),
      ]),
    );
  const merged = table.content?.some((row) =>
    row.content?.some(({ attrs }) =>
      [attrs?.colspan, attrs?.rowspan].some((span) => Number(span ?? 1) > 1),
    ),
  );
  return (
    merged !== true &&
    JSON.stringify(outline(table)) ===
      JSON.stringify(outline(readMarkdown(source)[0]))
  );
}

/** A new part, with nothing in it yet. */
export const BLANK: Draft = { text: "", code: false, read: readMarkdown };

/** `null` for a part that is not text, such as a picture. */
export function draftOf(node: JsonContent): Draft | null {
  switch (node.type) {
    case "codeBlock":
      return {
        text: nodeText(node),
        code: true,
        read: (text) => [
          { ...node, content: text === "" ? [] : [{ type: "text", text }] },
        ],
      };
    case "mermaidBlock":
      return {
        text: attribute(node, "code"),
        code: true,
        read: (code) => [{ ...node, attrs: { ...node.attrs, code } }],
      };
    case "image":
    case "uiPreviewBlock":
    case "horizontalRule":
      return null;
    default: {
      const written = markdownManager
        .serialize({ type: "doc", content: [node] })
        .replace(/^\n+|\s+$/g, "");
      if (node.type === "table") {
        // Columns padded to one width only wrap on a phone.
        const narrow = written
          .replace(/ {2,}\|/g, " |")
          .replace(/^(.*\n)(.*)/, (_, head: string, rule: string) =>
            head.concat(rule.replace(/-{3,}/g, "---")),
          );
        return isPlainTable(node, narrow) ? { ...BLANK, text: narrow } : null;
      }
      return {
        ...BLANK,
        text: relaxed(
          node.type === "paragraph" ? plainStart(written) : written,
        ),
      };
    }
  }
}

interface Change {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

function changeOf(before: string, after: string): Change {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  return {
    from: head,
    to: before.length - tail,
    text: after.slice(head, after.length - tail),
  };
}

/** Two changes to one text as one, or `null` when both changed the same part. */
export function mergeEdits(
  base: string,
  mine: string,
  theirs: string,
): string | null {
  if (theirs === base || theirs === mine) return mine;
  if (mine === base) return theirs;
  const [first, second] = [changeOf(base, mine), changeOf(base, theirs)].sort(
    (a, b) => a.from - b.from || a.to - b.to,
  );
  if (first.to > second.from) return null;
  return (
    base.slice(0, first.from) +
    first.text +
    base.slice(first.to, second.from) +
    second.text +
    base.slice(second.to)
  );
}

/** The nodes as the document's rules allow them. Throws when they do not. */
function checked(nodes: readonly JsonContent[]): readonly SchemaNode[] {
  if (nodes.length === 0) return [];
  const doc = schema.nodeFromJSON({ type: "doc", content: nodes });
  doc.check();
  return doc.children;
}

function fill(element: Y.XmlElement, node: SchemaNode): void {
  if (element.doc !== null)
    updateYFragment(element.doc, element, node, {
      mapping: new Map(),
      isOMark: new Map(),
    });
}

function insert(
  fragment: Y.XmlFragment,
  at: number,
  nodes: readonly SchemaNode[],
): void {
  nodes.forEach((node, index) => {
    const element = new Y.XmlElement(node.type.name);
    fragment.insert(at + index, [element]);
    fill(element, node);
  });
}

/** Changes an element into some nodes, touching only what differs. */
function replace(
  fragment: Y.XmlFragment,
  element: Y.XmlElement,
  nodes: readonly JsonContent[],
): void {
  const next = checked(nodes);
  const at = fragment.toArray().indexOf(element);
  if (next[0]?.type.name === element.nodeName) {
    fill(element, next[0]);
    insert(fragment, at + 1, next.slice(1));
    return;
  }
  insert(fragment, at, next);
  fragment.delete(at + next.length, 1);
  if (fragment.length === 0)
    insert(fragment, 0, checked([{ type: "paragraph" }]));
}

/** Where an edit goes: into a part, or below it. `null` is the document's end. */
export interface Place {
  readonly node: JsonContent | null;
  readonly below: boolean;
}

/**
 * Writes changed text into the live document. Another person may have changed
 * or removed the same part since: `both` says that theirs stands and this text
 * became a part of its own.
 */
export function saveDraft(
  fragment: Y.XmlFragment,
  { node, below }: Place,
  draft: Draft,
  text: string,
): "saved" | "both" {
  const element = node === null ? null : elementOf(node);
  const at = element === null ? -1 : fragment.toArray().indexOf(element);
  if (element !== null && at >= 0 && !below) {
    const now = elementNode(element);
    const theirs = draftOf(now);
    const merged =
      theirs === null ? null : mergeEdits(draft.text, text, theirs.text);
    if (theirs !== null && merged !== null) {
      replace(fragment, element, carryOver(now, theirs.read(merged)));
      return "saved";
    }
  }
  insert(
    fragment,
    at < 0 ? fragment.length : at + 1,
    checked(draft.read(text)),
  );
  return below || node === null ? "saved" : "both";
}

/** What a document keeps of a picture whose bytes its computer holds. */
export interface PictureAttrs {
  readonly src: string;
  readonly alt: string;
  readonly attachmentHash: string;
  readonly mediaType: string;
}

/**
 * Puts a picture below a part, or at the end when that part is gone. An empty
 * line there stays below it, for the text that follows.
 */
export function insertPicture(
  fragment: Y.XmlFragment,
  below: JsonContent | null,
  attrs: PictureAttrs,
): JsonContent {
  const parts = fragment.toArray();
  const part = below === null ? null : elementOf(below);
  const found = part === null ? -1 : parts.indexOf(part);
  const at = found < 0 ? parts.length - 1 : found;
  const line = parts[at];
  const empty =
    line instanceof Y.XmlElement &&
    line.nodeName === "paragraph" &&
    nodeText(elementNode(line)) === "";
  const index = empty ? at : at + 1;
  insert(fragment, index, checked([{ type: "image", attrs: { ...attrs } }]));
  const picture = fragment.get(index);
  if (!(picture instanceof Y.XmlElement))
    throw new Error("The picture was not added.");
  return elementNode(picture);
}

/** Removes a part. Gives what puts it back where it was. */
export function removePart(
  fragment: Y.XmlFragment,
  node: JsonContent,
): BodyChange | null {
  const element = elementOf(node);
  const at = element === null ? -1 : fragment.toArray().indexOf(element);
  if (element === null || at < 0) return null;
  const removed = elementNode(element);
  replace(fragment, element, []);
  return (later) =>
    insert(later, Math.min(at, later.length), checked([removed]));
}

/** Ticks a task, or unticks it. Nothing happens when it is gone. */
export function tickTask(task: JsonContent, done: boolean): void {
  const element = elementOf(task);
  if (element === null || element.parent === null) return;
  const now = elementNode(element);
  fill(
    element,
    schema.nodeFromJSON({ ...now, attrs: { ...now.attrs, checked: done } }),
  );
}
