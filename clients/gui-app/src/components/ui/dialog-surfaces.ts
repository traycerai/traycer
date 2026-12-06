import { useCallback, type RefCallback } from "react";

/**
 * Every overlay surface that can be an open dialog, while it is mounted: the
 * dialog, sheet, drawer and popover contents and the artifact expansion's
 * `<dialog>` register themselves here. Whoever asks whether a dialog is open
 * (the keyboard's barrier on every key, the find bar's owner on every change)
 * asks these few, never the whole document, so the answer costs the same
 * however much the document holds.
 */
const surfaces = new Set<Element>();
const listeners = new Set<() => void>();

/**
 * An open dialog: an open `role="dialog"`, or a NATIVE modal `<dialog>`, which
 * carries no `role` - the element's own semantics are the dialog
 * (`components/artifacts/artifact-expansion.tsx`). It is asked for by the same
 * `data-state` as the first, which is what excludes a surface that stays open
 * while collapsed so it can lay out in place; `:modal`, the browser's own
 * answer, is not in jsdom, where the barrier's regression has to run.
 */
const OPEN_DIALOG =
  '[role="dialog"][data-state="open"], dialog[data-state="open"]';

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * A surface opens and closes in place too (a kept-mounted content, the
 * expansion's `<dialog>`): its own `data-state` and `role` are watched, and
 * nothing else in the document.
 */
const attributeChanges =
  typeof MutationObserver === "undefined" ? null : new MutationObserver(notify);

/**
 * `contentRef`, with the surface it is given counted among the dialog
 * surfaces until React detaches it.
 */
export function useDialogSurfaceRef<T extends Element>(
  contentRef: RefCallback<T>,
): RefCallback<T> {
  return useCallback(
    (node: T | null) => {
      if (node === null) return contentRef(null);
      surfaces.add(node);
      attributeChanges?.observe(node, {
        attributes: true,
        attributeFilter: ["data-state", "role"],
      });
      notify();
      const release = contentRef(node);
      // With a cleanup returned, React detaches through it and never calls
      // the ref with null.
      return () => {
        surfaces.delete(node);
        notify();
        if (typeof release === "function") release();
        else contentRef(null);
      };
    },
    [contentRef],
  );
}

/** The registered surfaces that are open dialogs now. */
export function openDialogSurfaces(): Element[] {
  return [...surfaces].filter(
    (node) => node.isConnected && node.matches(OPEN_DIALOG),
  );
}

/** Calls `listener` whenever a surface mounts, unmounts, opens or closes. */
export function subscribeDialogSurfaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
