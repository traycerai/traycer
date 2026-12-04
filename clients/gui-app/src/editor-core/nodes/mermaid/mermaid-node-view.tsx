import { EditorOverlayPortal } from "../../editor-overlay-portal";
import {
  observeEditorOverlay,
  readEditorOverlayAnchor,
} from "../../editor-overlay-scope";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { NodeSelection, type Selection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { ExternalChange, type EditorView } from "@uiw/react-codemirror";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";
import {
  notifyEditorChildChange,
  notifyEditorInputSettled,
  registerEditorChildHandoff,
  registerEditorInputDrain,
} from "@/editor-core/editor-input-drain";
import { carrySelection } from "@/editor-core/carry-selection";
import { observeArtifactEditorEditable } from "@/editor-core/editor-editability";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { appLogger, describeLogErrorSummary } from "@/lib/logger";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { trustedMarkupToReactNodes } from "@/lib/trusted-markup";
import { BlockErrorBoundary } from "../shared/block-error-boundary";
import { MermaidBlockToolbar } from "./mermaid-block-toolbar";
import { MermaidExpandButton } from "./mermaid-expand-button";
import { MermaidFullscreenDialog } from "./mermaid-fullscreen-dialog";
import {
  deriveMermaidAriaLabel,
  deriveMermaidErrorMessage,
  ensureMermaidReady,
  parseMermaid,
  renderMermaidSvg,
  subscribeMermaidTheme,
} from "./mermaid-service";
import { useMermaidPngDownload } from "./use-mermaid-png-download";

/**
 * Code editor is loaded on first open - CodeMirror adds ~150 kB gzip so
 * holding it off the initial artifact render keeps the first paint fast.
 */
const MermaidCodeEditor = lazy(() =>
  import("./mermaid-code-editor").then((mod) => ({
    default: mod.MermaidCodeEditor,
  })),
);

const RENDER_DEBOUNCE_MS = 500;
const ATTR_DEBOUNCE_MS = 300;
const EMPTY_PLACEHOLDER = "graph TD\n  A --> B";

function successorDiagram(
  doc: ProseMirrorNode,
  mapped: Selection,
  previousCode: string,
): ProseMirrorNode | null {
  const candidates: ProseMirrorNode[] = [];
  doc.descendants((node) => {
    if (node.type.name === "mermaidBlock") candidates.push(node);
  });
  const exact = candidates.filter((node) => node.attrs.code === previousCode);
  if (exact.length === 1) return exact[0] ?? null;
  if (
    mapped instanceof NodeSelection &&
    mapped.node.type.name === "mermaidBlock"
  )
    return mapped.node;
  if (candidates.length === 1) return candidates[0] ?? null;
  return null;
}

function mapSourcePosition(
  before: string,
  after: string,
  position: number,
): number {
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix] === after[prefix]
  )
    prefix += 1;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix += 1;
  if (position <= prefix) return position;
  if (position >= before.length - suffix)
    return position + after.length - before.length;
  return prefix + Math.min(position - prefix, after.length - prefix - suffix);
}

interface RenderState {
  readonly status: "idle" | "pending" | "ready" | "error";
  readonly svg: string;
  readonly error: string;
}

function diagramDisplayCode(
  editing: boolean,
  pending: boolean,
  draft: string,
  raw: string,
): string {
  return editing && pending ? draft : raw;
}

