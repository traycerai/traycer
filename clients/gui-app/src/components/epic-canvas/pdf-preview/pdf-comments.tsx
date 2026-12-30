import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  type RefObject,
} from "react";
import { MessageSquarePlus, Scan } from "lucide-react";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { useElementSurface } from "@/components/comments/commented-surface";
import {
  FrameCommentsToolbar,
  FrameCommentsUnavailable,
} from "@/components/comments/frame-comments";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useActivateCommentThread,
  useOpenArtifactComments,
} from "@/hooks/comments/use-activate-comment-thread";
import { useFrameCommentsEnabled } from "@/hooks/comments/use-frame-comments-enabled";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import { COMMENT_OPENER } from "@/lib/comments/comment-opener";
import { notePendingPinDrawn } from "@/lib/comments/pending-comment-sender";
import {
  markDocumentPin,
  pendingCommentText,
} from "@/lib/comments/pending-comment-text";
import { useIsActiveTileOwner } from "@/stores/active-tile-owner";
import { openArtifactAnchorReporter } from "@/stores/comments/anchor-positions-store";
import {
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  yieldOpenDraft,
} from "@/stores/comments/anchored-draft-store";
import { useActiveThreadId } from "@/stores/comments/comment-threads-store";
import { usePendingCommentStatuses } from "@/stores/comments/pending-comment-store";
import type { FileCommentScope } from "../document-preview/file-comment-context";
import {
  encodePdfCommentBox,
  pageBounds,
  pdfCommentBox,
  placePdfCommentBox,
  readPdfCommentAnchor,
  rotatePdfCommentBox,
  type PdfCommentAnchor,
} from "./pdf-comment-anchor";

function findPage(container: HTMLElement, number: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `.page[data-page-number="${number}"]`,
  );
}

interface PdfCommentPick {
  readonly page: HTMLElement;
  readonly bounds: DOMRect;
  readonly quote: string;
}

function textPick(container: HTMLElement): PdfCommentPick | null {
  const selection = container.ownerDocument.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1)
    return null;
  const range = selection.getRangeAt(0);
  const pageOf = (node: Node): HTMLElement | null => {
    const element = node instanceof Element ? node : node.parentElement;
    return (
      element
        ?.closest(".textLayer")
        ?.closest<HTMLElement>(".page[data-page-number]") ?? null
    );
  };
  const page = pageOf(range.startContainer);
  if (
    page === null ||
    pageOf(range.endContainer) !== page ||
    !container.contains(page)
  )
    return null;
  const quote = selection.toString().trim().slice(0, 500);
  return quote.length === 0
    ? null
    : { page, quote, bounds: range.getBoundingClientRect() };
}

function boxBetween(x: number, y: number, endX: number, endY: number): DOMRect {
  return new DOMRect(
    Math.min(x, endX),
    Math.min(y, endY),
    Math.abs(endX - x),
    Math.abs(endY - y),
  );
}

