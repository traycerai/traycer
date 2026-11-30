import { useEffect, type RefObject } from "react";

import { COMPOSER_CHIP_HTML_MARKERS } from "@/lib/composer/composer-chip-html";
import {
  CHIP_CLIPBOARD_TWIN_SELECTOR,
  COMPOSER_CHIP_SELECTOR,
  layOutChipsInlineUntilNextFrame,
  rangeWithWholeChips,
} from "@/lib/composer/composer-chip-selection";
import { bytesToBase64 } from "@/lib/composer/image-base64";

const PARAGRAPH_SELECTOR = "p, li, pre, blockquote";
const TEXTBLOCK_SELECTOR = "p, pre";
const HASH_ONLY_IMAGE_TWIN_SELECTOR = `${CHIP_CLIPBOARD_TWIN_SELECTOR}[${COMPOSER_CHIP_HTML_MARKERS.imageAttachment}][data-hash]`;

type ImageBytesResolver = (hash: string) => Promise<Uint8Array | null>;

/**
 * Selection in a sent message's text, where chips are `select-none` and carry
 * clipboard twins (`ComposerChipClipboardTwin`):
 *
 * - a triple-click selects the whole paragraph, where the browser's own stops
 *   at the nearest chip;
 * - a selection inside the message that holds a chip is copied by the message
 *   itself, so that it pastes into a prompt box as the content it shows
 *   (`copySelection`);
 * - the bytes of the message's images are fetched from the first press on it,
 *   or once a selection reaches it without one (a drag begun in the bubble's
 *   padding): the copy that may follow has to be written at once.
 */
export function useSentMessageSelection(
  contentRef: RefObject<HTMLElement | null>,
  resolveImageBytes: ImageBytesResolver,
): void {
  useEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    const imageBytesByHash = new Map<string, string>();
    const requestedHashes = new Set<string>();
    const fetchImageBytes = () => {
      for (const image of content.querySelectorAll(
        HASH_ONLY_IMAGE_TWIN_SELECTOR,
      )) {
        const hash = image.getAttribute("data-hash");
        if (hash === null || requestedHashes.has(hash)) continue;
        requestedHashes.add(hash);
        void resolveImageBytes(hash).then((bytes) => {
          if (bytes === null) requestedHashes.delete(hash);
          else imageBytesByHash.set(hash, bytesToBase64(bytes));
        });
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
      copySelection(content, event, imageBytesByHash);
    content.addEventListener("pointerdown", fetchImageBytes);
    document.addEventListener("selectionchange", fetchImageBytesOnceSelected);
    content.addEventListener("mousedown", onMouseDown);
    content.addEventListener("copy", onCopy);
    return () => {
      content.removeEventListener("pointerdown", fetchImageBytes);
      document.removeEventListener(
        "selectionchange",
        fetchImageBytesOnceSelected,
      );
      content.removeEventListener("mousedown", onMouseDown);
      content.removeEventListener("copy", onCopy);
    };
  }, [contentRef, resolveImageBytes]);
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
 * HTML with whole chips instead, and gives each image the bytes fetched for
 * it: a sent image is held by hash, which a prompt box in another task cannot
 * resolve. An image whose bytes have not arrived keeps its hash, which still
 * pastes anywhere in this task. A selection with no chip is the browser's.
 */
function copySelection(
  content: HTMLElement,
  event: ClipboardEvent,
  imageBytesByHash: ReadonlyMap<string, string>,
): void {
  const selection = document.getSelection();
  const selected = selectionRangeWithin(content);
  if (selection === null || selected === null) return;
  if (event.clipboardData === null) return;
  const copied = clipWithStructure(rangeWithWholeChips(selected), content);
  const chips = copied.querySelectorAll(COMPOSER_CHIP_SELECTOR);
  if (chips.length === 0) return;
  // Each chip is copied as its twin: its label is `select-none`, which the
  // browser's copy leaves out as well.
  for (const chip of chips) {
    chip.replaceWith(chip.querySelector(CHIP_CLIPBOARD_TWIN_SELECTOR) ?? "");
  }
  for (const image of copied.querySelectorAll(HASH_ONLY_IMAGE_TWIN_SELECTOR)) {
    const bytes = imageBytesByHash.get(image.getAttribute("data-hash") ?? "");
    if (bytes === undefined) continue;
    // An image node carries exactly one payload: bytes or a hash.
    image.setAttribute("data-b64content", bytes);
    image.removeAttribute("data-hash");
  }
  event.preventDefault();
  layOutChipsInlineUntilNextFrame();
  event.clipboardData.setData("text/plain", selection.toString());
  event.clipboardData.setData("text/html", copied.innerHTML);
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
