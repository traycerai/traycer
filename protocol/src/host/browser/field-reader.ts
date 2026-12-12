import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const BROWSER_FIELD_READER_BINDING = "traycerFieldReaderSample";
export const BROWSER_FIELD_READER_WORLD = "traycerFieldReader";
export const BROWSER_FIELD_READER_START =
  "globalThis.traycerFieldReader?.start()";
export const BROWSER_FIELD_READER_STOP =
  "globalThis.traycerFieldReader?.stop()";
export const BROWSER_FIELD_READER_READ =
  "globalThis.traycerFieldReader?.read()";

export const browserFieldReaderSampleSchema = lazySchema(() =>
  z
    .object({
      documentToken: z.string().min(1).max(256),
      sampleSeq: z.number().int().nonnegative(),
      targetToken: z.string().min(1).max(256).nullable(),
      mode: z.enum(["mirrored", "keys"]),
      inputType: z.string(),
      inputMode: z.string().nullable(),
      enterKeyHint: z.string().nullable(),
      autocapitalize: z.string().nullable(),
      autocorrect: z.boolean().nullable(),
      spellcheck: z.boolean().nullable(),
      multiline: z.boolean(),
      text: z.string().max(2000),
      windowStart: z.number().int().nonnegative(),
      selectionStart: z.number().int().nonnegative(),
      selectionEnd: z.number().int().nonnegative(),
      composingStart: z.number().int().nonnegative().nullable(),
      composingEnd: z.number().int().nonnegative().nullable(),
      rect: z
        .object({
          x: z.number(),
          y: z.number(),
          width: z.number(),
          height: z.number(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
);

export type BrowserFieldReaderSample = z.infer<
  typeof browserFieldReaderSampleSchema
>;

/** Installed in an isolated world. The carrier starts it only while control is held. */
export const BROWSER_FIELD_READER_SOURCE = `(() => {
  if (globalThis.traycerFieldReader) return;
  const token = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
  const splitsPair = (text, index) => index > 0 && index < text.length && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff && text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff;
  const documentToken = token();
  let target = null, targetToken = null, mode = "keys", previous = "", running = false, animation = 0, sampleSeq = 0;
  let composingStart = null, composingEnd = null;
  const attribute = (element, name) => element.getAttribute(name);
  const booleanAttribute = (element, name) => {
    const value = attribute(element, name);
    return value === null ? null : value.toLowerCase() !== "false" && value.toLowerCase() !== "off";
  };
  const classify = (element) => {
    const tag = element.localName;
    const type = tag === "input" ? element.type.toLowerCase() : tag;
    const autocomplete = (attribute(element, "autocomplete") || "").toLowerCase().split(/\\s+/);
    if (autocomplete.some((value) => value.startsWith("cc-") || ["one-time-code", "current-password", "new-password"].includes(value))) return "keys";
    if (element.maxLength === 1 || element.ownerDocument.defaultView.getComputedStyle(element).webkitTextSecurity !== "none") return "keys";
    return (tag === "textarea" || element.isContentEditable || (tag === "input" && ["text", "search", "url", "tel"].includes(type))) ? "mirrored" : "keys";
  };
  const active = () => {
    let root = document, element = root.activeElement, x = 0, y = 0, scaleX = 1, scaleY = 1;
    while (element) {
      if (element.shadowRoot && element.shadowRoot.activeElement) {
        root = element.shadowRoot;
        element = root.activeElement;
        continue;
      }
      if (element.localName === "iframe" || element.localName === "frame") {
        try {
          const child = element.contentDocument;
          if (!child || !child.activeElement) break;
          const bounds = element.getBoundingClientRect();
          const frameScaleX = element.offsetWidth ? bounds.width / element.offsetWidth : 1;
          const frameScaleY = element.offsetHeight ? bounds.height / element.offsetHeight : 1;
          x += (bounds.left + element.clientLeft * frameScaleX) * scaleX;
          y += (bounds.top + element.clientTop * frameScaleY) * scaleY;
          scaleX *= frameScaleX;
          scaleY *= frameScaleY;
          root = child;
          element = child.activeElement;
          continue;
        } catch { break; }
      }
      break;
    }
    return { element, x, y, scaleX, scaleY };
  };
  const editable = (element) => element && !element.disabled && !element.readOnly && ((element.localName === "input" && !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(element.type)) || element.localName === "textarea" || element.isContentEditable);
  const opaque = (element) => element && (element.localName === "iframe" || element.localName === "frame" || element.localName === "canvas" || element.localName.includes("-") || ["article", "aside", "blockquote", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"].includes(element.localName));
  // Line breaks, replaced elements and block layout do not map to textContent offsets.
  const mappableContent = (element) => {
    const inline = ["a", "b", "code", "em", "i", "mark", "s", "small", "span", "strong", "sub", "sup", "u"];
    for (const child of element.querySelectorAll("*")) {
      if (!inline.includes(child.localName) || child.getAttribute("contenteditable")?.toLowerCase() === "false") return false;
      const display = child.ownerDocument.defaultView.getComputedStyle(child).display;
      if (display && display !== "inline" && display !== "contents") return false;
    }
    return true;
  };
  const contentSelection = (element) => {
    const selection = element.ownerDocument.getSelection();
    return selection && selection.rangeCount && element.contains(selection.anchorNode) && element.contains(selection.focusNode) ? selection : null;
  };
  const watched = new WeakSet();
  const watch = (doc) => {
    if (watched.has(doc)) return;
    watched.add(doc);
    doc.addEventListener("focusout", (event) => { if (target && event.composedPath().includes(target)) { target = null; targetToken = null; composingStart = composingEnd = null; } }, true);
    doc.addEventListener("compositionstart", () => { if (!running) { composingStart = composingEnd = null; return; } const sample = read(false); composingStart = sample.selectionStart; composingEnd = sample.selectionEnd; }, true);
    doc.addEventListener("compositionupdate", (event) => { if (composingStart !== null) composingEnd = composingStart + event.data.length; }, true);
    doc.addEventListener("compositionend", () => { composingStart = composingEnd = null; }, true);
  };
  const read = (emitted = true) => {
    const focus = active();
    const element = editable(focus.element) || opaque(focus.element) ? focus.element : null;
    if (element) watch(element.ownerDocument);
    if (element !== target) {
      target = element;
      targetToken = element ? token() : null;
      mode = element ? classify(element) : "keys";
      composingStart = composingEnd = null;
    }
    if (element) mode = editable(element) ? classify(element) : "keys";
    let text = "", start = 0, end = 0, windowStart = 0;
    if (element && mode === "mirrored") {
      if (element.isContentEditable) {
        const selection = contentSelection(element);
        if (mappableContent(element) && selection) {
          text = element.textContent || "";
          const range = selection.getRangeAt(0), before = range.cloneRange();
          before.selectNodeContents(element); before.setEnd(range.startContainer, range.startOffset);
          start = before.toString().length; end = start + range.toString().length;
        } else { mode = "keys"; composingStart = composingEnd = null; }
      } else {
        text = element.value;
        start = element.selectionStart ?? 0; end = element.selectionEnd ?? start;
      }
      if (splitsPair(text, start)) start -= 1;
      if (splitsPair(text, end)) end -= 1;
      windowStart = Math.max(0, Math.min(start - 1000, text.length - 2000));
      let windowEnd = Math.min(text.length, windowStart + 2000);
      if (splitsPair(text, windowStart)) windowStart += 1;
      if (splitsPair(text, windowEnd)) windowEnd -= 1;
      text = text.slice(windowStart, windowEnd);
    }
    const bounds = element?.getBoundingClientRect();
    return {
      documentToken, sampleSeq: emitted ? sampleSeq++ : sampleSeq, targetToken, mode,
      inputType: element ? (element.isContentEditable ? "contenteditable" : element.localName === "input" ? element.type : element.localName) : "",
      inputMode: element ? attribute(element, "inputmode") : null,
      enterKeyHint: element ? attribute(element, "enterkeyhint") : null,
      autocapitalize: element ? attribute(element, "autocapitalize") : null,
      autocorrect: element ? booleanAttribute(element, "autocorrect") : null,
      spellcheck: element ? booleanAttribute(element, "spellcheck") : null,
      multiline: !!element && (element.localName === "textarea" || element.isContentEditable),
      text, windowStart, selectionStart: start, selectionEnd: end,
      composingStart: mode === "mirrored" ? composingStart : null,
      composingEnd: mode === "mirrored" ? composingEnd : null,
      rect: bounds ? { x: bounds.x * focus.scaleX + focus.x, y: bounds.y * focus.scaleY + focus.y, width: bounds.width * focus.scaleX, height: bounds.height * focus.scaleY } : null,
    };
  };
  const tick = () => {
    if (!running) return;
    const sample = read(false);
    const { sampleSeq: ignored, ...state } = sample;
    const comparison = JSON.stringify(state);
    if (comparison !== previous) { previous = comparison; sample.sampleSeq = sampleSeq++; globalThis.${BROWSER_FIELD_READER_BINDING}(JSON.stringify(sample)); }
    animation = requestAnimationFrame(tick);
  };
  const select = (element, from, to) => {
    const value = element.isContentEditable ? (element.textContent || "") : element.value;
    const length = value.length;
    from = Math.max(0, Math.min(length, from));
    to = Math.max(from, Math.min(length, to));
    if (splitsPair(value, from)) from -= 1;
    if (splitsPair(value, to)) to -= 1;
    if (element.isContentEditable) {
      const doc = element.ownerDocument;
      const locate = (offset) => {
        const walker = doc.createTreeWalker(element, 4);
        let node;
        while ((node = walker.nextNode())) {
          if (offset <= node.data.length) return [node, offset];
          offset -= node.data.length;
        }
        return [element, element.childNodes.length];
      };
      const [startNode, startOffset] = locate(from), [endNode, endOffset] = locate(to);
      const range = doc.createRange();
      range.setStart(startNode, startOffset); range.setEnd(endNode, endOffset);
      const selection = doc.getSelection();
      if (!selection) return false;
      selection.removeAllRanges(); selection.addRange(range);
    } else {
      element.setSelectionRange(from, to);
    }
    return true;
  };
  const setSelection = (input) => {
    const sample = read(false);
    if (sample.documentToken !== input.documentToken || sample.targetToken !== input.targetToken || sample.mode !== "mirrored" || !target) return false;
    return select(target, input.selectionStart, input.selectionEnd);
  };
  const matches = (identity) => documentToken === identity.documentToken && targetToken === identity.targetToken && target !== null && active().element === target && mode === "mirrored" && editable(target) && classify(target) === "mirrored" && (!target.isContentEditable || (mappableContent(target) && !!contentSelection(target)));
  const prepareEdit = (edit) => {
    const sample = read(false);
    if (sample.documentToken !== edit.documentToken || sample.targetToken !== edit.targetToken || sample.mode !== "mirrored" || !target) return null;
    if (edit.replaceComposing && composingStart !== null) return { deleteSelection: false };
    const value = target.isContentEditable ? (target.textContent || "") : target.value;
    const length = value.length;
    const end = Math.min(length, sample.selectionEnd);
    let from = Math.max(0, end - edit.deleteBefore);
    let to = Math.min(length, end + edit.deleteAfter);
    if (from === to && splitsPair(value, from)) { from -= 1; to = from; }
    else { if (splitsPair(value, from)) from -= 1; if (splitsPair(value, to)) to += 1; }
    if (!select(target, from, to)) return null;
    return { deleteSelection: from !== to };
  };
  watch(document);
  globalThis.traycerFieldReader = {
    read, prepareEdit, setSelection, matches,
    start() { if (!running) { running = true; previous = ""; tick(); } },
    stop() { running = false; cancelAnimationFrame(animation); previous = ""; },
  };
})();`;