function watchRegionDrag(
  container: HTMLElement,
  submit: (pick: PdfCommentPick) => void,
): () => void {
  let drag: {
    readonly id: number;
    readonly page: HTMLElement;
    readonly preview: HTMLElement;
    readonly pageX: number;
    readonly pageY: number;
  } | null = null;
  container.dataset.pdfCommentRegions = "";
  function clear() {
    const current = drag;
    drag = null;
    if (current === null) return;
    current.preview.remove();
    if (container.hasPointerCapture(current.id))
      container.releasePointerCapture(current.id);
  }
  function down(event: PointerEvent) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest("button")
    )
      return;
    const page = event.target.closest<HTMLElement>(".page[data-page-number]");
    if (page === null) return;
    const bounds = pageBounds(page);
    if (bounds.width <= 0 || bounds.height <= 0) return;
    event.preventDefault();
    const preview = document.createElement("div");
    preview.className = "pdf-comment-mark";
    page.append(preview);
    drag = {
      id: event.pointerId,
      page,
      preview,
      pageX: (event.clientX - bounds.left) / bounds.width,
      pageY: (event.clientY - bounds.top) / bounds.height,
    };
    container.setPointerCapture(event.pointerId);
  }
  function regionBounds(
    origin: { readonly pageX: number; readonly pageY: number },
    bounds: DOMRect,
    event: PointerEvent,
  ): DOMRect {
    return boxBetween(
      bounds.left + origin.pageX * bounds.width,
      bounds.top + origin.pageY * bounds.height,
      event.clientX,
      event.clientY,
    );
  }
  function move(event: PointerEvent) {
    if (drag === null || drag.id !== event.pointerId) return;
    const bounds = pageBounds(drag.page);
    const box = pdfCommentBox(regionBounds(drag, bounds, event), bounds);
    if (box !== null) placePdfCommentBox(drag.preview, box);
  }
  function up(event: PointerEvent) {
    if (drag === null || drag.id !== event.pointerId) return;
    const { page } = drag;
    const bounds = regionBounds(drag, pageBounds(page), event);
    clear();
    if (page.isConnected && bounds.width >= 4 && bounds.height >= 4)
      submit({ page, bounds, quote: "" });
  }
  function preventLink(event: MouseEvent) {
    if (!(event.target instanceof Element) || !event.target.closest("a"))
      return;
    event.preventDefault();
    event.stopPropagation();
  }
  container.addEventListener("pointerdown", down, true);
  container.addEventListener("pointermove", move);
  container.addEventListener("pointerup", up);
  container.addEventListener("pointercancel", clear);
  container.addEventListener("lostpointercapture", clear);
  container.addEventListener("click", preventLink, true);
  return () => {
    clear();
    delete container.dataset.pdfCommentRegions;
    container.removeEventListener("pointerdown", down, true);
    container.removeEventListener("pointermove", move);
    container.removeEventListener("pointerup", up);
    container.removeEventListener("pointercancel", clear);
    container.removeEventListener("lostpointercapture", clear);
    container.removeEventListener("click", preventLink, true);
  };
}

interface PdfCommentMark {
  readonly anchor: PdfCommentAnchor;
  readonly picked: boolean;
  readonly label: string;
  readonly threadId: string | null;
  readonly saveText: string | null;
  readonly saveFailed: boolean;
}

