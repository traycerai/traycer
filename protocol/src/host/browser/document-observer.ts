import { z } from "zod";
import { MARKED_COMPOSITION_WATCH_POLICY_SOURCE } from "./cdp-dispatch";

export const BROWSER_DOCUMENT_OBSERVER_WORLD = "traycerMarkedComposition";
export const BROWSER_DOCUMENT_SCOPE_BINDING = "traycerMarkedCompositionScope";
export const BROWSER_DOCUMENT_MARKED_END_BINDING =
  "traycerMarkedCompositionEnded";
export const READ_DOCUMENT_TEXT_FOCUS =
  "globalThis.traycerReadDocumentTextFocus?.()";

export const browserDocumentTextFocusSchema = z
  .object({
    documentToken: z.string().min(1).max(256),
    editable: z.boolean(),
    revision: z.number().int().nonnegative(),
  })
  .strict();

export type BrowserDocumentTextFocus = z.infer<
  typeof browserDocumentTextFocusSchema
>;

export const browserDocumentScopeSchema = browserDocumentTextFocusSchema
  .omit({ editable: true })
  .extend({ targetToken: z.string().min(1).max(256).nullable() })
  .strict();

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
  let focusTarget = null;
  let targetToken = null;
  let pin = null;
  const { activeEditable, canResume, observesEnd } = ${MARKED_COMPOSITION_WATCH_POLICY_SOURCE};
  const reportScope = (force) => {
    const target = activeEditable();
    if (target !== focusTarget) {
      focusTarget = target;
      targetToken = target === null ? null : newToken();
    }
    if (targetToken !== reportedTargetToken) {
      reportedTargetToken = targetToken;
      revision += 1;
      force = true;
    }
    if (force) {
      globalThis.${BROWSER_DOCUMENT_SCOPE_BINDING}(JSON.stringify({ documentToken, targetToken, revision }));
    }
    return { documentToken, editable: targetToken !== null, revision };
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
  window.addEventListener("focusin", () => reportScope(), true);
  window.addEventListener("focusout", (event) => {
    if (event.composedPath()[0] === focusTarget) {
      focusTarget = null;
      targetToken = null;
    }
    queueMicrotask(reportScope);
  }, true);
  reportScope();
})();`;
