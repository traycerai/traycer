import { useDroppable } from "@dnd-kit/core";
import { Ban, Paperclip } from "lucide-react";
import { useId, useMemo, type ReactNode, type RefObject } from "react";

import {
  chatMentionRefusal,
  isOwnChatTab,
  mentionAttachmentFromDragSource,
} from "@/components/chat/composer/composer-drag-attachment";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  type ComposerAttachmentDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { ComposerDropOverlay } from "@/components/home/composer/composer-shell";

export function ComposerAttachmentDropZone(props: {
  readonly viewTabId: string | null;
  readonly hostId: string;
  /** The box's own chat, which a drop never mentions in it. */
  readonly chatId: string | null;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly children: ReactNode;
}) {
  // A box kept mounted behind the front tab keeps its size on screen, so it
  // would sit under the pointer beside the box the person sees. It takes no
  // drop while hidden.
  const bodyVisible = useTileBodyVisible();
  const target = useMemo<ComposerAttachmentDropTargetData | null>(() => {
    if (props.viewTabId === null || !bodyVisible) return null;
    const viewTabId = props.viewTabId;
    const box = { hostId: props.hostId, chatId: props.chatId };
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
  }, [
    bodyVisible,
    props.chatId,
    props.editorRef,
    props.hostId,
    props.viewTabId,
  ]);
  const occurrenceId = useId();
  const { setNodeRef, isOver } = useDroppable({
    id: `composer-attachment:${occurrenceId}`,
    data: target ?? undefined,
    disabled: target === null,
  });
  // Over a drop it swallows, the box shows nothing it would insert: it does
  // not take it. Over a chat its @-menu does not offer, it says why.
  const activeSource = useEpicDndStore((state) => state.activeSource);
  const over = isOver && target !== null && activeSource !== null;
  const accepting = over && target.accepts(activeSource);
  const refusal =
    over && activeSource.viewTabId === target.viewTabId
      ? chatMentionRefusal(activeSource, {
          hostId: props.hostId,
          chatId: props.chatId,
        })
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
    </div>
  );
}

/**
 * A dragged chat the box will not mention, over the box: one line naming it.
 * It takes the pointer for the drag's not-allowed cursor, and goes with the
 * drag's leaving the box or ending.
 */
function ComposerDropRefusal(props: { readonly reason: string }) {
  return (
    <div
      role="status"
      data-testid="composer-drop-refusal"
      className="absolute inset-0 z-20 flex cursor-not-allowed items-center justify-center gap-2 rounded-lg border-2 border-dashed border-muted-foreground/50 bg-card/90 px-4"
    >
      <Ban className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 truncate text-ui-sm text-foreground">
        {props.reason}
      </p>
    </div>
  );
}
