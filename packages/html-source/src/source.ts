import { toHtmlSource, type HtmlSource } from "./html-source";
import { asciiLower, isHtmlSpace } from "./parse";
import { readHtml } from "./source-tree";
import type {
  ElementLocator,
  HtmlAttribute,
  HtmlElement,
  LocateResult,
  SourceChange,
  SourceSplice,
  StampedSource,
} from "./types";

export function applySplices(
  text: string,
  splices: SourceSplice[],
): SourceChange {
  const ordered = [...splices].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  const parts: string[] = [];
  let cursor = 0;
  for (const splice of ordered) {
    if (
      !Number.isInteger(splice.start) ||
      !Number.isInteger(splice.end) ||
      splice.start < cursor ||
      splice.end < splice.start ||
      splice.end > text.length
    ) {
      throw new RangeError(
        "Splices must be non-overlapping UTF-16 ranges within the source",
      );
    }
    parts.push(text.slice(cursor, splice.start), splice.replacement);
    cursor = splice.end;
  }
  parts.push(text.slice(cursor));
  return { text: parts.join(""), splices: ordered };
}

/** The primitive has no HTML semantics. Ranges always refer to its input. */
export function replaceRange(text: string, splice: SourceSplice): SourceChange {
  return applySplices(text, [splice]);
}

/** The elements of one start tag; the list is in source order. */
export function elementsAt(
  elements: HtmlElement[],
  start: number,
): HtmlElement[] {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((elements[middle]?.startTag?.start ?? Infinity) < start)
      low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (elements[end]?.startTag?.start === start) end++;
  return elements.slice(low, end);
}

export function locateElement(
  source: string | HtmlSource,
  locator: ElementLocator,
): LocateResult {
  const html = toHtmlSource(source);
  if (locator.kind === "position") {
    const matches = elementsAt(html.document.elements, locator.startTagOffset);
    const element = matches[0];
    if (!element) return { ok: false, reason: "not-found" };
    if (matches.length !== 1 || !element.isUniqueSource)
      return { ok: false, reason: "not-unique" };
    if (element.tagName !== asciiLower(locator.tagName))
      return { ok: false, reason: "tag-mismatch" };
    return { ok: true, element };
  }
  return locateAmong(html.elementsWithTid(locator.tid));
}

/** The one element with an id, given every element that has it. */
export function locateAmong(matches: HtmlElement[]): LocateResult {
  if (matches.some((element) => !element.isUniqueSource))
    return { ok: false, reason: "not-unique" };
  if (matches.length > 1) return { ok: false, reason: "ambiguous" };
  const element = matches[0];
  return element ? { ok: true, element } : { ok: false, reason: "not-found" };
}