export function MermaidNodeView(props: NodeViewProps) {
  const { node, updateAttributes, selected, editor, getPos } = props;
  const rawCode = (node.attrs as { code?: string }).code ?? "";
  const emptyCode = rawCode.trim().length === 0;

  const subscribeEditable = useCallback(
    (notify: () => void) => observeArtifactEditorEditable(editor, notify),
    [editor],
  );
  const editable = useSyncExternalStore(
    subscribeEditable,
    () => editor.isEditable,
    () => false,
  );

  // Auto-open the editor when the node mounts empty - promoted from a
  // bare ` ```mermaid ``` ` fence the user clearly wants to author. The
  // lazy initializer runs exactly once at mount so no effect-driven
  // setState is needed.
  const [editing, setEditing] = useState<boolean>(() => editable && emptyCode);
  // Draft seeds from the current code (or the placeholder for the
  // auto-open case) and is pushed to the Yjs attr on a debounce.
  const [draft, setDraft] = useState<string>(() =>
    editable && emptyCode ? EMPTY_PLACEHOLDER : rawCode,
  );
  const [pendingDraft, setPendingDraft] = useState(() => editable && emptyCode);
  const [render, setRender] = useState<RenderState>({
    status: "idle",
    svg: "",
    error: "",
  });
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  useEffect(
    () => observeEditorOverlay(editor, () => () => setFullscreenOpen(false)),
    [editor],
  );
  const openFullscreen = () =>
    readEditorOverlayAnchor(editor, () => setFullscreenOpen(true));

  const activeCode = diagramDisplayCode(editing, pendingDraft, draft, rawCode);

  const draftRef = useRef(draft);
  const sourceRef = useRef<EditorView | null>(null);
  const resetSourceHistoryRef = useRef<(() => void) | null>(null);
  const setSourceView = useCallback(
    (view: EditorView | null, resetHistory: (() => void) | null) => {
      sourceRef.current = view;
      resetSourceHistoryRef.current = resetHistory ?? null;
    },
    [],
  );
  const draftEdited = useRef(false);
  const pendingDraftRef = useRef(pendingDraft);
  const onSourceUpdate = useCallback(
    () => notifyEditorChildChange(editor),
    [editor],
  );
  const handleDraftChange = useCallback(
    (code: string) => {
      if (!editor.isEditable) return;
      draftEdited.current = true;
      draftRef.current = code;
      pendingDraftRef.current = true;
      setPendingDraft(true);
      setDraft(code);
    },
    [editor],
  );
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const commitDraft = useCallback(
    (code: string) => {
      if (!editor.isEditable) return;
      if (draftEdited.current || code !== EMPTY_PLACEHOLDER) {
        updateAttributes({ code });
      } else {
        editor.commands.command(({ tr }) => {
          const pos = getPos();
          if (typeof pos !== "number") return false;
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, code });
          tr.setMeta(AUTOMATIC_BODY_EDIT_META, true);
          return true;
        });
      }
      const pos = getPos();
      if (
        typeof pos === "number" &&
        editor.state.doc.nodeAt(pos)?.attrs.code === code &&
        draftRef.current === code
      ) {
        pendingDraftRef.current = false;
        setPendingDraft(false);
        notifyEditorInputSettled(editor);
      }
    },
    [editor, getPos, node.attrs, updateAttributes],
  );

  useLayoutEffect(
    () =>
      registerEditorInputDrain(editor, () => {
        if (!editing) return true;
        const source = sourceRef.current;
        if (source?.composing || source?.compositionStarted) return false;
        if (!pendingDraftRef.current) return true;
        const pos = getPos();
        if (typeof pos !== "number") return false;
        const current = editor.state.doc.nodeAt(pos);
        if (current === null || current.type.name !== "mermaidBlock")
          return false;
        if (current.attrs.code !== draftRef.current) {
          commitDraft(draftRef.current);
        } else {
          pendingDraftRef.current = false;
          setPendingDraft(false);
        }
        return editor.state.doc.nodeAt(pos)?.attrs.code === draftRef.current;
      }),
    [commitDraft, editing, editor, getPos],
  );

  useLayoutEffect(() => {
    const ref = sourceRef;
    return registerEditorChildHandoff(editor, (nextDoc) => {
      const source = ref.current;
      if (!editing || source === null) return () => {};
      const pos = getPos();
      if (typeof pos !== "number") return null;
      const mapped = carrySelection(
        NodeSelection.create(editor.state.doc, pos),
        editor.state.doc,
        nextDoc,
      );
      const before = source.state.doc.toString();
      const successor = successorDiagram(nextDoc, mapped, before);
      if (successor === null) return null;
      const code: unknown = successor.attrs.code;
      if (typeof code !== "string") return null;
      const current = source.state.selection.main;
      const anchor = mapSourcePosition(before, code, current.anchor);
      const head = mapSourcePosition(before, code, current.head);
      return () => {
        if (ref.current !== source || !source.dom.isConnected) return;
        if (before !== code)
          source.dispatch({
            changes: { from: 0, to: before.length, insert: code },
            selection: { anchor, head },
            annotations: ExternalChange.of(true),
          });
        const resetHistory = resetSourceHistoryRef.current;
        if (resetHistory === null)
          throw new Error("Diagram source history is unavailable");
        resetHistory();
      };
    });
  }, [editing, editor, getPos]);

  // Debounced attribute commit - writes flow to Yjs at most every 300ms.
  const attrTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!editing || !editable || !pendingDraft) return;
    if (draft === rawCode) return;
    if (attrTimerRef.current !== null)
      window.clearTimeout(attrTimerRef.current);
    attrTimerRef.current = window.setTimeout(() => {
      attrTimerRef.current = null;
      commitDraft(draftRef.current);
    }, ATTR_DEBOUNCE_MS);
    return () => {
      if (attrTimerRef.current !== null) {
        window.clearTimeout(attrTimerRef.current);
        attrTimerRef.current = null;
      }
    };
  }, [draft, editing, editable, pendingDraft, rawCode, commitDraft]);

  // Debounced render - avoids reparsing on every keystroke.
  const renderTimerRef = useRef<number | null>(null);
  const renderTokenRef = useRef(0);

  const triggerRender = useCallback((code: string) => {
    const token = (renderTokenRef.current += 1);
    if (code.trim().length === 0) {
      setRender({ status: "idle", svg: "", error: "" });
      return;
    }
    setRender((prev) => ({ ...prev, status: "pending" }));
    void (async (): Promise<void> => {
      try {
        await parseMermaid(code);
        if (token === renderTokenRef.current) {
          const { svg } = await renderMermaidSvg(code);
          if (token === renderTokenRef.current) {
            setRender({ status: "ready", svg, error: "" });
          }
        }
      } catch (err) {
        if (token !== renderTokenRef.current) return;
        const message = deriveMermaidErrorMessage(err);
        setRender({ status: "error", svg: "", error: message });
      }
    })();
  }, []);

  useEffect(() => {
    if (renderTimerRef.current !== null) {
      window.clearTimeout(renderTimerRef.current);
    }
    renderTimerRef.current = window.setTimeout(() => {
      renderTimerRef.current = null;
      triggerRender(activeCode);
    }, RENDER_DEBOUNCE_MS);
    return () => {
      if (renderTimerRef.current !== null) {
        window.clearTimeout(renderTimerRef.current);
        renderTimerRef.current = null;
      }
    };
  }, [activeCode, triggerRender]);

  // Re-render when mermaid theme flips (dark mode toggle).
  useEffect(() => {
    const unsubscribe = subscribeMermaidTheme(() => {
      triggerRender(activeCode);
    });
    return unsubscribe;
  }, [activeCode, triggerRender]);

  // Prime mermaid load so the first render is snappier. Don't block on it.
  // Nothing holds this promise until the debounced render, so a chunk that
  // fails to load is logged here, and the render shows the failure in the block.
  useEffect(() => {
    void ensureMermaidReady().catch((error: unknown) => {
      appLogger.warn("[mermaid] preload failed", {
        error: describeLogErrorSummary(error),
      });
    });
  }, []);

  const handleCopy = useCallback(() => {
    if (typeof navigator === "undefined") return;
    void navigator.clipboard.writeText(activeCode).then(() => {
      toast.success("Mermaid source copied");
    });
  }, [activeCode]);

  const { downloadMermaidPng, shareMermaidPng, isDownloading } =
    useMermaidPngDownload({
      svg: render.svg,
      enabled: render.status === "ready",
    });

  const handleToggleEdit = useCallback(() => {
    if (editing) {
      // Flush any pending debounce on close.
      if (attrTimerRef.current !== null) {
        clearTimeout(attrTimerRef.current);
        attrTimerRef.current = null;
      }
      if (pendingDraftRef.current && draftRef.current !== rawCode) {
        commitDraft(draftRef.current);
      }
      setEditing(false);
      return;
    }
    // Opening - seed draft from current code (empty case handled above).
    draftEdited.current = false;
    pendingDraftRef.current = rawCode.length === 0;
    setPendingDraft(rawCode.length === 0);
    setDraft(rawCode.length > 0 ? rawCode : EMPTY_PLACEHOLDER);
    setEditing(true);
  }, [rawCode, commitDraft, editing]);

  const ariaLabel = useMemo(
    () => deriveMermaidAriaLabel(activeCode),
    [activeCode],
  );
  const renderedSvg = useMemo(
    () =>
      render.status === "ready"
        ? trustedMarkupToReactNodes(render.svg, "svg")
        : null,
    [render.status, render.svg],
  );

  return (
    <NodeViewWrapper
      className={cn("tc-node-mermaid", selected && "is-selected")}
      data-editing={editing ? "true" : "false"}
    >
      <BlockErrorBoundary title="Mermaid block crashed" onCopy={handleCopy}>
        <EditorOverlayPortal editor={editor}>
          <MermaidBlockToolbar
            editing={editing}
            editable={editable}
            onToggleEdit={handleToggleEdit}
            onCopyCode={handleCopy}
            onDownloadPng={downloadMermaidPng}
            onSharePng={shareMermaidPng}
            downloadDisabled={render.status !== "ready" || isDownloading}
          />
        </EditorOverlayPortal>

        <figure
          className="tc-node-mermaid__preview m-0"
          role={render.status === "pending" ? "img" : undefined}
          aria-label={render.status === "pending" ? ariaLabel : undefined}
        >
          {render.status === "pending" && (
            <div className="tc-node-block__skeleton" aria-hidden="true">
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            </div>
          )}
          {render.status === "ready" && (
            <MermaidExpandButton
              ariaLabel={ariaLabel}
              onExpand={openFullscreen}
            >
              {renderedSvg}
            </MermaidExpandButton>
          )}
          {render.status === "error" && (
            <div className="tc-node-block__error" role="alert">
              <div className="tc-node-block__error-title">
                Mermaid parse error
              </div>
              <div className="tc-node-block__error-detail">{render.error}</div>
              <ReportIssueAction
                context={createReportIssueContext({
                  title: "Mermaid parse error",
                  message: null,
                  code: null,
                  source: "Artifact editor",
                })}
                presentation="icon"
                className={undefined}
              />
            </div>
          )}
          {render.status === "idle" && rawCode.trim().length === 0 && (
            <div className="tc-node-block__empty">Empty mermaid block</div>
          )}
        </figure>

        <EditorOverlayPortal editor={editor}>
          <MermaidFullscreenDialog
            open={fullscreenOpen}
            onOpenChange={setFullscreenOpen}
            svg={render.svg}
            code={activeCode}
            title={ariaLabel}
            onCopyCode={handleCopy}
            onDownloadPng={downloadMermaidPng}
            onSharePng={shareMermaidPng}
            downloadDisabled={render.status !== "ready" || isDownloading}
          />
        </EditorOverlayPortal>

        {editing && editable ? (
          <div className="tc-node-mermaid__editor">
            <Suspense
              fallback={
                <div className="tc-node-block__skeleton" aria-hidden="true">
                  <AgentSpinningDots
                    className={undefined}
                    testId={undefined}
                    variant={undefined}
                  />
                </div>
              }
            >
              <MermaidCodeEditor
                onSourceView={setSourceView}
                onSourceUpdate={onSourceUpdate}
                value={activeCode}
                onChange={handleDraftChange}
                onCommit={handleToggleEdit}
                onCancel={handleToggleEdit}
                focusOnMount
                placeholder={EMPTY_PLACEHOLDER}
              />
            </Suspense>
          </div>
        ) : null}
      </BlockErrorBoundary>
    </NodeViewWrapper>
  );
}