export function PdfComments({
  scope,
  containerRef,
  ready,
  rotation,
  pageCount,
}: {
  readonly scope: FileCommentScope;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly ready: boolean;
  readonly rotation: number;
  readonly pageCount: number;
}) {
  const { epicId, artifactId, tileId, sha256 } = scope;
  const client = useTabHostClient();
  const supported = useFrameCommentsEnabled();
  const threads = useFrameCommentThreads(epicId, artifactId, "file");
  const pendingStatuses = usePendingCommentStatuses(epicId, artifactId);
  const place = { ...scope, tileInstanceId: tileId };
  const activate = useActivateCommentThread(place);
  const openComments = useOpenArtifactComments(place);
  const active = useActiveThreadId(epicId);
  const inActiveTile = useIsActiveTileOwner(tileId);
  const focused = usePaneFocused();
  const isOnScreen = useTileBodyVisible();
  const [requested, setRequested] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [draftElement, setDraftElement] = useState<HTMLElement>();
  const draft = useAnchoredDraftStore((state) => state.byEpicId[epicId]);
  const ownDraft =
    ownsAnchoredDraft(draft, scope) && draft.artifactId === artifactId
      ? draft
      : null;
  const draftAnchor =
    ownDraft?.anchor.kind === "element" ? ownDraft.anchor : null;
  const available = ready && supported && threads !== null;
  const commenting = available && (requested || ownDraft !== null);

  const targets = useMemo(() => {
    const result = new Map<string, PdfCommentAnchor>();
    for (const thread of threads ?? []) {
      if (thread.data.anchorKind !== "element") continue;
      const anchor = readPdfCommentAnchor(
        thread.data.artboard,
        thread.data.elementId,
        sha256,
      );
      if (anchor !== null && anchor.page <= pageCount)
        result.set(thread.threadId, anchor);
    }
    return result;
  }, [threads, sha256, pageCount]);

  useEffect(() => {
    const report = openArtifactAnchorReporter(epicId, artifactId);
    if (ready)
      report.report({
        positions: new Map(
          Array.from(targets, ([id, { page, box }]) => [
            id,
            page * 10_001 + box.top,
          ]),
        ),
      });
    const unregister = registerCommentEditor({
      epicId,
      artifactId,
      tileInstanceId: tileId,
      draftOwner: { tileId },
      isActive: focused && inActiveTile,
      isOnScreen,
      reveal(threadId) {
        const anchor = targets.get(threadId);
        const container = containerRef.current;
        // The number of pages is known before the pages are there.
        if (!ready || anchor === undefined || container === null) return false;
        const page = findPage(container, anchor.page);
        if (page === null) return false;
        setRequested(true);
        const box = rotatePdfCommentBox(anchor.box, rotation);
        const bounds = pageBounds(page);
        const viewport = container.getBoundingClientRect();
        container.scrollBy({
          top:
            bounds.top -
            viewport.top +
            (bounds.height * (box.top + box.bottom)) / 20_000 -
            container.clientHeight / 2,
          left:
            bounds.left -
            viewport.left +
            (bounds.width * (box.left + box.right)) / 20_000 -
            container.clientWidth / 2,
        });
        return true;
      },
    });
    return () => {
      unregister();
      report.close();
    };
  }, [
    epicId,
    artifactId,
    tileId,
    focused,
    inActiveTile,
    isOnScreen,
    targets,
    containerRef,
    ready,
    rotation,
  ]);

  const marks = useMemo(() => {
    const result: PdfCommentMark[] = [];
    for (const thread of threads ?? []) {
      const anchor = targets.get(thread.threadId);
      if (
        anchor === undefined ||
        (thread.resolved && thread.threadId !== active)
      )
        continue;
      const status = pendingStatuses.get(thread.threadId);
      result.push({
        anchor,
        picked: thread.threadId === active,
        threadId: thread.threadId,
        label: thread.data.label ?? `Page ${anchor.page}`,
        saveText: pendingCommentText(status),
        saveFailed: status?.state === "failed",
      });
    }
    return result;
  }, [threads, targets, active, pendingStatuses]);
  useEffect(() => {
    const container = containerRef.current;
    if (!commenting || container === null) return;
    const owned: {
      readonly page: number;
      readonly threadId: string | null;
      readonly element: HTMLElement;
    }[] = [];
    function addMark(mark: PdfCommentMark) {
      const element = document.createElement("div");
      element.className = "pdf-comment-mark";
      if (mark.picked) element.dataset.selected = "";
      placePdfCommentBox(
        element,
        rotatePdfCommentBox(mark.anchor.box, rotation),
      );
      const { threadId } = mark;
      if (threadId !== null) {
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "pdf-comment-pin";
        pin.textContent = "•";
        pin.onclick = () => activate(threadId);
        markDocumentPin(
          pin,
          "Show comment on " + mark.label,
          mark.saveText,
          mark.saveFailed,
        );
        element.append(pin);
      } else {
        setDraftElement(element);
      }
      owned.push({ page: mark.anchor.page, threadId, element });
    }
    for (const mark of marks) addMark(mark);
    const selected =
      draftAnchor === null
        ? null
        : readPdfCommentAnchor(
            draftAnchor.artboard,
            draftAnchor.elementId,
            sha256,
          );
    if (selected !== null)
      addMark({
        anchor: selected,
        picked: true,
        threadId: null,
        label: "",
        saveText: null,
        saveFailed: false,
      });
    if (owned.length === 0) return;
    const mountMarks = () => {
      for (const { page, threadId, element } of owned) {
        if (container.contains(element)) continue;
        const target = findPage(container, page);
        if (target === null) continue;
        target.append(element);
        if (threadId !== null) notePendingPinDrawn(threadId);
      }
    };
    mountMarks();
    // Zoom, rotation and page eviction can reset a page's children.
    const observer = new MutationObserver(mountMarks);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      for (const { element } of owned) element.remove();
    };
  }, [
    containerRef,
    commenting,
    marks,
    rotation,
    activate,
    draftAnchor,
    sha256,
  ]);

  function openDraft(pick: PdfCommentPick) {
    const page = Number(pick.page.dataset.pageNumber);
    const box = pdfCommentBox(pick.bounds, pageBounds(pick.page));
    if (box === null || page < 1 || page > pageCount || !Number.isInteger(page))
      return;
    if (!yieldOpenDraft(epicId, false)) return;
    const artboard = `Page ${page}`;
    useAnchoredDraftStore.getState().setDraft(epicId, {
      draftId: crypto.randomUUID(),
      tileId,
      artifactId,
      artifactType: "file",
      anchor: {
        kind: "element",
        artboard,
        elementId: encodePdfCommentBox(
          sha256,
          rotatePdfCommentBox(box, -rotation),
        ),
        label:
          pick.quote.length > 0
            ? artboard + " · " + pick.quote.slice(0, 100)
            : artboard + " · Selected area",
      },
      quotedText: pick.quote,
      rect: {
        x: pick.bounds.x,
        y: pick.bounds.y,
        width: pick.bounds.width,
        height: pick.bounds.height,
      },
      selection: null,
      retargeted: false,
    });
    containerRef.current?.ownerDocument.getSelection()?.removeAllRanges();
    setDrawing(false);
  }

  useEffect(() => {
    const container = containerRef.current;
    if (!commenting || container === null) return;
    const update = () => setHasText(textPick(container) !== null);
    update();
    container.ownerDocument.addEventListener("selectionchange", update);
    return () =>
      container.ownerDocument.removeEventListener("selectionchange", update);
  }, [commenting, containerRef]);

  const openRegionDraft = useEffectEvent(openDraft);
  useEffect(() => {
    const container = containerRef.current;
    if (!commenting || !drawing || container === null) return;
    return watchRegionDrag(container, (pick) => openRegionDraft(pick));
  }, [commenting, drawing, containerRef, rotation]);

  const surface = useElementSurface(draftElement ?? undefined, containerRef);
  // Shown for every draft that is this tile's, also one written on a file that
  // was replaced since: nowhere else would its text be on screen.
  const box =
    ownDraft === null ? null : (
      <AnchoredDraftPopover
        epicId={epicId}
        artifactId={artifactId}
        tileId={tileId}
        hostClient={client}
        isOnPage={(target) => containerRef.current?.contains(target) === true}
        surface={surface}
        onCreated={activate}
        onClosed={() => setRequested(true)}
        anchorElement={draftElement?.isConnected ? draftElement : undefined}
        sendToChat={null}
      />
    );
  if (!available)
    return (
      <>
        <FrameCommentsUnavailable reason="Comments are unavailable for this PDF." />
        {box}
      </>
    );

  const openThreads = threads.filter((thread) => !thread.resolved);
  return (
    <>
      <FrameCommentsToolbar
        active={commenting}
        openCount={openThreads.length}
        onToggle={() => {
          if (ownDraft !== null && !yieldOpenDraft(epicId, false)) return;
          setRequested(!commenting);
          setDrawing(false);
          // One without a place on this file has no mark to open it by.
          if (
            !commenting &&
            openThreads.some(({ threadId }) => !targets.has(threadId))
          )
            openComments();
        }}
      />
      {commenting ? (
        <PdfCommentTools
          hasText={hasText}
          drawing={drawing}
          onDraw={() => setDrawing(!drawing)}
          onCommentText={() => {
            const container = containerRef.current;
            if (container === null) return;
            const pick = textPick(container);
            if (pick !== null) openDraft(pick);
          }}
        />
      ) : null}
      {box}
    </>
  );
}

function PdfCommentTools(props: {
  readonly hasText: boolean;
  readonly drawing: boolean;
  readonly onDraw: () => void;
  readonly onCommentText: () => void;
}) {
  return (
    <>
      <TooltipWrapper
        label="Comment on selected text"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <span className="inline-flex">
          <Button
            {...COMMENT_OPENER}
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Comment on selected text"
            disabled={!props.hasText}
            onPointerDown={(event) => event.preventDefault()}
            onClick={props.onCommentText}
          >
            <MessageSquarePlus />
          </Button>
        </span>
      </TooltipWrapper>
      <TooltipWrapper
        label="Draw a comment area"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size="icon-sm"
          variant={props.drawing ? "secondary" : "ghost"}
          aria-label="Draw a comment area"
          aria-pressed={props.drawing}
          onClick={props.onDraw}
        >
          <Scan />
        </Button>
      </TooltipWrapper>
    </>
  );
}