export function validAttributeName(name: string): boolean {
  return name.length > 0 && !/[\s\u0000-\u001f\u007f"'<>/=]/u.test(name);
}

/** Values passed by callers are decoded, just like DOM getAttribute(). */
export function escapeAttribute(
  value: string,
  quote: '"' | "'" | null,
): string {
  const escaped = value.replaceAll("&", "&amp;");
  return quote === "'"
    ? escaped.replaceAll("'", "&#39;")
    : escaped.replaceAll('"', "&quot;");
}

export function escapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function attributeRemoval(
  text: string,
  attr: HtmlAttribute,
): SourceSplice {
  // Adjacent quoted attributes are legal error recovery. Keep the separator
  // before the removed one if it is also the next attribute's only separator.
  const next = text.charAt(attr.range.end);
  const removeSpace =
    text[attr.range.start - 1] === " " &&
    (isHtmlSpace(next) || next === "/" || next === ">");
  return {
    start: attr.range.start - (removeSpace ? 1 : 0),
    end: attr.range.end,
    replacement: "",
  };
}

export function attributeInsertionOffset(
  text: string,
  element: HtmlElement,
): number | null {
  if (!element.startTag || text[element.startTag.end - 1] !== ">") return null;
  const slash = element.startTag.end - 2;
  return text[slash] === "/" &&
    !element.attrs.some(
      (attr) => attr.range.start <= slash && attr.range.end > slash,
    )
    ? slash
    : element.startTag.end - 1;
}

export function attributeValueSplice(
  attr: HtmlAttribute,
  value: string,
): SourceSplice {
  if (!attr.valueRange) {
    return {
      start: attr.nameRange.end,
      end: attr.nameRange.end,
      replacement: `="${escapeAttribute(value, '"')}"`,
    };
  }
  if (attr.quote || (value.length > 0 && !/[\s"'`=<>]/u.test(value))) {
    return {
      ...attr.valueRange,
      replacement: escapeAttribute(value, attr.quote),
    };
  }
  return {
    ...attr.valueRange,
    replacement: `"${escapeAttribute(value, '"')}"`,
  };
}

function applyStampPlan(
  text: string,
  insertions: Map<string, SourceSplice>,
  removals: SourceSplice[],
): SourceChange {
  const atPosition = new Map(
    [...insertions.values()].map((splice) => [splice.start, { ...splice }]),
  );
  const splices: SourceSplice[] = [];
  for (const removal of removals) {
    const insertion = atPosition.get(removal.start);
    if (insertion) insertion.end = removal.end;
    else splices.push(removal);
  }
  return applySplices(text, [...splices, ...atPosition.values()]);
}

/** Every inserted marker identifies exactly one element with a unique source. */
export function stampPositions(
  text: string,
  options: { attributeName: string },
): StampedSource {
  if (!validAttributeName(options.attributeName))
    throw new TypeError("Invalid stamp attribute name");
  const name = asciiLower(options.attributeName);
  const original = readHtml(text, name);
  if (original.tooLarge) return { text, splices: [], isMarked: false };
  const insertions = new Map<string, SourceSplice>();
  const removals: SourceSplice[] = [];
  const seen = new Set<number>();
  for (const element of original.document.elements) {
    const { startTag, tagNameRange } = element;
    // Uniqueness was checked against EVERY element, before deduplicating the
    // source edits themselves. An existing marker must also be stripped from
    // reconstructed tags, otherwise the browser would copy it to each clone.
    if (!startTag || !tagNameRange || seen.has(startTag.start)) continue;
    seen.add(startTag.start);
    if (element.keptValue !== null) {
      for (const attr of element.attrs)
        if (attr.name === name) removals.push(attributeRemoval(text, attr));
    }
    if (element.isUniqueSource) {
      const marker = String(startTag.start);
      insertions.set(marker, {
        start: tagNameRange.end,
        end: tagNameRange.end,
        replacement: ` ${options.attributeName}="${marker}"`,
      });
    }
  }
  // The markers themselves change active-formatting identity. Removing a
  // conflicting marker can in turn change reconstruction of another tag, so
  // each round is checked against the served tree. Rebuild from the ORIGINAL
  // source every time: returned splices must never reference an intermediate.
  for (let round = 0; round < 6; round++) {
    const changed = applyStampPlan(text, insertions, removals);
    const marked = new Set<string>();
    const conflicts = new Set<string>();
    const reading = readHtml(changed.text, name);
    // Without its tree, nothing says that the markers are unambiguous.
    if (reading.tooLarge) break;
    for (const element of reading.document.elements) {
      const marker = element.keptValue;
      if (marker === null) continue;
      if (
        insertions.has(marker) &&
        (marked.has(marker) || !element.isUniqueSource)
      )
        conflicts.add(marker);
      marked.add(marker);
    }
    if (conflicts.size === 0) return { ...changed, isMarked: true };
    for (const conflict of conflicts) insertions.delete(conflict);
  }
  // Bounded work on adversarial markup. If removing markers has not settled
  // the tree, serving without markers is safer than exposing ambiguous ones.
  return { ...applyStampPlan(text, new Map(), removals), isMarked: false };
}
