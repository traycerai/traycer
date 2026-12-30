import type { Editor } from "@tiptap/react";
import { isWebApp } from "@/lib/mobile-app";

const mounted = new Set<Editor>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * Puts a message box under the "leave this page?" question for as long as it
 * is mounted. Only a browser tab asks it, so elsewhere this does nothing.
 */
export function trackUnsentComposer(editor: Editor): () => void {
  if (!isWebApp()) return () => undefined;
  const onTransaction = ({
    transaction,
  }: {
    readonly transaction: { readonly docChanged: boolean };
  }): void => {
    if (transaction.docChanged) notify();
  };
  mounted.add(editor);
  editor.on("transaction", onTransaction);
  notify();
  return () => {
    editor.off("transaction", onTransaction);
    mounted.delete(editor);
    notify();
  };
}

/**
 * Whether a mounted message box holds text or an attachment. It asks the
 * editor's document, where an attachment is a node and the grey hint is not.
 */
export function hasUnsentComposer(): boolean {
  for (const editor of mounted) {
    if (!editor.isDestroyed && !editor.isEmpty) return true;
  }
  return false;
}

export function subscribeUnsentComposers(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
