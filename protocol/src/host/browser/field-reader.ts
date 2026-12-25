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

export const BROWSER_FIELD_READER_OBSERVE =
  "globalThis.traycerFieldReader?.observe()";

/** UTF-16 units one field edit may insert; a longer insertion is sent in order as several. */
export const BROWSER_TEXT_EDIT_LIMIT = 4096;

/**
 * The page selection a field edit was made against, in absolute UTF-16 units:
 * a selection running past the sampled window, or the caret an earlier piece
 * of the same insertion left. The edit's deletion then counts from its end,
 * and the page applies it only while it still holds exactly this selection.
 */
export const browserTextEditSelectionSchema = lazySchema(() =>
  z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .strict(),
);

export const browserFieldRectSchema = lazySchema(() =>
  z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .strict(),
);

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
      rect: browserFieldRectSchema.nullable(),
      /** The insertion point's line in the field, when the reader can place it. */
      caret: browserFieldRectSchema.nullable(),
    })
    .strict(),
);

export type BrowserFieldReaderSample = z.infer<
  typeof browserFieldReaderSampleSchema
>;

/** The keyboard hints a field asks for: the part of a sample a viewer's keyboard takes. */
export const browserFieldHintsSchema = lazySchema(() =>
  browserFieldReaderSampleSchema
    .pick({
      inputType: true,
      inputMode: true,
      enterKeyHint: true,
      autocapitalize: true,
      autocorrect: true,
      spellcheck: true,
    })
    .strict(),
);

export type BrowserFieldHints = z.infer<typeof browserFieldHintsSchema>;

/**
 * Isolated-world source for the reader's field rules, shared by the reader and
 * a tap's focus read so both judge a field's hints alike. `hintsFor` answers
 * the hints of the element focus stops at: a field that may hold a secret, or
 * a frame, canvas or custom element the reader cannot see into, asks for none.
 */
export const BROWSER_FIELD_HINTS_SOURCE = `(() => {
  const attribute = (element, name) => element.getAttribute(name);
  const booleanAttribute = (element, name) => {
    const value = attribute(element, name);
    return value === null ? null : value.toLowerCase() !== "false" && value.toLowerCase() !== "off";
  };
  const secretAutocomplete = ["cc-number", "cc-csc", "one-time-code", "current-password", "new-password"];
  // "private": passwords, card numbers and one-time codes. "keys": an ordinary
  // field whose selection offsets the reader cannot map.
  const classify = (element, descendants) => {
    const tag = element.localName;
    const type = tag === "input" ? element.type.toLowerCase() : tag;
    const autocomplete = (attribute(element, "autocomplete") || "").toLowerCase().split(/\\s+/);
    if (autocomplete.some((value) => secretAutocomplete.includes(value))) return "private";
    if (element.maxLength === 1 || element.ownerDocument.defaultView.getComputedStyle(element).webkitTextSecurity !== "none") return "private";
    if (descendants && element.isContentEditable && [...element.querySelectorAll("*")].some((child) => child.ownerDocument.defaultView.getComputedStyle(child).webkitTextSecurity !== "none")) return "private";
    return (tag === "textarea" || element.isContentEditable || (tag === "input" && ["text", "search", "url", "tel"].includes(type))) ? "mirrored" : "keys";
  };
  const editable = (element) => element && !element.disabled && !element.readOnly && ((element.localName === "input" && !["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"].includes(element.type)) || element.localName === "textarea" || element.isContentEditable);
  const opaque = (element) => {
    if (!element) return false;
    const role = (attribute(element, "role") || "").toLowerCase().trim().split(/\\s+/)[0];
    if (["button", "checkbox", "radio", "switch", "slider", "scrollbar", "progressbar", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "link", "option", "treeitem", "tree", "listbox", "grid", "gridcell", "row", "columnheader", "rowheader", "separator"].includes(role)) return false;
    if (element.localName === "iframe" || element.localName === "frame" || element.localName === "canvas" || element.localName.includes("-")) return true;
    const host = ["article", "aside", "blockquote", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "main", "nav", "p", "section", "span"].includes(element.localName);
    return host && (!element.hasAttribute("tabindex") || ["textbox", "searchbox", "combobox"].includes(role));
  };
  // privateHints turns off the hints that learn from what is typed.
  const hintFields = (element, privateHints) => ({
    inputType: element ? (element.isContentEditable ? "contenteditable" : element.localName === "input" ? element.type : element.localName) : "",
    inputMode: element ? attribute(element, "inputmode") : null,
    enterKeyHint: element ? attribute(element, "enterkeyhint") : null,
    autocapitalize: !element ? null : privateHints ? "none" : attribute(element, "autocapitalize"),
    autocorrect: !element ? null : privateHints ? false : booleanAttribute(element, "autocorrect"),
    spellcheck: !element ? null : privateHints ? false : booleanAttribute(element, "spellcheck"),
  });
  const hintsFor = (element) => {
    if (!element) return null;
    if (editable(element)) return hintFields(element, classify(element, true) === "private");
    return opaque(element) ? hintFields(element, true) : null;
  };
  return { attribute, classify, editable, opaque, hintFields, hintsFor };
})()`;

