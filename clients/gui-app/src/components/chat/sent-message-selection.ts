import { useEffect, type RefObject } from "react";

import { COMPOSER_CHIP_HTML_MARKERS } from "@/lib/composer/composer-chip-html";
import {
  CHIP_CLIPBOARD_TWIN_SELECTOR,
  COMPOSER_CHIP_SELECTOR,
  drawChipsAsTwinsUntilNextFrame,
  selectWholeChips,
} from "@/lib/composer/composer-chip-selection";
import { copiedAttachments } from "@/lib/composer/copied-pr-quotes";
import type { SentImageBytes } from "@/lib/composer/sent-image-bytes";

const PARAGRAPH_SELECTOR = "p, li, pre, blockquote";
const TEXTBLOCK_SELECTOR = "p, pre";
const HASH_ONLY_IMAGE_TWIN_SELECTOR = `${CHIP_CLIPBOARD_TWIN_SELECTOR}[${COMPOSER_CHIP_HTML_MARKERS.imageAttachment}][data-hash]`;

/**
 * Selection in a sent message's text, where chips are `select-none` and carry
 * clipboard twins (`ComposerChipClipboardTwin`):
 *
 * - a triple-click selects the whole paragraph, where the browser's own stops
 *   at the nearest chip;
 * - a selection inside the message that holds a chip is copied by the message
 *   itself, so that it pastes into a prompt box as the content it shows
 *   (`copySelection`), as is one that reaches over the cards above the text;
 * - the bytes of the message's images are fetched from the first press on it,
 *   or once a selection reaches it without one (a drag begun in the bubble's
 *   padding), so that the twins carry them by the time of a copy, which has to
 *   be written at once (`sent-image-bytes.ts`).
 */
export function useSentMessageSelection(
  contentRef: RefObject<HTMLElement | null>,
  /** What holds the text and the cards above it; `null` until mounted. */
  message: HTMLElement | null,
  resolveImageBytes: (hash: string) => Promise<Uint8Array | null>,
  imageBytes: SentImageBytes,
): void {
  useEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    const fetchImageBytes = () => {
      for (const image of content.querySelectorAll(
        HASH_ONLY_IMAGE_TWIN_SELECTOR,
      )) {
        const hash = image.getAttribute("data-hash");
        if (hash !== null) imageBytes.fetch(hash, resolveImageBytes);
      }
    };
    const fetchImageBytesOnceSelected = () => {
      const selection = document.getSelection();
      if (selection === null || selection.rangeCount === 0) return;
      if (selection.getRangeAt(0).intersectsNode(content)) fetchImageBytes();
    };
    const onMouseDown = (event: MouseEvent) =>
      selectParagraphOnTripleClick(content, event);
    const onCopy = (event: ClipboardEvent) =>
      copySelection(content, message ?? content, event);
    const copiedFrom = message ?? content;
    content.addEventListener("pointerdown", fetchImageBytes);
    document.addEventListener("selectionchange", fetchImageBytesOnceSelected);
    content.addEventListener("mousedown", onMouseDown);
    copiedFrom.addEventListener("copy", onCopy);
    return () => {
      content.removeEventListener("pointerdown", fetchImageBytes);
      document.removeEventListener(
        "selectionchange",
        fetchImageBytesOnceSelected,
      );
      content.removeEventListener("mousedown", onMouseDown);
      copiedFrom.removeEventListener("copy", onCopy);
    };
  }, [contentRef, imageBytes, message, resolveImageBytes]);
}

function selectParagraphOnTripleClick(
  content: HTMLElement,
  event: MouseEvent,
): void {
  if (event.button !== 0 || event.detail < 3) return;
  if (!(event.target instanceof Element)) return;
  const paragraph = event.target.closest(PARAGRAPH_SELECTOR);
  const selection = document.getSelection();
  if (selection === null) return;
  event.preventDefault();
  selection.selectAllChildren(
    paragraph !== null && content.contains(paragraph) ? paragraph : content,
  );
}

