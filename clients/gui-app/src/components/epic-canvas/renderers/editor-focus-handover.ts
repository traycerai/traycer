import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { carrySelection } from "@/editor-core/carry-selection";
import { observeMountedEditorView } from "@/editor-core/observe-mounted-editor-view";
import { readEditorSelection } from "@/editor-core/read-editor-selection";
import type { NativeScrollHandover } from "@/hooks/scroll/use-native-div-scroll-restoration";

export interface EditorFocusHandover {
  readonly scroll: NativeScrollHandover;
  readonly observe: (editor: Editor, available: () => boolean) => () => void;
  readonly capture: (editor: Editor) => void;
  readonly restore: (editor: Editor) => void;
}

interface Binding {
  readonly editor: Editor;
  readonly view: EditorView;
  readonly available: () => boolean;
}

interface FocusOwner {
  readonly tile: string;
  readonly document: Document;
  binding: Binding | null;
  doc: ProseMirrorNode;
  selection: Selection;
  /** The state `capture()` read the selection at, while that read is current. */
  capturedAt: EditorState | null;
}

export interface EditorFocusScope {
  readonly clear: () => void;
  readonly forTile: (tile: string) => EditorFocusHandover;
}

const SCROLL_KEYS = /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End| )$/;

function watchScrollInput(document: Document): AbortController {
  const input = new AbortController();
  const interrupt = (event: Event): void => {
    if (event instanceof KeyboardEvent && !SCROLL_KEYS.test(event.key)) return;
    input.abort();
  };
  // A native scroll event can also be a layout clamp during teardown.
  for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
    document.addEventListener(type, interrupt, {
      signal: input.signal,
      capture: true,
      passive: true,
    });
  }
  return input;
}

