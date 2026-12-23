import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { MARKED_COMPOSITION_WATCH_POLICY_SOURCE } from "./cdp-dispatch";
import {
  BROWSER_FIELD_HINTS_SOURCE,
  browserFieldHintsSchema,
} from "./field-reader";

export const BROWSER_DOCUMENT_OBSERVER_WORLD = "traycerMarkedComposition";
export const BROWSER_DOCUMENT_SCOPE_BINDING = "traycerMarkedCompositionScope";
export const BROWSER_DOCUMENT_MARKED_END_BINDING =
  "traycerMarkedCompositionEnded";
export const READ_DOCUMENT_TEXT_FOCUS =
  "globalThis.traycerReadDocumentTextFocus?.()";
/**
 * A tap's whole read in the top document's observer world
 * (`browserTapTextFocusSchema`): the observer's focus, and in the same
 * evaluate the hints of the element focus stops at. Focus stops at a frame
 * this world cannot read, which asks for no hints, as the reader judges it.
 */
export const READ_TAP_TEXT_FOCUS = `(() => {
  const state = globalThis.traycerReadDocumentTextFocus?.();
  if (!state?.editable) return state && { ...state, field: null };
  let active = document.activeElement;
  for (;;) {
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active?.localName !== "iframe" && active?.localName !== "frame") break;
    let child = null;
    try { child = active.contentDocument; } catch {}
    if (!child?.activeElement) break;
    active = child.activeElement;
  }
  return { ...state, field: (${BROWSER_FIELD_HINTS_SOURCE}).hintsFor(active) };
})()`;
/**
 * The top page's step of a tap's read, evaluated in its observer world
 * without `returnByValue`: the frame element focus continues into, `false`
 * when the focused element takes no text, or, when it does, its hints as JSON
 * (`browserFieldHintsSchema`, or `null`).
 */
export const READ_FOCUS_STEP = `(() => {
  const policy = ${MARKED_COMPOSITION_WATCH_POLICY_SOURCE};
  const step = policy.focusStep(document);
  if (step !== true) return step;
  return JSON.stringify((${BROWSER_FIELD_HINTS_SOURCE}).hintsFor(policy.focusedIn(document)));
})()`;
/**
 * The same step inside a frame, called on its document or on a closed shadow
 * root of it, in the frame's isolated world. An element that takes no text
 * but may host a closed shadow root is answered itself: focus inside one
 * shows only as its host, so the caller asks the browser for the root.
 * `asksBody` includes the body, which holds focus whenever nothing else does.
 */
export const READ_FRAME_FOCUS_STEP = `function (asksBody) {
  const policy = ${MARKED_COMPOSITION_WATCH_POLICY_SOURCE};
  const step = policy.focusStep(this);
  if (typeof step !== "boolean") return step;
  const active = policy.focusedIn(this);
  if (step) return JSON.stringify((${BROWSER_FIELD_HINTS_SOURCE}).hintsFor(active));
  const mayHostClosedRoot = active && !active.shadowRoot &&
    (/-|^(article|aside|blockquote|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(active.localName) ||
      (asksBody && active === document.body));
  return mayHostClosedRoot ? active : false;
}`;
/**
 * Called on a frame element a step returned, in that step's world, with
 * `returnByValue`: `null` when this world can read the frame's document, or
 * the frame's own hints (none asked for) when it cannot, which is where the
 * reader stops.
 */
export const READ_OPAQUE_FRAME_HINTS = `function () {
  let child = null;
  try { child = this.contentDocument; } catch {}
  return child ? null : (${BROWSER_FIELD_HINTS_SOURCE}).hintsFor(this);
}`;

export const browserDocumentTextFocusSchema = lazySchema(() =>
  z
    .object({
      documentToken: z.string().min(1).max(256),
      editable: z.boolean(),
      revision: z.number().int().nonnegative(),
      lastNonEditableRevision: z.number().int().nonnegative().nullable(),
    })
    .strict(),
);

export type BrowserDocumentTextFocus = z.infer<
  typeof browserDocumentTextFocusSchema
>;

/** A tap's answer: its focus read, and the hints of the field it found, if any. */
export const browserTapTextFocusSchema = lazySchema(() =>
  browserDocumentTextFocusSchema
    .extend({ field: browserFieldHintsSchema.nullable() })
    .strict(),
);

export type BrowserTapTextFocus = z.infer<typeof browserTapTextFocusSchema>;