/** Installed in an isolated world. The carrier starts it only while control is held. */
export const BROWSER_FIELD_READER_SOURCE = `(() => {
  if (globalThis.traycerFieldReader) return;
  const token = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
  const splitsPair = (text, index) => index > 0 && index < text.length && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff && text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff;
  const documentToken = token();
  // privateFocus keeps the text mirror off for the rest of a focus; privateHints
  // keeps the keyboard's learning hints off for a field that may hold a secret.
  let target = null, targetToken = null, mode = "keys", privateFocus = false, privateHints = false, previous = "", running = false, animation = 0, sampleSeq = 0;
  let composingStart = null, composingEnd = null;
  const { attribute, classify, editable, opaque, hintFields } = ${BROWSER_FIELD_HINTS_SOURCE};
  const active = () => {
    let root = document, element = root.activeElement, x = 0, y = 0, scaleX = 1, scaleY = 1;
    while (element) {
      if (element.shadowRoot && element.shadowRoot.activeElement) {
        if (running) scan(element.shadowRoot);
        root = element.shadowRoot;
        element = root.activeElement;
        continue;
      }
      if (element.localName === "iframe" || element.localName === "frame") {
        try {
          if (running) connectFrame(element);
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
  const blockTags = ["address", "article", "aside", "blockquote", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "li", "main", "nav", "ol", "p", "pre", "section", "ul"];
  const inlineTags = ["a", "b", "code", "em", "i", "mark", "s", "small", "span", "strong", "sub", "sup", "u"];
  const richTags = new Set([...inlineTags, ...blockTags, "br"]);
  const mappableContent = (element) => {
    for (const child of element.querySelectorAll("*")) {
      if (!richTags.has(child.localName) || child.getAttribute("contenteditable")?.toLowerCase() === "false") return false;
      const display = child.ownerDocument.defaultView.getComputedStyle(child).display;
      if (display && !["inline", "contents", "block", "list-item"].includes(display)) return false;
    }
    return true;
  };
  // One linear representation supplies both snapshots and DOM selection points.
  const contentMap = (element) => {
    const segments = [];
    const textSegments = new WeakMap();
    const textNodes = [];
    const ignored = new WeakSet();
    const syntheticNewlines = new Set();
    let text = "", ambiguousWhitespace = false, trailingSpace = null;
    const point = (node, end) => {
      if (node.nodeType === 3) return [node, end ? node.data.length : 0];
      const last = node.lastChild;
      const placeholder = last?.nodeType === 1 && last.localName === "br" && (last.classList.contains("ProseMirror-trailingBreak") || (node.childNodes.length === 1 && block(node)));
      return [node, end ? node.childNodes.length - (placeholder ? 1 : 0) : 0];
    };
    const block = (node) => {
      if (!node || node.nodeType !== 1) return false;
      const display = node.ownerDocument.defaultView.getComputedStyle(node).display;
      return display === "block" || display === "list-item" || (!display && blockTags.includes(node.localName));
    };
    const append = (value, before, after, node) => {
      if (!value.length) return;
      if (!node) {
        trailingSpace = null;
        for (let index = 0; index < value.length; index++) {
          if (value[index] === "\\n") syntheticNewlines.add(text.length + index);
        }
      }
      const from = text.length;
      text += value;
      const segment = { from, to: text.length, before, after, node };
      segments.push(segment);
      if (node) { textSegments.set(node, segment); textNodes.push({ node, value }); }
    };
    const walk = (parent) => {
      const children = parent.childNodes;
      const whitespace = (node) => node?.nodeType === 3 && /^[\\t\\n\\f\\r ]+$/.test(node.data);
      const whiteSpace = parent.ownerDocument.defaultView.getComputedStyle(parent).whiteSpace;
      const collapses = !whiteSpace || whiteSpace === "normal" || whiteSpace === "nowrap";
      const preserves = ["pre", "pre-wrap", "break-spaces"].includes(whiteSpace);
      const following = new Array(children.length);
      let next = null;
      for (let index = children.length - 1; index >= 0; index--) {
        following[index] = next;
        const child = children[index];
        if ((child.nodeType === 1 || child.nodeType === 3) && !whitespace(child)) next = child;
      }
      let previous = null;
      for (let index = 0; index < children.length; index++) {
        const child = children[index];
        if (child.nodeType !== 1 && child.nodeType !== 3) continue;
        if (collapses && whitespace(child) && (block(previous) || block(following[index]))) { ignored.add(child); continue; }
        if (previous && (block(previous) || block(child))) append("\\n", point(previous, true), point(child, false), null);
        if (child.nodeType === 3) {
          if (collapses && /[\\t\\n\\f\\r]| {2,}/.test(child.data)) ambiguousWhitespace = true;
          if (trailingSpace && child.data.startsWith(" ") && (collapses || trailingSpace === "collapsing")) ambiguousWhitespace = true;
          if (!collapses && !preserves && /[\\t\\n\\f\\r ]/.test(child.data)) ambiguousWhitespace = true;
          if (child.data.length) trailingSpace = child.data.endsWith(" ") ? (collapses ? "collapsing" : "preserved") : null;
          append(child.data, point(child, false), point(child, true), child);
        } else if (child.nodeType === 1 && child.localName === "br") {
          if (!child.classList.contains("ProseMirror-trailingBreak") && !(children.length === 1 && block(parent))) append("\\n", [parent, index], [parent, index + 1], null);
        } else if (child.nodeType === 1) walk(child);
        previous = child;
      }
    };
    walk(element);
    // Text controls normalize CRLF and CR to LF. Keep DOM ranges in raw
    // offsets while exposing offsets in the normalized UTF-16 string.
    const rawText = text;
    const removedLineFeeds = [], normalizedBoundaries = [];
    if (rawText.includes("\\r")) {
      for (let index = rawText.indexOf("\\r\\n"); index !== -1; index = rawText.indexOf("\\r\\n", index + 2)) {
        if (!syntheticNewlines.has(index + 1)) {
          removedLineFeeds.push(index + 1);
          normalizedBoundaries.push(index + 1 - normalizedBoundaries.length);
        }
      }
      text = rawText.replace(/\\r\\n?/g, (value, index) => value.length === 2 && syntheticNewlines.has(index + 1) ? "\\n\\n" : "\\n");
    }
    const countBefore = (positions, offset) => {
      let low = 0, high = positions.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (positions[middle] < offset) low = middle + 1; else high = middle;
      }
      return low;
    };
    const rawOffsetOf = (node, offset) => {
      if (ignored.has(node)) return null;
      const direct = textSegments.get(node);
      if (direct) return direct.from + Math.min(offset, direct.to - direct.from);
      if (node === element && offset === 0) return 0;
      if (node === element && offset === element.childNodes.length) return rawText.length;
      const probe = element.ownerDocument.createRange();
      probe.setStart(node, offset); probe.collapse(true);
      for (const segment of segments) {
        if (probe.comparePoint(segment.before[0], segment.before[1]) > 0) return segment.from;
        const comparison = probe.comparePoint(segment.after[0], segment.after[1]);
        if (comparison > 0) return segment.from;
        if (comparison === 0) return segment.to;
      }
      return rawText.length;
    };
    const rawLocate = (offset) => {
      let low = 0, high = segments.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (segments[middle].to < offset) low = middle + 1; else high = middle;
      }
      if (low < segments.length) {
        const segment = segments[low];
        if (offset < segment.to) return segment.node ? [segment.node, offset - segment.from] : segment.before;
        const next = segments[low + 1];
        return next && !next.node && next.from === offset ? next.before : segment.after;
      }
      if (!segments.length) {
        let empty = element;
        while (empty.childNodes.length === 1 && empty.firstChild.nodeType === 1 && empty.firstChild.localName !== "br") empty = empty.firstChild;
        return [empty, 0];
      }
      return [element, element.childNodes.length];
    };
    const offsetOf = (node, offset) => {
      const raw = rawOffsetOf(node, offset);
      return raw === null ? null : raw - countBefore(removedLineFeeds, raw);
    };
    const locate = (offset) => rawLocate(offset + countBefore(normalizedBoundaries, offset + 1));
    return { text, offsetOf, locate, ambiguousWhitespace, textNodes };
  };
  let editorCache = null, lastReadMap = null, publishedMap = null, preparedField = null, editorRevision = 0, reconcileRequired = false;
  const requireReconciliation = () => { reconcileRequired = true; return false; };
  const clearEditorCache = () => {
    if (editorCache) editorCache.observer.disconnect();
    editorCache = null;
  };
  const activeEditorCache = (element) => {
    if (!running) return null;
    if (editorCache && editorCache.observer.takeRecords().length) { editorCache.dirty = true; editorRevision++; }
    if (!editorCache || editorCache.element !== element || editorCache.dirty) {
      clearEditorCache();
      const entry = { element, observer: null, dirty: true, map: null, mappable: false };
      entry.observer = new element.ownerDocument.defaultView.MutationObserver(() => { entry.dirty = true; editorRevision++; });
      entry.observer.observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
      for (let child = element, ancestor = child.parentNode; ancestor; child = ancestor, ancestor = ancestor.parentNode || ancestor.host || null) {
        entry.observer.observe(ancestor, { childList: true, attributes: true });
        for (const sibling of ancestor.childNodes) {
          if (sibling !== child && sibling.nodeType === 1) entry.observer.observe(sibling, { attributes: true });
        }
      }
      editorCache = entry;
    }
    return editorCache;
  };
  const editorMap = (element, cache, fresh) => {
    if (!cache) return { mappable: mappableContent(element), map: contentMap(element) };
    if (fresh || cache.dirty || !cache.map) {
      cache.mappable = mappableContent(element);
      cache.map = contentMap(element);
      cache.dirty = false;
    }
    return cache;
  };
  const sameTextNodes = (left, right) => left.textNodes.length === right.textNodes.length && left.textNodes.every((entry, index) => entry.node === right.textNodes[index].node && entry.value === right.textNodes[index].value);
  const contentSelection = (element) => {
    const selection = element.ownerDocument.getSelection();
    return selection && selection.rangeCount && element.contains(selection.anchorNode) && element.contains(selection.focusNode) ? selection : null;
  };
  const watched = new WeakSet(), uncertainDocs = new WeakSet(), watchedRoots = new WeakSet();
  let scanned = new WeakSet();
  function connectFrame(frame) {
    try {
      const child = frame.contentDocument;
      if (!child || scanned.has(child)) return;
      watch(child);
      const activeElement = child.activeElement;
      if (activeElement && activeElement !== child.body && activeElement !== child.documentElement) uncertainDocs.add(child);
      scan(child);
    } catch { /* Cross-origin frames remain keys-only. */ }
  }
  function frameLoaded(event) {
    if (!running) return;
    const frame = event.target;
    if (frame && (frame.localName === "iframe" || frame.localName === "frame")) { clearEditorCache(); lastReadMap = publishedMap = preparedField = null; previous = ""; connectFrame(frame); }
  }
  function scan(root) {
    if (!running || scanned.has(root)) return;
    scanned.add(root);
    if (root.nodeType !== 9 && !watchedRoots.has(root)) {
      watchedRoots.add(root);
      root.addEventListener("load", frameLoaded, true);
    }
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) scan(element.shadowRoot);
      if (element.localName === "iframe" || element.localName === "frame") connectFrame(element);
    }
  }
  function watch(doc) {
    if (watched.has(doc)) return;
    watched.add(doc);
    doc.addEventListener("load", frameLoaded, true);
    doc.addEventListener("focusout", (event) => { if (target && event.composedPath().includes(target)) { clearEditorCache(); lastReadMap = publishedMap = preparedField = null; reconcileRequired = false; target = null; targetToken = null; composingStart = composingEnd = null; } }, true);
    doc.addEventListener("focusin", (event) => {
      if (!running) return;
      const element = event.composedPath()[0];
      if (element && (element.localName === "iframe" || element.localName === "frame")) connectFrame(element);
      uncertainDocs.delete(doc);
      if (!element || !editable(element)) return;
      const classification = classify(element, true);
      if (classification === "mirrored") return;
      if (target !== element) { clearEditorCache(); lastReadMap = publishedMap = preparedField = null; reconcileRequired = false; target = element; targetToken = token(); composingStart = composingEnd = null; privateHints = false; }
      mode = "keys"; privateFocus = true;
      if (classification === "private") privateHints = true;
      watch(element.ownerDocument);
    }, true);
    doc.addEventListener("compositionstart", () => { if (!running) { composingStart = composingEnd = null; return; } const sample = read(false); composingStart = sample.selectionStart; composingEnd = sample.selectionEnd; }, true);
    doc.addEventListener("compositionupdate", (event) => { if (composingStart !== null) composingEnd = composingStart + event.data.replace(/\\r\\n?/g, "\\n").length; }, true);
    doc.addEventListener("compositionend", () => { composingStart = composingEnd = null; }, true);
  }
  // A collapsed range gives an editor's insertion point directly.
  const editorCaret = (element) => {
    const selection = contentSelection(element);
    if (!selection) return null;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(false);
    const box = [...range.getClientRects()].at(-1);
    return box && box.height > 0 ? { top: box.top, height: box.height } : null;
  };
  // A textarea has no caret geometry API, and laying out a copy would add
  // nodes the page can observe. Measure its wrapping with an offscreen canvas.
  let caretLayout = null;
  const wrappedLines = (context, text, width) => {
    let lines = 1, used = 0;
    for (const word of text.split(/(?<=\\s)/)) {
      if (used > 0 && used + context.measureText(word.trimEnd()).width > width) { lines++; used = 0; }
      const size = context.measureText(word).width;
      if (size > width) { lines += Math.floor(size / width); used = size % width; } else used += size;
    }
    return lines;
  };
  const plainSpacing = (value) => !value || value === "normal" || parseFloat(value) === 0;
  // A line keeps its place under translations and positive scales. A
  // rotation, a skew or a flip on the field or above it moves the line where
  // the bounds cannot show, so the caret is not placed.
  const axisAligned = (element) => {
    for (let node = element; node; node = node.parentElement || node.getRootNode().host || null) {
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      if (style.rotate && style.rotate !== "none") return false;
      if (style.scale && style.scale !== "none" && !style.scale.split(" ").every((part) => parseFloat(part) > 0)) return false;
      if (!style.transform || style.transform === "none") continue;
      const matrix = /^matrix\\(([^)]*)\\)$/.exec(style.transform);
      if (!matrix) return false;
      const [a, b, c, d] = matrix[1].split(",").map(Number);
      if (b !== 0 || c !== 0 || !(a > 0) || !(d > 0)) return false;
    }
    return true;
  };
  const textareaCaret = (element, bounds) => {
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    const height = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    const value = element.value, end = element.selectionEnd ?? 0;
    // The line metrics are in the element's own units and the bounds as drawn,
    // so they are scaled by the drawn height over the laid-out one.
    const scale = bounds.height / element.offsetHeight;
    if (!(scale > 0) || !Number.isFinite(scale) || !axisAligned(element)) return null;
    const lineBox = (line) => ({ top: bounds.top + (element.clientTop + parseFloat(style.paddingTop) + line * height - element.scrollTop) * scale, height: height * scale });
    // Unwrapped, each line of the value is one line of the box.
    if ((attribute(element, "wrap") || "").toLowerCase() === "off" || style.whiteSpace === "pre") return lineBox(value.slice(0, end).split("\\n").length - 1);
    // Only the default wrapping is measured; any other cannot be placed.
    if (style.whiteSpace !== "pre-wrap" || !["break-word", "anywhere"].includes(style.overflowWrap) || !["", "normal"].includes(style.wordBreak)) return null;
    if (!plainSpacing(style.letterSpacing) || !plainSpacing(style.wordSpacing) || !plainSpacing(style.textIndent) || value.slice(0, end).includes("\\t")) return null;
    if (typeof OffscreenCanvas !== "function") return null;
    const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (!(width > 0)) return null;
    if (!caretLayout || caretLayout.font !== font || caretLayout.width !== width) {
      const context = caretLayout?.context ?? new OffscreenCanvas(1, 1).getContext("2d");
      if (!context) return null;
      caretLayout = { context, font, width, lines: new Map(), value: null, end: -1, line: 0 };
    }
    if (caretLayout.value !== value || caretLayout.end !== end) {
      const { context, lines } = caretLayout;
      context.font = font;
      const before = value.slice(0, end).split("\\n");
      let line = wrappedLines(context, before[before.length - 1], width) - 1;
      for (const text of before.slice(0, -1)) {
        let wraps = lines.get(text);
        if (wraps === undefined) {
          if (lines.size >= 4096) lines.clear();
          wraps = wrappedLines(context, text, width);
          lines.set(text, wraps);
        }
        line += wraps;
      }
      Object.assign(caretLayout, { value, end, line });
    }
    return lineBox(caretLayout.line);
  };
  const read = (emitted = true, quick = false) => {
    const focus = active();
    const element = editable(focus.element) || opaque(focus.element) ? focus.element : null;
    if (element) watch(element.ownerDocument);
    if (element !== target) {
      clearEditorCache();
      lastReadMap = publishedMap = preparedField = null;
      reconcileRequired = false;
      target = element;
      targetToken = element ? token() : null;
      // An element the reader cannot see into may hold a secret.
      const classification = !element ? "keys" : editable(element) ? classify(element, true) : "private";
      mode = classification === "mirrored" ? "mirrored" : "keys";
      privateFocus = !!element && mode === "keys";
      privateHints = classification === "private";
      composingStart = composingEnd = null;
    }
    const cache = element && element.isContentEditable && !privateFocus ? activeEditorCache(element) : null;
    if (element) {
      const classification = editable(element) ? classify(element, !quick || !!cache?.dirty) : "private";
      if (classification !== "mirrored" || uncertainDocs.has(element.ownerDocument)) privateFocus = true;
      if (classification === "private") privateHints = true;
      mode = privateFocus ? "keys" : "mirrored";
      if (mode === "keys") { clearEditorCache(); lastReadMap = publishedMap = preparedField = null; }
    }
    let text = "", start = 0, end = 0, windowStart = 0;
    lastReadMap = null;
    if (element && mode === "mirrored") {
      if (element.isContentEditable) {
        const selection = contentSelection(element);
        const mapping = editorMap(element, cache, !quick);
        if (mapping.mappable && selection) {
          const map = mapping.map, range = selection.getRangeAt(0);
          const from = map.offsetOf(range.startContainer, range.startOffset), to = map.offsetOf(range.endContainer, range.endOffset);
          if (map.ambiguousWhitespace || from === null || to === null) { mode = "keys"; composingStart = composingEnd = null; }
          else { text = map.text; start = from; end = to; lastReadMap = map; }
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
    const line = !element || !bounds || mode !== "mirrored" ? null : element.isContentEditable ? editorCaret(element) : element.localName === "textarea" ? textareaCaret(element, bounds) : null;
    const sample = {
      documentToken, sampleSeq: emitted ? sampleSeq++ : sampleSeq, targetToken, mode,
      ...hintFields(element, privateHints),
      multiline: !!element && (element.localName === "textarea" || element.isContentEditable),
      text, windowStart, selectionStart: start, selectionEnd: end,
      composingStart: mode === "mirrored" ? composingStart : null,
      composingEnd: mode === "mirrored" ? composingEnd : null,
      rect: bounds ? { x: bounds.x * focus.scaleX + focus.x, y: bounds.y * focus.scaleY + focus.y, width: bounds.width * focus.scaleX, height: bounds.height * focus.scaleY } : null,
      caret: line ? { x: bounds.x * focus.scaleX + focus.x, y: line.top * focus.scaleY + focus.y, width: bounds.width * focus.scaleX, height: line.height * focus.scaleY } : null,
    };
    if (emitted) { publishedMap = lastReadMap; reconcileRequired = false; }
    return sample;
  };
  // A debugger evaluation can be delayed past the request that sent it.
  // Only the running publisher can advance the selection basis. A waiter
  // joins its next frame, never a sample cached before the native command.
  let observation = null;
  const observe = () => {
    if (!running) return Promise.resolve(null);
    if (!observation) {
      let deliver;
      const promise = new Promise(resolve => { deliver = resolve; });
      observation = { promise, deliver };
    }
    return observation.promise;
  };
  const tick = () => {
    if (!running) return;
    const waiting = observation;
    const quick = !waiting && !reconcileRequired;
    let sample = read(false, quick);
    let { sampleSeq: ignored, ...state } = sample;
    let comparison = JSON.stringify(state);
    if (quick && comparison !== previous) {
      sample = read(false);
      ({ sampleSeq: ignored, ...state } = sample);
      comparison = JSON.stringify(state);
    }
    if (comparison !== previous || reconcileRequired) {
      sample.sampleSeq = sampleSeq++;
      globalThis.${BROWSER_FIELD_READER_BINDING}(JSON.stringify(sample));
      previous = comparison;
      publishedMap = lastReadMap;
      reconcileRequired = false;
    } else if (waiting) {
      sample.sampleSeq = sampleSeq++;
    }
    if (waiting) {
      observation = null;
      waiting.deliver(sample);
    }
    animation = requestAnimationFrame(tick);
  };
  const select = (element, from, to) => {
    const map = element.isContentEditable ? contentMap(element) : null;
    const value = map ? map.text : element.value;
    const length = value.length;
    from = Math.max(0, Math.min(length, from));
    to = Math.max(from, Math.min(length, to));
    if (splitsPair(value, from)) from -= 1;
    if (splitsPair(value, to)) to -= 1;
    if (element.isContentEditable) {
      const doc = element.ownerDocument;
      const [startNode, startOffset] = map.locate(from), [endNode, endOffset] = map.locate(to);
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
    if (reconcileRequired) return false;
    const previousMap = publishedMap;
    const sample = read(false);
    if (sample.documentToken !== input.documentToken || sample.targetToken !== input.targetToken || sample.mode !== "mirrored" || !target) return false;
    let from = input.selectionStart, to = input.selectionEnd;
    if (target.isContentEditable && (!previousMap || !lastReadMap)) return requireReconciliation();
    if (target.isContentEditable && previousMap && lastReadMap && previousMap.text !== lastReadMap.text) {
      if (!sameTextNodes(previousMap, lastReadMap)) return requireReconciliation();
      from = Math.max(0, Math.min(previousMap.text.length, from));
      to = Math.max(from, Math.min(previousMap.text.length, to));
      if (splitsPair(previousMap.text, from)) from -= 1;
      if (splitsPair(previousMap.text, to)) to -= 1;
      const start = previousMap.locate(from), end = previousMap.locate(to);
      if (start[0].nodeType !== 3 || end[0].nodeType !== 3 || !target.contains(start[0]) || !target.contains(end[0])) return requireReconciliation();
      from = lastReadMap.offsetOf(start[0], start[1]);
      to = lastReadMap.offsetOf(end[0], end[1]);
      if (from === null || to === null) return requireReconciliation();
    }
    return select(target, from, to);
  };
  const matches = (identity) => {
    // Standalone reads and composition cleanup must not consume an edit's fence.
    const needsPreparation = identity.requirePrepared === true;
    const sameIdentity = documentToken === identity.documentToken && targetToken === identity.targetToken;
    const prepared = needsPreparation && sameIdentity ? preparedField : null;
    if (needsPreparation && sameIdentity) preparedField = null;
    const reject = () => prepared ? requireReconciliation() : false;
    if (reconcileRequired || (needsPreparation && !prepared)) return false;
    if (!sameIdentity || !target || active().element !== target || !editable(target)) return reject();
    const classification = classify(target, true);
    if (classification !== "mirrored" || uncertainDocs.has(target.ownerDocument)) {
      privateFocus = true; mode = "keys";
      if (classification === "private") privateHints = true;
      clearEditorCache(); lastReadMap = publishedMap = preparedField = null;
      return reject();
    }
    if (privateFocus || mode !== "mirrored") return reject();
    if (!target.isContentEditable) {
      if (!prepared) return true;
      return (prepared.kind === "control" && prepared.element === target && prepared.startOffset === target.selectionStart && prepared.endOffset === target.selectionEnd) || reject();
    }
    activeEditorCache(target);
    if (prepared && (prepared.kind !== "editor" || prepared.element !== target || prepared.revision !== editorRevision)) return reject();
    const selection = contentSelection(target);
    if (!selection || !mappableContent(target)) return reject();
    const map = contentMap(target);
    if (map.ambiguousWhitespace) return reject();
    if (!prepared) return true;
    const range = selection.getRangeAt(0);
    const matchesPrepared = map.text === prepared.map.text && sameTextNodes(map, prepared.map) && range.startContainer === prepared.startNode && range.startOffset === prepared.startOffset && range.endContainer === prepared.endNode && range.endOffset === prepared.endOffset;
    return matchesPrepared || reject();
  };
  const recordPreparation = (element, map) => {
    if (!element.isContentEditable) {
      const startOffset = element.selectionStart, endOffset = element.selectionEnd;
      if (startOffset === null || endOffset === null) return false;
      preparedField = { kind: "control", element, startOffset, endOffset };
      return true;
    }
    const cache = activeEditorCache(element);
    if (!map || (running && (!cache || cache.dirty || cache.map !== map))) return false;
    const selection = contentSelection(element);
    if (!selection) return false;
    const range = selection.getRangeAt(0);
    preparedField = { kind: "editor", element, revision: editorRevision, map, startNode: range.startContainer, startOffset: range.startOffset, endNode: range.endContainer, endOffset: range.endOffset };
    return true;
  };
  const prepareEdit = (edit) => {
    if (reconcileRequired) return false;
    preparedField = null;
    const sample = read(false);
    if (sample.documentToken !== edit.documentToken || sample.targetToken !== edit.targetToken || sample.mode !== "mirrored" || !target) return false;
    if (edit.replaceComposing && composingStart !== null) return recordPreparation(target, lastReadMap) || requireReconciliation();
    const expected = edit.expectedSelection;
    if (expected && (sample.selectionStart !== expected.start || sample.selectionEnd !== expected.end)) return requireReconciliation();
    const value = target.isContentEditable ? contentMap(target).text : target.value;
    const length = value.length;
    const end = Math.min(length, sample.selectionEnd);
    let from = Math.max(0, end - edit.deleteBefore);
    let to = Math.min(length, end + edit.deleteAfter);
    if (from === to && splitsPair(value, from)) { from -= 1; to = from; }
    else { if (splitsPair(value, from)) from -= 1; if (splitsPair(value, to)) to += 1; }
    return (select(target, from, to) && recordPreparation(target, lastReadMap)) || requireReconciliation();
  };
  watch(document);
  globalThis.traycerFieldReader = {
    read, observe, prepareEdit, setSelection, matches,
    start() { if (!running) { running = true; previous = ""; scanned = new WeakSet(); scan(document); tick(); } },
    stop() { running = false; observation?.deliver(null); observation = null; clearEditorCache(); lastReadMap = publishedMap = preparedField = null; reconcileRequired = false; cancelAnimationFrame(animation); previous = ""; },
  };
})();`;