/**
 * Copies a selection inside this message that holds a chip. The browser's own
 * copy keeps the text and its formatting but not a chip at either end of the
 * selection: it moves that end inside the chip's twin and copies the twin as
 * bare text, so the chip would paste back as words. The message clips its own
 * HTML with whole chips instead, and each pull request quote whose card the
 * selection covers. A selection with neither is the browser's.
 */
function copySelection(
  content: HTMLElement,
  message: HTMLElement,
  event: ClipboardEvent,
): void {
  const selection = document.getSelection();
  if (selection === null || selectionRangeWithin(message) === null) return;
  if (event.clipboardData === null) return;
  // The text below is read off the same whole chips the HTML is clipped to.
  const whole = selectWholeChips(selection);
  const { above, inText } = splitAtText(whole, content);
  const attachments = above === null ? null : copiedAttachments(above, message);
  const copied =
    inText === null
      ? document.createElement("div")
      : clipWithStructure(inText, content);
  const chips = copied.querySelectorAll(COMPOSER_CHIP_SELECTOR);
  if (chips.length === 0 && attachments?.holdsQuote !== true) return;
  // Each chip is copied as its twin, as the browser's own copy does.
  for (const chip of chips) {
    chip.replaceWith(chip.querySelector(CHIP_CLIPBOARD_TWIN_SELECTOR) ?? "");
  }
  if (attachments !== null) copied.prepend(...attachments.blocks);
  event.preventDefault();
  drawChipsAsTwinsUntilNextFrame();
  event.clipboardData.setData("text/plain", selection.toString());
  event.clipboardData.setData("text/html", copied.innerHTML);
}

/** The parts of `range` that lie above the message's text and in it. */
function splitAtText(
  range: Range,
  content: HTMLElement,
): { readonly above: Range | null; readonly inText: Range | null } {
  const text = document.createRange();
  text.selectNodeContents(content);
  let above: Range | null = null;
  if (range.compareBoundaryPoints(Range.START_TO_START, text) < 0) {
    above = range.cloneRange();
    if (range.compareBoundaryPoints(Range.START_TO_END, text) > 0) {
      above.setEndBefore(content);
    }
  }
  if (!range.intersectsNode(content)) return { above, inText: null };
  const inText = range.cloneRange();
  if (above !== null) inText.setStart(content, 0);
  if (range.compareBoundaryPoints(Range.END_TO_END, text) > 0) {
    inText.setEnd(content, content.childNodes.length);
  }
  return { above, inText };
}

/**
 * The selected part of the message as an element to serialize. `cloneContents`
 * leaves out the element that holds both ends of the range and everything
 * above it. Across blocks those carry the structure the selection spans (a
 * list and its numbering, a quote), so they are cloned around it up to the
 * message, as the browser's own copy does; inside one paragraph the copy stays
 * inline.
 */
function clipWithStructure(range: Range, content: HTMLElement): HTMLElement {
  let clipped: Node = range.cloneContents();
  const holder = elementOf(range.commonAncestorContainer);
  const textblock = holder?.closest(TEXTBLOCK_SELECTOR) ?? null;
  const outermost =
    textblock !== null && content.contains(textblock) ? textblock : content;
  for (
    let element = holder;
    element !== null && element !== outermost;
    element = element.parentElement
  ) {
    const shell = element.cloneNode(false);
    if (
      element instanceof HTMLOListElement &&
      shell instanceof HTMLOListElement
    ) {
      // The copy begins at the first item the selection reaches, which keeps
      // the number it shows.
      const items = Array.from(element.children).filter(
        (child) => child instanceof HTMLLIElement,
      );
      const firstSelected = items.findIndex((item) =>
        range.intersectsNode(item),
      );
      shell.start = element.start + Math.max(firstSelected, 0);
    }
    shell.appendChild(clipped);
    clipped = shell;
  }
  const container = document.createElement("div");
  container.append(clipped);
  return container;
}

function selectionRangeWithin(content: HTMLElement): Range | null {
  const selection = document.getSelection();
  if (selection === null || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !content.contains(range.commonAncestorContainer)) {
    return null;
  }
  return range;
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}