/** The focused document can outlive any of its editor views. */
export function createEditorFocusScope(): EditorFocusScope {
  let owner: FocusOwner | null = null;
  let observer: MutationObserver | null = null;

  // The shell outlives the canvas. Input can arrive before the new scroller
  // mounts or after it regains focus but before its first usable layout.
  let pendingScroll: {
    readonly tile: string;
    readonly input: AbortController;
  } | null = null;

  function finishScroll(): void {
    pendingScroll?.input.abort();
    pendingScroll = null;
  }

  function clear(): void {
    const document = owner?.document;
    owner = null;
    observer?.disconnect();
    observer = null;
    document?.removeEventListener("focusin", onFocusIn, true);
    document?.removeEventListener("pointerdown", onPointer, true);
    document?.removeEventListener("click", onPointer, true);
    document?.defaultView?.removeEventListener("blur", clear);
  }

  function onFocusIn(event: FocusEvent): void {
    const target = event.composedPath()[0];
    if (target !== owner?.binding?.view.dom && target !== owner?.document.body)
      clear();
  }

  function onPointer(event: MouseEvent): void {
    const dom = owner?.binding?.view.dom;
    if (dom === undefined || !event.composedPath().includes(dom)) clear();
  }

  function restore(): void {
    if (owner === null || owner.binding === null) return;
    const { binding, doc, selection, document } = owner;
    const { view } = binding;
    if (view.isDestroyed || !view.dom.isConnected) return;
    const active = view.root.activeElement;
    if (active === view.dom) return;
    if (active !== null && active !== document.body) {
      clear();
      return;
    }
    if (!binding.available() || !view.editable || view.dom.closest("[inert]"))
      return;
    const { state } = view;
    const carried = carrySelection(selection, doc, state.doc);
    if (!carried.eq(state.selection))
      view.dispatch(state.tr.setSelection(carried));
    view.focus();
  }

  function remember(tile: string, binding: Binding): void {
    const { view } = binding;
    const document = view.dom.ownerDocument;
    if (!document.hasFocus()) return;
    if (owner?.tile !== tile) {
      clear();
      owner = {
        tile,
        document,
        binding,
        doc: view.state.doc,
        selection: readEditorSelection(view),
        capturedAt: null,
      };
      document.addEventListener("focusin", onFocusIn, true);
      document.addEventListener("pointerdown", onPointer, true);
      document.addEventListener("click", onPointer, true);
      document.defaultView?.addEventListener("blur", clear);
      observer = new MutationObserver((records) => {
        const dom = owner?.binding?.view.dom;
        if (dom === undefined || dom === document.activeElement) return;
        if (
          records.some((record) => {
            if (record.type === "childList")
              return Array.from(record.addedNodes).some((node) =>
                node.contains(dom),
              );
            if (record.attributeName === "contenteditable")
              return record.target === dom;
            return record.target !== dom && record.target.contains(dom);
          })
        )
          restore();
      });
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [
          "contenteditable",
          "inert",
          "hidden",
          "class",
          "style",
        ],
      });
      return;
    }
    owner.binding = binding;
    owner.doc = view.state.doc;
    owner.selection = readEditorSelection(view);
    owner.capturedAt = null;
  }

  return {
    clear: () => {
      finishScroll();
      clear();
    },
    forTile: (tile: string): EditorFocusHandover => {
      let binding: Binding | null = null;
      return {
        scroll: {
          detach: () => {
            if (owner?.tile !== tile || pendingScroll?.tile === tile) return;
            finishScroll();
            pendingScroll = { tile, input: watchScrollInput(owner.document) };
          },
          cancelled: () =>
            pendingScroll?.tile === tile && pendingScroll.input.signal.aborted,
          finish: () => {
            if (pendingScroll?.tile === tile) finishScroll();
          },
        },
        observe: (editor, available) =>
          observeMountedEditorView(editor, (view) => {
            const attached = { editor, view, available };
            binding = attached;
            const { dom } = view;
            const onFocus = (event: FocusEvent): void => {
              if (event.target === dom) remember(tile, attached);
            };
            const onBlur = (event: FocusEvent): void => {
              if (event.target !== dom || owner?.binding !== attached) return;
              if (
                event.relatedTarget !== null &&
                event.relatedTarget !== owner.document.body
              ) {
                clear();
                return;
              }
              // A writer seal has already captured the range before making
              // the view read-only, which can reset its DOM selection.
              if (view.editable) {
                owner.doc = view.state.doc;
                owner.selection = readEditorSelection(view);
                owner.capturedAt = null;
              }
              const blurred = owner;
              // Wait for this DOM operation to finish before focusing a view
              // that may be in the middle of being removed.
              queueMicrotask(() => {
                if (owner === blurred) restore();
              });
            };
            dom.addEventListener("focusin", onFocus);
            dom.addEventListener("focusout", onBlur);
            if (view.root.activeElement === dom) remember(tile, attached);
            else if (owner?.tile === tile) {
              owner.binding = attached;
              restore();
            }
            return () => {
              // The view is already destroyed here, but its state still holds
              // the caret as of its last edit; the scope may be remounted
              // against a body that has moved on since focus. A capture() of
              // this same state may have read a browser range that is ahead
              // of it, so that one stands.
              if (
                owner?.binding === attached &&
                view.editable &&
                owner.capturedAt !== view.state
              ) {
                owner.doc = view.state.doc;
                owner.selection = view.isDestroyed
                  ? view.state.selection
                  : readEditorSelection(view);
                owner.capturedAt = null;
              }
              dom.removeEventListener("focusin", onFocus);
              dom.removeEventListener("focusout", onBlur);
              if (binding === attached) binding = null;
              if (owner?.binding === attached) owner.binding = null;
            };
          }),
        capture: (editor) => {
          if (
            binding?.editor === editor &&
            owner?.binding === binding &&
            !binding.view.isDestroyed &&
            binding.view.editable &&
            binding.view.root.activeElement === binding.view.dom
          ) {
            owner.doc = binding.view.state.doc;
            owner.selection = readEditorSelection(binding.view);
            owner.capturedAt = binding.view.state;
          }
        },
        restore: (editor) => {
          if (binding?.editor === editor && owner?.binding === binding)
            restore();
        },
      };
    },
  };
}
