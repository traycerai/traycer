import { useEffect, useMemo, useState } from "react";
import { AnchoredDraftPopover } from "@/components/comments/anchored-draft-popover";
import { useElementSurface } from "@/components/comments/commented-surface";
import {
  FrameCommentsToolbar,
  FrameCommentsUnavailable,
} from "@/components/comments/frame-comments";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import {
  useActivateCommentThread,
  useOpenArtifactComments,
} from "@/hooks/comments/use-activate-comment-thread";
import { useFrameCommentsEnabled } from "@/hooks/comments/use-frame-comments-enabled";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { registerCommentEditor } from "@/lib/comments/comment-editor-registry";
import { COMMENT_OPENER_ATTRIBUTE } from "@/lib/comments/comment-opener";
import { notePendingPinDrawn } from "@/lib/comments/pending-comment-sender";
import {
  markDocumentPin,
  mostSeriousStatus,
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
import {
  ShadowDocumentViewer,
  type ShadowDocumentViewerProps,
} from "../document-preview/shadow-document-viewer";
import type { FileCommentScope } from "../document-preview/file-comment-context";

// A replacement deck can reuse every shape id for different content. Only the
// exact file revision can resolve a position in its rendered element order.
function indexElements(wrapper: HTMLElement | null, sha256: string) {
  const elements = new Map<string, HTMLElement>();
  if (wrapper === null) return elements;
  for (const node of wrapper.querySelectorAll<HTMLElement>(".pptx-el")) {
    elements.set(sha256 + ":" + String(elements.size + 1), node);
  }
  return elements;
}

/** The box the slides scroll in, around the shadow tree they are drawn in. */
function scrollAreaOf(wrapper: HTMLElement | null): HTMLElement | null {
  const root = wrapper?.getRootNode();
  return root instanceof ShadowRoot ? root.host.parentElement : null;
}

function slideOf(node: HTMLElement): string {
  return node.closest(".pptx-slide")?.getAttribute("aria-label") ?? "";
}

function openDraft(
  scope: FileCommentScope,
  node: HTMLElement,
  elementId: string,
) {
  const { epicId, tileId, artifactId } = scope;
  const store = useAnchoredDraftStore.getState();
  const current = store.byEpicId[epicId];
  if (
    ownsAnchoredDraft(current, scope) &&
    current.artifactId === artifactId &&
    current.anchor.kind === "element" &&
    current.anchor.elementId === elementId
  )
    return;
  if (!yieldOpenDraft(epicId, false)) return;
  const artboard = slideOf(node);
  const description =
    node.textContent.slice(0, 120).replace(/\s+/g, " ").trim() ||
    node.dataset.description ||
    node.dataset.pptxKind ||
    "Element";
  const label = artboard + " · " + description;
  const { x, y, width, height } = node.getBoundingClientRect();
  store.setDraft(epicId, {
    draftId: crypto.randomUUID(),
    tileId,
    artifactId,
    artifactType: "file",
    anchor: { kind: "element", artboard, elementId, label },
    quotedText: label,
    rect: { x, y, width, height },
    selection: null,
    retargeted: false,
  });
}

function enablePicking(
  wrapper: HTMLElement,
  scope: FileCommentScope,
  elements: Map<string, HTMLElement>,
) {
  const ids = new Map<HTMLElement, string>();
  for (const [id, node] of elements) {
    ids.set(node, id);
    node.setAttribute(COMMENT_OPENER_ATTRIBUTE, "");
    node.tabIndex = 0;
    node.setAttribute("role", "button");
    if (!node.querySelector(".pptx-text"))
      node.setAttribute(
        "aria-label",
        node.dataset.description || node.dataset.pptxKind || "Element",
      );
  }
  function pick(event: MouseEvent | KeyboardEvent) {
    if (!(event.target instanceof Element) || event.target.closest(".pptx-pin"))
      return;
    if (
      event instanceof KeyboardEvent &&
      event.key !== "Enter" &&
      event.key !== " "
    )
      return;
    const node = event.target.closest<HTMLElement>(".pptx-el");
    if (node === null) return;
    event.preventDefault();
    event.stopPropagation();
    const id = ids.get(node);
    if (id !== undefined && event.type !== "auxclick")
      openDraft(scope, node, id);
  }
  wrapper.addEventListener("click", pick, true);
  wrapper.addEventListener("auxclick", pick, true);
  wrapper.addEventListener("keydown", pick, true);
  return () => {
    wrapper.removeEventListener("click", pick, true);
    wrapper.removeEventListener("auxclick", pick, true);
    wrapper.removeEventListener("keydown", pick, true);
    for (const node of elements.values()) {
      node.removeAttribute(COMMENT_OPENER_ATTRIBUTE);
      node.removeAttribute("tabindex");
      node.removeAttribute("role");
      node.removeAttribute("aria-label");
    }
  };
}

export function CommentablePresentation({
  scope,
  ...viewer
}: ShadowDocumentViewerProps & { readonly scope: FileCommentScope }) {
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
  const [wrapper, setWrapper] = useState<HTMLElement | null>(null);
  const elements = useMemo(
    () => indexElements(wrapper, sha256),
    [wrapper, sha256],
  );
  const [requested, setRequested] = useState(false);
  const draft = useAnchoredDraftStore((state) => state.byEpicId[epicId]);
  const ownDraft =
    ownsAnchoredDraft(draft, scope) && draft.artifactId === artifactId
      ? draft
      : null;
  const selected =
    ownDraft?.anchor.kind === "element" ? ownDraft.anchor.elementId : null;
  const selectedElement =
    selected === null ? undefined : elements.get(selected);
  const surface = useElementSurface(
    selectedElement,
    useMemo(() => ({ current: scrollAreaOf(wrapper) }), [wrapper]),
  );
  const available = supported && wrapper !== null && threads !== null;
  const commenting = available && (requested || ownDraft !== null);
  useEffect(() => {
    if (wrapper !== null && commenting)
      return enablePicking(wrapper, scope, elements);
  }, [commenting, wrapper, scope, elements]);

  const targets = useMemo(() => {
    const result = new Map<string, HTMLElement>();
    for (const { threadId, data } of threads ?? []) {
      if (data.anchorKind !== "element" || data.elementId === undefined)
        continue;
      const node = elements.get(data.elementId);
      if (node !== undefined && slideOf(node) === data.artboard)
        result.set(threadId, node);
    }
    return result;
  }, [elements, threads]);
  useEffect(() => {
    const report = openArtifactAnchorReporter(epicId, artifactId);
    const positions = new Map<string, number>();
    for (const thread of threads ?? []) {
      if (targets.has(thread.threadId) && thread.data.elementId !== undefined)
        positions.set(
          thread.threadId,
          Number(thread.data.elementId.split(":")[1]),
        );
    }
    if (wrapper !== null) report.report({ positions });
    const unregister = registerCommentEditor({
      epicId,
      artifactId,
      tileInstanceId: tileId,
      draftOwner: { tileId },
      isActive: focused && inActiveTile,
      isOnScreen,
      reveal(threadId) {
        const node = targets.get(threadId);
        if (node === undefined) return false;
        setRequested(true);
        node.scrollIntoView({ block: "center", inline: "nearest" });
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
    threads,
    wrapper,
  ]);

  useEffect(() => {
    if (!commenting) return;
    const highlighted =
      selected === null ? targets.get(active ?? "") : elements.get(selected);
    highlighted?.setAttribute("data-selected", "");
    const pins = new Map<HTMLElement, HTMLButtonElement>();
    const threadsByElement = Map.groupBy(
      threads.filter(
        ({ resolved, threadId }) => !resolved || threadId === active,
      ),
      ({ threadId }) => targets.get(threadId),
    );
    for (const [node, onElement] of threadsByElement) {
      if (node === undefined) continue;
      const [first] = onElement;
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "pptx-pin";
      pin.dataset.count = String(onElement.length);
      pin.onclick = () => activate(first.threadId);
      const status = mostSeriousStatus(
        onElement.map(({ threadId }) => pendingStatuses.get(threadId)),
      );
      markDocumentPin(
        pin,
        "Show comments on " + (first.data.label ?? slideOf(node)),
        pendingCommentText(status),
        status?.state === "failed",
      );
      node.setAttribute("data-thread", "");
      node.append(pin);
      pins.set(node, pin);
      onElement.forEach(({ threadId }) => notePendingPinDrawn(threadId));
    }
    return () => {
      highlighted?.removeAttribute("data-selected");
      for (const [node, pin] of pins) {
        node.removeAttribute("data-thread");
        pin.remove();
      }
    };
  }, [
    commenting,
    targets,
    elements,
    selected,
    active,
    threads,
    pendingStatuses,
    activate,
  ]);

  const openThreads = (threads ?? []).filter((thread) => !thread.resolved);
  function toggle() {
    if (ownDraft !== null && !yieldOpenDraft(epicId, false)) return;
    setRequested(!commenting);
    // One without a place on this file has no mark to open it by.
    if (
      !commenting &&
      openThreads.some(({ threadId }) => !targets.has(threadId))
    )
      openComments();
  }
  return (
    <>
      <ShadowDocumentViewer
        {...viewer}
        onWrapper={setWrapper}
        toolbarActions={
          <>
            {available ? (
              <FrameCommentsToolbar
                active={commenting}
                openCount={openThreads.length}
                onToggle={toggle}
              />
            ) : (
              <FrameCommentsUnavailable reason="Comments are unavailable for this presentation." />
            )}
            {viewer.toolbarActions}
          </>
        }
      />
      <AnchoredDraftPopover
        epicId={epicId}
        artifactId={artifactId}
        tileId={tileId}
        hostClient={client}
        isOnPage={(target) => wrapper?.contains(target) === true}
        surface={surface}
        onCreated={activate}
        onClosed={() => setRequested(true)}
        sendToChat={null}
        anchorElement={selectedElement}
      />
    </>
  );
}
