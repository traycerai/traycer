import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror, {
  type ReactCodeMirrorRef,
  basicSetup,
  EditorView,
  ExternalChange,
  keymap,
} from "@uiw/react-codemirror";
import { Compartment, EditorSelection, Prec } from "@codemirror/state";
import { useCodeMirrorTheme } from "@/editor-core/use-code-mirror-theme";
import { mermaidStreamLanguage } from "./mermaid-simple-mode";

const sourceSetup = new Compartment();
const sourceSetupOptions = {
  lineNumbers: false,
  foldGutter: false,
  highlightActiveLine: false,
  highlightActiveLineGutter: false,
  autocompletion: false,
  indentOnInput: false,
};
const sourceSetupExtensions = basicSetup(sourceSetupOptions);
const setupWithoutHistory = basicSetup({
  ...sourceSetupOptions,
  history: false,
});

export interface MermaidSource {
  readonly view: EditorView;
  readonly hasDeferredKey: () => boolean;
  readonly flushInput: () => void;
  readonly rebase: (code: string) => void;
}

function hasSourceObserver(view: EditorView): view is EditorView & {
  observer: { forceFlush: () => void; delayedAndroidKey: unknown };
} {
  const observer: unknown = "observer" in view ? view.observer : null;
  return (
    typeof observer === "object" &&
    observer !== null &&
    "delayedAndroidKey" in observer &&
    "forceFlush" in observer &&
    typeof observer.forceFlush === "function"
  );
}

function sourceHandle(view: EditorView): MermaidSource {
  if (!hasSourceObserver(view))
    throw new Error("Cannot flush Mermaid source input");
  return {
    view,
    hasDeferredKey: () => view.observer.delayedAndroidKey !== null,
    flushInput: () => {
      // A native keystroke may still be queued in CodeMirror's DOM observer.
      // Read it before deciding whether this source is clean.
      view.observer.forceFlush();
    },
    rebase: (code) => {
      const state = view.state;
      if (code === state.doc.toString()) return;
      // Keep the mounted view and its selections. Undo on the rebased
      // document begins at the installed source.
      const cut = state.update({
        effects: sourceSetup.reconfigure(setupWithoutHistory),
        changes: { from: 0, to: state.doc.length, insert: code },
        selection: EditorSelection.create(
          state.selection.ranges.map((range) =>
            EditorSelection.range(
              Math.min(range.anchor, code.length),
              Math.min(range.head, code.length),
            ),
          ),
          state.selection.mainIndex,
        ),
        annotations: ExternalChange.of(true),
      });
      view.dispatch([
        cut,
        cut.state.update({
          effects: sourceSetup.reconfigure(sourceSetupExtensions),
        }),
      ]);
    },
  };
}

export interface MermaidCodeEditorProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
  /**
   * When `true`, the editor grabs focus on mount. We do this imperatively
   * via a `ref` + `requestAnimationFrame` rather than CodeMirror's
   * `autoFocus` prop so we don't trip the `jsx-a11y/no-autofocus` rule -
   * the effect still runs on mount, but the intent is deliberate (the
   * user opened the edit panel themselves).
   */
  readonly focusOnMount: boolean;
  readonly placeholder: string;
  readonly onSourceView: (source: MermaidSource | null) => void;
  readonly onSourceUpdate: () => void;
}

/**
 * CodeMirror-backed editor for the Mermaid source. Kept deliberately small -
 * no gutter, no line numbers, no folding. The focus here is a keymap that
 * mirrors the reference Traycer views behaviour:
 *
 *   - `Mod-Enter` commits and closes the panel.
 *   - `Escape`    closes without requiring an additional save step (the
 *                 live `onChange` has already pushed the latest text).
 *   - `Tab`       inserts two spaces; indent is significant in a few
 *                 mermaid dialects (`classDiagram` body, `subgraph`).
 *   - `Mod-z` / `Mod-Shift-z` fall through to CodeMirror's local history,
 *                 which is correct: the enclosing Yjs undo manager owns
 *                 the artifact's history, but while the panel is open the
 *                 user wants source-level undo, not a full code-block
 *                 revert.
 *
 * The parent owns the `value`; we forward every change via `onChange` so
 * the Tiptap node attr stays authoritative.
 */
export function MermaidCodeEditor(props: MermaidCodeEditorProps) {
  const { value, onChange, onCommit, onCancel, focusOnMount, placeholder } =
    props;

  const ref = useRef<ReactCodeMirrorRef>(null);
  const { onSourceView } = props;
  const onCreateEditor = useCallback(
    (view: EditorView) => {
      onSourceView(sourceHandle(view));
    },
    [onSourceView],
  );
  useEffect(() => () => onSourceView(null), [onSourceView]);
  // The mounted view receives successor changes synchronously at install.
  const [initialValue] = useState(value);
  const cmTheme = useCodeMirrorTheme();

  // Imperative focus on mount. Tied to a `ref` - the CodeMirror view is
  // attached in the first render pass but `.view` is only populated after
  // the mount commit, so we jump to the next frame.
  useEffect(() => {
    if (!focusOnMount) return;
    const raf = window.requestAnimationFrame(() => {
      ref.current?.view?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusOnMount]);

  const updateCode = useCallback(
    (next: string) => {
      onChange(next);
    },
    [onChange],
  );

  // Precedence-high keymap so our bindings win over CodeMirror defaults.
  const extensions = useMemo(
    () => [
      sourceSetup.of(sourceSetupExtensions),
      mermaidStreamLanguage,
      EditorView.lineWrapping,
      Prec.high(
        keymap.of([
          {
            key: "Mod-Enter",
            preventDefault: true,
            run: () => {
              onCommit();
              return true;
            },
          },
          {
            key: "Escape",
            preventDefault: true,
            run: () => {
              onCancel();
              return true;
            },
          },
          {
            key: "Tab",
            preventDefault: true,
            run: (view) => {
              view.dispatch(view.state.replaceSelection("  "));
              return true;
            },
          },
        ]),
      ),
    ],
    [onCancel, onCommit],
  );

  return (
    <div className="tc-node-mermaid__codemirror">
      <CodeMirror
        ref={ref}
        onCreateEditor={onCreateEditor}
        onUpdate={props.onSourceUpdate}
        value={initialValue}
        height="100%"
        theme={cmTheme}
        placeholder={placeholder}
        basicSetup={false}
        extensions={extensions}
        onChange={updateCode}
      />
    </div>
  );
}
