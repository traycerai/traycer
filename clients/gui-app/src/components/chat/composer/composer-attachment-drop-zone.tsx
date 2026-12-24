import { useDroppable } from "@dnd-kit/core";
import { Ban, Paperclip } from "lucide-react";
import { useId, useMemo, type ReactNode, type RefObject } from "react";

import {
  chatMentionRefusal,
  isOwnChatTab,
  mentionAttachmentFromDragSource,
  type ComposerMentionDropBox,
} from "@/components/chat/composer/composer-drag-attachment";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  type ComposerAttachmentDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { ComposerDropOverlay } from "@/components/home/composer/composer-shell";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function ComposerAttachmentDropZone(props: {
  readonly viewTabId: string | null;
  readonly hostId: string;
  /** The box's own chat, which a drop never mentions in it. */
  readonly chatId: string | null;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly children: ReactNode;
}) {
  // A box kept mounted behind the front tab keeps its size on screen, so it
  // would sit under the pointer beside the box the person sees. It takes no
  // drop while hidden.
  const bodyVisible = useTileBodyVisible();
  const box = useMemo<ComposerMentionDropBox>(
    () => ({
      hostId: props.hostId,
      chatId: props.chatId,
      mentionRoots: props.mentionRoots,
    }),
    [props.chatId, props.hostId, props.mentionRoots],
  );
  const target = useMemo<ComposerAttachmentDropTargetData | null>(() => {
    if (props.viewTabId === null || !bodyVisible) return null;
    const viewTabId = props.viewTabId;
    return {
      kind: COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
      viewTabId,
      accepts: (source) =>
        source.viewTabId === viewTabId &&
        props.editorRef.current?.isReady() === true &&
        mentionAttachmentFromDragSource(source, box) !== null,
      swallows: (source) =>
        source.viewTabId === viewTabId &&
        (isOwnChatTab(source, box) || chatMentionRefusal(source, box) !== null),
      attach: (source) => {
        if (source.viewTabId !== viewTabId) return;
        const mention = mentionAttachmentFromDragSource(source, box);
        if (mention === null) return;
        props.editorRef.current?.insertMentionAttachment(mention, "caret");
      },
    };
  }, [bodyVisible, box, props.editorRef, props.viewTabId]);
  const occurrenceId = useId();
  const { setNodeRef, isOver } = useDroppable({
    id: `composer-attachment:${occurrenceId}`,
    data: target ?? undefined,
    disabled: target === null,
  });
  // Over a drop it swallows, the box shows nothing it would insert: it does
  // not take it. Over a chat its @-menu does not offer, it says why.
  const activeSource = useEpicDndStore((state) => state.activeSource);
  // A drag that stops holding while it rests here re-renders the box, which
  // then shows it no longer takes it.
  const sourceStale = useEpicDndStore((state) => state.activeSourceStale);
  const over = isOver && target !== null && activeSource !== null;
  const accepting = over && !sourceStale && target.accepts(activeSource);
  const refusal =
    over && activeSource.viewTabId === target.viewTabId
      ? chatMentionRefusal(activeSource, box)
      : null;

  return (
    <div ref={setNodeRef} className="relative">
      {props.children}
      {accepting ? (
        <ComposerDropOverlay
          Icon={Paperclip}
          title="Drop to attach"
          subtitle="Adds this item as message context"
        />
      ) : null}
      {refusal === null ? null : <ComposerDropRefusal reason={refusal} />}
      {/* Mounted empty and filled as a refused drag enters, so a screen
          reader announces the change. */}
      <p role="status" className="sr-only">
        {refusal ?? ""}
      </p>
    </div>
  );
}

/**
 * A dragged chat the box will not mention, over the box: the box dims under
 * the not-allowed cursor, and one line naming the chat stands above the box's
 * top edge, clear of the dragged chip at the pointer. It is portalled, since
 * the box's own surface clips what stands above it, and goes with the drag's
 * leaving the box or ending.
 */
function ComposerDropRefusal(props: { readonly reason: string }) {
  return (
    <Tooltip open>
      <TooltipTrigger asChild>
        <div
          aria-hidden
          data-testid="composer-drop-refusal-frame"
          className="absolute inset-0 z-20 cursor-not-allowed rounded-lg border-2 border-dashed border-muted-foreground/50 bg-card/60"
        />
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8}>
        <span
          data-testid="composer-drop-refusal"
          className="flex items-center gap-2"
        >
          <Ban className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">{props.reason}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
