import { EditorOverlayPortal } from "../../editor-overlay-portal";
import {
  observeEditorOverlay,
  readEditorOverlayAnchor,
} from "../../editor-overlay-scope";
import {
  type ReactNode,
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
import type { Transaction } from "@tiptap/pm/state";
import { readCollaborationRebind } from "@/editor-core/artifact-collaboration-rebind";
import type { MermaidSource } from "./mermaid-code-editor";
import { AUTOMATIC_BODY_EDIT_META } from "@/editor-core/automatic-body-edit";
import {
  notifyEditorChildChange,
  notifyEditorInputSettled,
  registerEditorInputDrain,
} from "@/editor-core/editor-input-drain";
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

// Starting many saved previews together can stall input during opening.
// Share one start per frame, including across split panes.
const firstDraws = new Set<() => void>();
let firstDrawFrame: number | null = null;

function startNextDiagram(): void {
  const draw = firstDraws.values().next().value;
  if (!draw) return;
  firstDraws.delete(draw);
  firstDrawFrame =
    firstDraws.size > 0 ? window.requestAnimationFrame(startNextDiagram) : null;
  draw();
}

function scheduleDiagram(draw: () => void, saved: boolean): () => void {
  if (!saved) {
    const timer = window.setTimeout(draw, RENDER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }
  firstDraws.add(draw);
  firstDrawFrame ??= window.requestAnimationFrame(startNextDiagram);
  return () => {
    firstDraws.delete(draw);
    if (firstDraws.size === 0 && firstDrawFrame !== null) {
      window.cancelAnimationFrame(firstDrawFrame);
      firstDrawFrame = null;
    }
  };
}

interface RenderState {
  readonly code: string;
  readonly status: "idle" | "pending" | "ready" | "error";
  readonly svg: string;
  readonly error: string;
}

interface PendingAttributeCommit {
  readonly id: number;
  readonly run: () => void;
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
  const activeCode = editing ? draft : rawCode;

  const draftRef = useRef(draft);
  const attrTimerRef = useRef<PendingAttributeCommit | null>(null);
  const sourceRef = useRef<MermaidSource | null>(null);
  const setSourceView = useCallback((view: MermaidSource | null) => {
    sourceRef.current = view;
  }, []);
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
      const pos = getPos();
      const hasPendingChange =
        typeof pos !== "number" ||
        code !== editor.state.doc.nodeAt(pos)?.attrs.code;
      pendingDraftRef.current = hasPendingChange;
      setPendingDraft(hasPendingChange);
      setDraft(code);
      if (!hasPendingChange) notifyEditorInputSettled(editor);
    },
    [editor, getPos],
  );
  useLayoutEffect(() => {
    if (!editing) return;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!readCollaborationRebind(transaction)) return;
      const pos = getPos();
      const current =
        typeof pos === "number" ? editor.state.doc.nodeAt(pos) : null;
      if (current?.type.name !== "mermaidBlock") return;
      const source = sourceRef.current;
      source?.flushInput();
      if (pendingDraftRef.current) return;
      const code = String(current.attrs.code ?? "");
      draftRef.current = code;
      setDraft(code);
      source?.rebase(code);
    };
    return observeEditorOverlay(editor, (attachment) =>
      attachment.on("transaction", onTransaction),
    );
  }, [editing, editor, getPos]);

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

  useLayoutEffect(() => {
    let wakeFrame: number | undefined;
    const sourceInputReady = () => {
      const handle = sourceRef.current;
      // CodeMirror defers Android Enter/Backspace to its next frame. Even
      // a no-op key must wake a waiting handoff once that frame has run.
      if (handle?.hasDeferredKey()) {
        wakeFrame ??= window.requestAnimationFrame(() => {
          wakeFrame = undefined;
          notifyEditorInputSettled(editor);
        });
        return false;
      }
      const source = handle?.view;
      return !source?.composing && !source?.compositionStarted;
    };
    const unregister = registerEditorInputDrain(editor, () => {
      if (!editing) return true;
      if (!sourceInputReady()) return false;
      const pos = getPos();
      if (typeof pos !== "number") return false;
      const current = editor.state.doc.nodeAt(pos);
      if (current === null || current.type.name !== "mermaidBlock")
        return false;
      const timer = attrTimerRef.current;
      if (timer === null) {
        if (!pendingDraftRef.current) return true;
        if (current.attrs.code !== draftRef.current) return false;
        pendingDraftRef.current = false;
        setPendingDraft(false);
        notifyEditorInputSettled(editor);
        return true;
      }
      window.clearTimeout(timer.id);
      timer.run();
      const installed = editor.state.doc.nodeAt(pos);
      return (
        installed !== null &&
        installed.type.name === current.type.name &&
        installed.attrs.code === draftRef.current
      );
    });
    return () => {
      if (wakeFrame !== undefined) window.cancelAnimationFrame(wakeFrame);
      unregister();
    };
  }, [editing, editor, getPos]);

  // Debounced attribute commit - writes flow to Yjs at most every 300ms.
  useEffect(() => {
    if (!editing || !editable || !pendingDraft) return;
    if (draft === rawCode) return;
    if (attrTimerRef.current !== null)
      window.clearTimeout(attrTimerRef.current.id);
    let timer: PendingAttributeCommit | null = null;
    const run = () => {
      if (timer === null || attrTimerRef.current !== timer) return;
      attrTimerRef.current = null;
      if (pendingDraftRef.current) commitDraft(draftRef.current);
    };
    const id = window.setTimeout(run, ATTR_DEBOUNCE_MS);
    timer = { id, run };
    attrTimerRef.current = timer;
    return () => {
      window.clearTimeout(id);
      if (attrTimerRef.current === timer) {
        attrTimerRef.current = null;
      }
    };
  }, [draft, editing, editable, pendingDraft, rawCode, commitDraft]);

  const handleToggleEdit = useCallback(() => {
    if (editing) {
      // Flush any pending debounce on close.
      if (attrTimerRef.current !== null) {
        clearTimeout(attrTimerRef.current.id);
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
    draftRef.current = rawCode.length > 0 ? rawCode : EMPTY_PLACEHOLDER;
    setDraft(draftRef.current);
    setEditing(true);
  }, [rawCode, commitDraft, editing]);

  return (
    <NodeViewWrapper
      className={cn("tc-node-mermaid", selected && "is-selected")}
      data-editing={editing ? "true" : "false"}
    >
      <MermaidPreview
        editor={editor}
        activeCode={activeCode}
        editing={editing}
        editable={editable}
        handleToggleEdit={handleToggleEdit}
      >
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
      </MermaidPreview>
    </NodeViewWrapper>
  );
}

// Raw code keeps its collaborative text. It shares the renderer and toolbar,
// never the atom's draft, attribute writes or embedded source editor.
export function MermaidPreview({
  editor,
  activeCode,
  editing,
  editable,
  handleToggleEdit,
  children,
}: {
  readonly editor: NodeViewProps["editor"];
  readonly activeCode: string;
  readonly editing: boolean;
  readonly editable: boolean;
  readonly handleToggleEdit: () => void;
  readonly children: ReactNode;
}) {
  const [render, setRender] = useState<RenderState>({
    code: "",
    status: "idle",
    svg: "",
    error: "",
  });
  // A peer edit and a completed draw can land in the same React render,
  // before effect cleanup invalidates the draw. Only commit a matching result.
  const [completed, setCompleted] = useState<RenderState | null>(null);
  if (completed !== null) {
    setCompleted(null);
    if (completed.code === activeCode) {
      setRender(completed);
    }
  }
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  useEffect(
    () => observeEditorOverlay(editor, () => () => setFullscreenOpen(false)),
    [editor],
  );
  const openFullscreen = () =>
    readEditorOverlayAnchor(editor, () => setFullscreenOpen(true));

  // Debounced render - avoids reparsing on every keystroke.
  const initialCode = useRef(editing ? null : activeCode);
  const renderTokenRef = useRef(0);

  const triggerRender = useCallback((code: string) => {
    const token = (renderTokenRef.current += 1);
    // A theme change can supersede a staged draw with the same source.
    setCompleted(null);
    if (code.trim().length === 0) {
      setRender({ code, status: "idle", svg: "", error: "" });
      return;
    }
    setRender((prev) => ({ ...prev, status: "pending" }));
    void (async (): Promise<void> => {
      try {
        await parseMermaid(code);
        if (token === renderTokenRef.current) {
          const { svg } = await renderMermaidSvg(code);
          if (token === renderTokenRef.current) {
            setCompleted({ code, status: "ready", svg, error: "" });
          }
        }
      } catch (err) {
        if (token !== renderTokenRef.current) return;
        const message = deriveMermaidErrorMessage(err);
        setCompleted({
          code,
          status: "error",
          svg: "",
          error: message,
        });
      }
    })();
  }, []);

  useEffect(() => {
    // A saved diagram already has its source. Keep the debounce for a
    // new block's placeholder and every edit, even before the first draw.
    const saved =
      initialCode.current === activeCode && activeCode.trim() !== "";
    if (!saved) initialCode.current = null;
    const cancel = scheduleDiagram(() => {
      initialCode.current = null;
      triggerRender(activeCode);
    }, saved);
    return () => {
      cancel();
      renderTokenRef.current += 1;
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
  // Nothing else may hold this promise yet, so a chunk that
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

  const canExport = render.status === "ready" && render.code === activeCode;
  const { downloadMermaidPng, shareMermaidPng, isDownloading } =
    useMermaidPngDownload({
      svg: render.svg,
      enabled: canExport,
    });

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
    <BlockErrorBoundary title="Mermaid block crashed" onCopy={handleCopy}>
      <EditorOverlayPortal editor={editor}>
        <MermaidBlockToolbar
          editing={editing}
          editable={editable}
          onToggleEdit={handleToggleEdit}
          onCopyCode={handleCopy}
          onDownloadPng={downloadMermaidPng}
          onSharePng={shareMermaidPng}
          downloadDisabled={!canExport || isDownloading}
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
          <MermaidExpandButton ariaLabel={ariaLabel} onExpand={openFullscreen}>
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
        {render.status === "idle" && activeCode.trim().length === 0 && (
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
          downloadDisabled={!canExport || isDownloading}
        />
      </EditorOverlayPortal>

      {children}
    </BlockErrorBoundary>
  );
}
