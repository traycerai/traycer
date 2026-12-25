import type { JsonContent } from "@traycer/protocol/common/registry";
import { attribute, nodeText } from "./node";

const INLINE = new Set(["text", "hardBreak", "mention"]);

/**
 * Rebuilds a node with each run of its text changed. `change` is told where the
 * run starts in the words `nodeText` gives for the node.
 */
function mapText(
  node: JsonContent,
  change: (run: JsonContent, start: number) => JsonContent[],
): JsonContent {
  let end = 0;
  const visit = (at: JsonContent): JsonContent[] => {
    const { content = [] } = at;
    if (at.type === "text" || content.length === 0) {
      const start = end;
      end += nodeText(at).length;
      return at.type === "text" ? change(at, start) : [at];
    }
    const gap = content.some(({ type }) => INLINE.has(type ?? "")) ? 0 : 1;
    return [
      {
        ...at,
        content: content.flatMap((child, index) => {
          if (index > 0) end += gap;
          return visit(child);
        }),
      },
    ];
  };
  return visit(node)[0] ?? node;
}

/** Changes the words from `from` to `to`, which may lie in several runs. */
function mapRange(
  node: JsonContent,
  from: number,
  to: number,
  change: (run: JsonContent) => JsonContent,
): JsonContent {
  return mapText(node, (run, start) => {
    const words = run.text ?? "";
    const first = Math.max(from - start, 0);
    const last = Math.min(to - start, words.length);
    if (first >= last) return [run];
    return [
      { ...run, text: words.slice(0, first) },
      change({ ...run, text: words.slice(first, last) }),
      { ...run, text: words.slice(last) },
    ].filter(({ type, text }) => type !== "text" || text !== "");
  });
}

interface Range {
  readonly from: number;
  readonly to: number;
}

/** Where some words of `before` are in `after`, or `null` when they are gone. */
export function followWords(
  before: string,
  after: string,
  { from, to }: Range,
): Range | null {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const moved = after.length - before.length;
  if (to <= head) return { from, to };
  if (from >= before.length - tail)
    return { from: from + moved, to: to + moved };
  const words = before.slice(from, to);
  // The same words outside the changed part were there before, uncommented.
  const last = after.length - tail;
  let nearest = -1;
  for (
    let at = after.indexOf(words, Math.max(head - words.length + 1, 0));
    at >= 0 && at < last;
    at = after.indexOf(words, at + 1)
  )
    if (nearest < 0 || Math.abs(at - from) < Math.abs(nearest - from))
      nearest = at;
  if (nearest >= 0) return { from: nearest, to: nearest + words.length };
  const kept = {
    from: Math.min(from, head),
    to: to > before.length - tail ? to + moved : last,
  };
  return kept.to > kept.from ? kept : null;
}

interface Anchor extends Range {
  readonly threadId: string;
}

function anchorsIn(node: JsonContent): Anchor[] {
  const anchors: Anchor[] = [];
  mapText(node, (run, start) => {
    const end = start + (run.text ?? "").length;
    for (const { type, attrs } of run.marks ?? []) {
      const threadId = attrs?.threadId;
      if (type !== "threadAnchor" || typeof threadId !== "string") continue;
      const open = anchors.findIndex(
        (anchor) => anchor.threadId === threadId && anchor.to === start,
      );
      if (open < 0) anchors.push({ threadId, from: start, to: end });
      else anchors[open] = { ...anchors[open], to: end };
    }
    return [run];
  });
  return anchors;
}

function every(node: JsonContent, type: string): JsonContent[] {
  if (node.type === type) return [node];
  return (node.content ?? []).flatMap((child) => every(child, type));
}

function withMentions(before: JsonContent, after: JsonContent): JsonContent {
  let next = after;
  let from = 0;
  for (const mention of every(before, "mention")) {
    const label = nodeText(mention);
    if (label === "") continue;
    const at = nodeText(next).indexOf(label, from);
    if (at < 0) continue;
    from = at + label.length;
    next = mapRange(next, at, from, (run) =>
      run.text === label
        ? { ...mention, ...(run.marks ? { marks: run.marks } : {}) }
        : run,
    );
  }
  return next;
}

function withAnchors(before: JsonContent, after: JsonContent): JsonContent {
  const [was, is] = [nodeText(before), nodeText(after)];
  return anchorsIn(before).reduce((node, { threadId, ...range }) => {
    const found = followWords(was, is, range);
    if (found === null) return node;
    return mapRange(node, found.from, found.to, (run) => ({
      ...run,
      marks: [
        ...(run.marks ?? []),
        { type: "threadAnchor", attrs: { threadId } },
      ],
    }));
  }, after);
}

/** What the computer knows of a picture beyond its address and its words. */
function withPictures(before: JsonContent, after: JsonContent): JsonContent {
  const known = every(before, "image");
  const visit = (node: JsonContent): JsonContent => {
    if (node.type !== "image")
      return node.content === undefined
        ? node
        : { ...node, content: node.content.map(visit) };
    const same = known.find(
      (image) => attribute(image, "src") === attribute(node, "src"),
    );
    return same === undefined
      ? node
      : { ...node, attrs: { ...same.attrs, alt: node.attrs?.alt } };
  };
  return known.length === 0 ? after : visit(after);
}

function withWidths(before: JsonContent, after: JsonContent): JsonContent {
  const first = before.content?.[0]?.content ?? [];
  const widths = first.map(({ attrs }) => attrs?.colwidth ?? null);
  if (before.type !== "table" || widths.every((width) => width === null))
    return after;
  return {
    ...after,
    content: after.content?.map((table) =>
      table.type !== "table" ||
      table.content?.[0]?.content?.length !== widths.length
        ? table
        : {
            ...table,
            content: table.content.map((row) => ({
              ...row,
              content: row.content?.map((cell, column) => ({
                ...cell,
                attrs: { ...cell.attrs, colwidth: widths[column] },
              })),
            })),
          },
    ),
  };
}

/**
 * Gives edited nodes what markdown cannot say about the node they came from:
 * its comments, references, stored pictures and column widths.
 */
export function carryOver(
  before: JsonContent,
  after: readonly JsonContent[],
): readonly JsonContent[] {
  let edited: JsonContent = { type: "doc", content: [...after] };
  for (const step of [withMentions, withAnchors, withPictures, withWidths])
    edited = step(before, edited);
  return edited.content ?? [];
}