export const browserDocumentScopeSchema = lazySchema(() =>
  browserDocumentTextFocusSchema
    .extend({ targetToken: z.string().min(1).max(256).nullable() })
    .strict(),
);

// Only the isolated-world authority path can set the pin. Page code can
// dispatch an end on that same target, which is allowed to retire the mark.
export const BROWSER_DOCUMENT_OBSERVER_SOURCE = `(() => {
  if (window !== window.top) return;
  if ("traycerReadDocumentTextFocus" in globalThis) {
    globalThis.traycerReadDocumentTextFocus(true);
    return;
  }
  const newToken = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
  const documentToken = newToken();
  let revision = 0;
  let reportedTargetToken;
  let editable;
  let lastNonEditableRevision = null;
  const focusWatchers = new Map();
  let focusTarget = null;
  let targetToken = null;
  let pin = null;
  const { activeEditable, readTextFocus, canResume, observesEnd } = ${MARKED_COMPOSITION_WATCH_POLICY_SOURCE};
  const onFocusIn = () => reportScope(false);
  // Removing the focused field, or making it read-only or disabled, fires no
  // focus event.
  const fieldChanges = new MutationObserver(onFocusIn);
  const onFocusOut = (event) => {
    if (event.composedPath()[0] === focusTarget) {
      focusTarget = null;
      targetToken = null;
    }
    if (!event.relatedTarget) queueMicrotask(onFocusIn);
  };
  const reportScope = (force) => {
    const target = activeEditable();
    if (target !== focusTarget) {
      focusTarget = target;
      targetToken = target === null ? null : newToken();
    }
    const focus = readTextFocus();
    const retained = new Set([...focus.roots, ...focus.frames]);
    for (const [target, watcher] of focusWatchers) {
      if (retained.has(target)) continue;
      watcher.abort();
      focusWatchers.delete(target);
    }
    const watch = (target, events) => {
      if (focusWatchers.has(target)) return;
      const watcher = new AbortController();
      const options = { capture: true, signal: watcher.signal };
      for (const [type, listener] of events) target.addEventListener(type, listener, options);
      focusWatchers.set(target, watcher);
    };
    for (const root of focus.roots) watch(root, [["focusin", onFocusIn], ["focusout", onFocusOut]]);
    for (const frame of focus.frames) watch(frame, [["load", onFocusIn]]);
    fieldChanges.disconnect();
    if (focus.editable) {
      // A frame's window watches its document; a shadow root watches itself.
      // Subtree attributes include an ancestor's disabled or contenteditable.
      for (const root of [window, ...focus.roots]) {
        fieldChanges.observe(root.document ?? root, {
          childList: true,
          subtree: true,
          attributeFilter: ["readonly", "disabled", "contenteditable", "type"],
        });
      }
    }
    if (targetToken !== reportedTargetToken || focus.editable !== editable) {
      reportedTargetToken = targetToken;
      revision += 1;
      if (editable === true && !focus.editable) lastNonEditableRevision = revision;
      editable = focus.editable;
      force = true;
    }
    const state = { documentToken, editable, revision, lastNonEditableRevision };
    if (force) {
      globalThis.${BROWSER_DOCUMENT_SCOPE_BINDING}(JSON.stringify({ ...state, targetToken }));
    }
    return state;
  };
  Object.defineProperty(globalThis, "traycerReadDocumentTextFocus", {
    value: reportScope,
  });
  Object.defineProperty(globalThis, "traycerObserveMarkedComposition", {
    value(identity, action) {
      if (identity.documentToken !== documentToken) return false;
      if (action === "pin") {
        const target = activeEditable();
        if (!target || target !== focusTarget || identity.targetToken !== targetToken) return false;
        pin = { target, identity, paused: false };
        return true;
      }
      if (pin === null || pin.identity.targetToken !== identity.targetToken ||
          pin.identity.armEpoch !== identity.armEpoch ||
          pin.identity.compositionId !== identity.compositionId) return false;
      if (action === "pause") {
        pin.paused = true;
        return true;
      }
      if (action !== "resume" || !canResume(pin.target)) return false;
      pin.paused = false;
      return true;
    },
  });
  document.addEventListener("compositionend", (event) => {
    if (pin === null || !observesEnd(pin.target, pin.paused, event)) return;
    const identity = pin.identity;
    pin = null;
    globalThis.${BROWSER_DOCUMENT_MARKED_END_BINDING}(JSON.stringify(identity));
  }, true);
  window.addEventListener("focusin", onFocusIn, true);
  window.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("focus", onFocusIn, true);
  reportScope(false);
})();`;
