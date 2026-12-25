import * as Y from "yjs";
import { elementNode, nodeText } from "./node";

const encoder = new TextEncoder();

function text(value: string): number[] {
  const bytes = encoder.encode(value);
  return [bytes.length, ...bytes];
}

/**
 * The name the editor stores a comment's mark under. Marks that may overlap
 * carry a hash of themselves, so two comments on the same words both stay.
 */
export async function anchorName(threadId: string): Promise<string> {
  // `{ type: "threadAnchor", attrs: { threadId } }` as Yjs encodes a value.
  const encoded = Uint8Array.from([
    118,
    2,
    ...text("type"),
    119,
    ...text("threadAnchor"),
    ...text("attrs"),
    118,
    1,
    ...text("threadId"),
    119,
    ...text(threadId),
  ]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
  const hash = digest.slice(0, 6);
  digest.forEach((byte, index) => {
    if (index >= 6) hash[index % 6] ^= byte;
  });
  return `threadAnchor--${btoa(String.fromCharCode(...hash))}`;
}

interface Place {
  readonly text: Y.XmlText;
  readonly start: number;
}

const INLINE = new Set(["hardBreak", "mention"]);

/**
 * Every run of text in an element, by where it starts in the words `nodeText`
 * gives for it.
 */
function placesIn(element: Y.XmlElement): Place[] {
  const places: Place[] = [];
  const visit = (at: Y.XmlElement, start: number): number => {
    const children = at.toArray();
    const inline = children.some(
      (child) =>
        child instanceof Y.XmlText ||
        (child instanceof Y.XmlElement && INLINE.has(child.nodeName)),
    );
    const gap = inline ? 0 : 1;
    let end = start;
    children.forEach((child, index) => {
      if (index > 0) end += gap;
      if (child instanceof Y.XmlText) {
        places.push({ text: child, start: end });
        end += child.length;
      } else if (child instanceof Y.XmlElement)
        end =
          child.length === 0
            ? end + nodeText(elementNode(child)).length
            : visit(child, end);
    });
    return end;
  };
  visit(element, 0);
  return places;
}

/** Marks the words from `from` to `to` of an element as commented on. */
export function paintAnchor(
  element: Y.XmlElement,
  from: number,
  to: number,
  name: string,
  threadId: string,
): void {
  for (const { text: run, start } of placesIn(element)) {
    const first = Math.max(from, start);
    const last = Math.min(to, start + run.length);
    if (first < last)
      run.format(first - start, last - first, { [name]: { threadId } });
  }
}
