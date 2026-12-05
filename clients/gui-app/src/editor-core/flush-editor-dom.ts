import type { EditorView } from "@tiptap/pm/view";

function hasDOMObserver(view: EditorView): view is EditorView & {
  domObserver: { forceFlush: () => void; flush: () => void };
} {
  if (!("domObserver" in view)) return false;
  const observer: unknown = view.domObserver;
  return (
    typeof observer === "object" &&
    observer !== null &&
    "forceFlush" in observer &&
    typeof observer.forceFlush === "function" &&
    "flush" in observer &&
    typeof observer.flush === "function"
  );
}

/** Read pending DOM mutations into the outgoing document before cutting its tail. */
export function flushEditorDOM(view: EditorView): boolean {
  if (!hasDOMObserver(view)) return false;
  view.domObserver.forceFlush();
  view.domObserver.flush();
  return true;
}
