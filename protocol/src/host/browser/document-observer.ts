import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { MARKED_COMPOSITION_WATCH_POLICY_SOURCE } from "./cdp-dispatch";

export const BROWSER_DOCUMENT_OBSERVER_WORLD = "traycerMarkedComposition";
export const BROWSER_DOCUMENT_SCOPE_BINDING = "traycerMarkedCompositionScope";
export const BROWSER_DOCUMENT_MARKED_END_BINDING =
  "traycerMarkedCompositionEnded";
export const READ_DOCUMENT_TEXT_FOCUS =
  "globalThis.traycerReadDocumentTextFocus?.()";
/**
 * One frame's step of a tap's read, evaluated in that frame's isolated world
 * without `returnByValue`: the frame element focus continues into, or whether
 * the focused element takes text.
 */
export const READ_FOCUS_STEP = `(${MARKED_COMPOSITION_WATCH_POLICY_SOURCE}).focusStep()`;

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
