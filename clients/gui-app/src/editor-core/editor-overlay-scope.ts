import type { Editor, EditorEvents } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { shallow } from "zustand/shallow";
import { observeEditorHandoff } from "./editor-handoff-events";
import {
  mountedEditorView,
  observeMountedEditorView,
} from "./observe-mounted-editor-view";

type OverlayEditorEvent = "selectionUpdate" | "transaction";
type OverlayEditorEventPayload = EditorEvents[OverlayEditorEvent];

interface EditorOverlayAttachment {
  readonly id: number;
  /** Reads the anchor only during the same connected attachment. */
  read<T>(readAnchor: (view: EditorView) => T): T | null;
  on(
    event: OverlayEditorEvent,
    listener: (payload: OverlayEditorEventPayload) => void,
  ): () => void;
  listen<Event extends string>(
    event: Event,
    listener: (
      payload: Event extends keyof HTMLElementEventMap
        ? HTMLElementEventMap[Event]
        : globalThis.Event,
    ) => void,
    options: boolean | AddEventListenerOptions | undefined,
  ): () => void;
}

interface EditorOverlayScope {
  readonly listeners: Set<() => void>;
  attachment: EditorOverlayAttachment | null;
  stop: (() => void) | null;
}

const scopes = new WeakMap<Editor, EditorOverlayScope>();
let nextAttachmentId = 0;

function connectedAncestors(dom: HTMLElement): Node[] {
  const ancestors: Node[] = [];
  for (let node: Node | null = dom; node !== null; node = node.parentNode) {
    ancestors.push(node);
  }
  return ancestors;
}

function observeAttachment(
  editor: Editor,
  view: EditorView,
  publish: (attachment: EditorOverlayAttachment | null) => void,
): () => void {
  const dom = view.dom;
  let retire: (() => void) | null = null;
  let ancestors: Node[] = [];

  function track(): void {
    observer.disconnect();
    retire?.();
    retire = null;
    ancestors = connectedAncestors(dom);
    if (!dom.isConnected) {
      // EditorContent may move a still-live view into a detached element
      // before it mounts that view into a new host.
      observer.observe(dom.ownerDocument, { childList: true, subtree: true });
      return;
    }
    for (const ancestor of ancestors.slice(1)) {
      observer.observe(ancestor, { childList: true });
    }

    let active = true;
    const attachment = createAttachment(
      editor,
      view,
      () =>
        active &&
        dom.isConnected &&
        ancestors.every(
          (node, index) => node.parentNode === (ancestors[index + 1] ?? null),
        ),
    );
    retire = () => {
      active = false;
      publish(null);
    };
    publish(attachment);
  }

  const observer = new MutationObserver((records) => {
    if (
      !dom.isConnected ||
      retire === null ||
      records.some((record) =>
        Array.from(record.removedNodes).some((node) =>
          ancestors.includes(node),
        ),
      )
    ) {
      track();
    }
  });
  track();
  return () => {
    observer.disconnect();
    retire?.();
  };
}

function createAttachment(
  editor: Editor,
  view: EditorView,
  isAttached: () => boolean,
): EditorOverlayAttachment {
  const current = (): boolean =>
    isAttached() && mountedEditorView(editor) === view;
  nextAttachmentId += 1;
  return {
    id: nextAttachmentId,
    read: (readAnchor) => (current() ? readAnchor(view) : null),
    on(event, listener) {
      const guarded: typeof listener = (payload) => {
        if (current()) listener(payload);
      };
      editor.on(event, guarded);
      return () => editor.off(event, guarded);
    },
    listen(event, listener, options) {
      const guarded: typeof listener = (payload) => {
        if (current()) listener(payload);
      };
      view.dom.addEventListener(event, guarded as EventListener, options);
      return () =>
        view.dom.removeEventListener(event, guarded as EventListener, options);
    },
  };
}

export function editorOverlayAttachment(
  editor: Editor | null,
): EditorOverlayAttachment | null {
  if (editor === null) return null;
  const attachment = scopes.get(editor)?.attachment ?? null;
  return attachment?.read(() => attachment) ?? null;
}

/** Entry point for editor actions and deferred overlay anchor reads. */
export function readEditorOverlayAnchor<T>(
  editor: Editor,
  readAnchor: (view: EditorView) => T,
): T | null {
  return editorOverlayAttachment(editor)?.read(readAnchor) ?? null;
}

export function subscribeEditorOverlay(
  editor: Editor | null,
  listener: () => void,
): () => void {
  if (editor === null) return () => {};
  const scope = scopes.get(editor) ?? {
    attachment: null,
    stop: null,
    listeners: new Set<() => void>(),
  };
  scopes.set(editor, scope);
  scope.listeners.add(listener);
  scope.stop ??= observeMountedEditorView(editor, (view) =>
    observeAttachment(editor, view, (attachment) => {
      if (scope.attachment === attachment) return;
      scope.attachment = attachment;
      for (const callback of scope.listeners) callback();
    }),
  );
  return () => {
    scope.listeners.delete(listener);
    if (scope.listeners.size !== 0) return;
    scope.stop?.();
    scopes.delete(editor);
  };
}

/** Install an overlay's events while attached and retire all open state on detach. */
export function observeEditorOverlay(
  editor: Editor,
  attach: (attachment: EditorOverlayAttachment) => () => void,
): () => void {
  let current: EditorOverlayAttachment | null = null;
  let retire: (() => void) | undefined;
  const sync = () => {
    const next = editorOverlayAttachment(editor);
    if (next === current) return;
    retire?.();
    current = next;
    retire = next === null ? undefined : attach(next);
  };
  const unsubscribe = subscribeEditorOverlay(editor, sync);
  sync();
  return () => {
    unsubscribe();
    retire?.();
  };
}

export function useEditorOverlayAttachment(editor: Editor | null) {
  const subscribe = useCallback(
    (notify: () => void) => subscribeEditorOverlay(editor, notify),
    [editor],
  );
  const getAttachment = useCallback(
    () => editorOverlayAttachment(editor),
    [editor],
  );
  return useSyncExternalStore(subscribe, getAttachment);
}

/** End overlay state each time its owning attachment goes away. */
export function onEditorOverlayDetach(editor: Editor, close: () => void) {
  let attachment: EditorOverlayAttachment | null = null;
  const unsubscribe = subscribeEditorOverlay(editor, () => {
    const next = editorOverlayAttachment(editor);
    if (attachment !== null && next !== attachment) {
      close();
    }
    attachment = next;
  });
  attachment ??= editorOverlayAttachment(editor);
  return unsubscribe;
}

/** Select state immediately on attach, then only when its editor changes. */
export function useEditorOverlayState<T>(
  editor: Editor,
  select: (input: { editor: Editor }) => T,
): T | null {
  const [selection, setSelection] = useState<T | null>(null);
  const refresh = useEffectEvent(() => {
    const next = select({ editor });
    setSelection((prior) => (shallow(prior, next) ? prior : next));
  });
  useLayoutEffect(
    () =>
      observeEditorOverlay(editor, (attachment) => {
        refresh();
        const stop = attachment.on("transaction", refresh);
        const stopHandoff = observeEditorHandoff(editor, (documents) => {
          if (documents?.failed !== true) refresh();
        });
        return () => {
          stop();
          stopHandoff();
          setSelection(null);
        };
      }),
    [editor],
  );
  return selection;
}
