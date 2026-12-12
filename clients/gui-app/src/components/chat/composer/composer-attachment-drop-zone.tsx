import { useDroppable } from "@dnd-kit/core";
import { Paperclip } from "lucide-react";
import { useId, useMemo, type ReactNode, type RefObject } from "react";

import {
  isOwnChatTab,
  mentionAttachmentFromDragSource,
} from "@/components/chat/composer/composer-drag-attachment";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  type ComposerAttachmentDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { readActiveDragSource } from "@/components/epic-canvas/dnd/root-dnd-collision";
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
        source.viewTabId === viewTabId && isOwnChatTab(source, box),
      attach: (source) => {
        if (source.viewTabId !== viewTabId) return;
        const mention = mentionAttachmentFromDragSource(source, box);
        if (mention === null) return;
        props.editorRef.current?.insertMentionAttachment(mention);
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
  const { setNodeRef, isOver, active } = useDroppable({
    id: `composer-attachment:${occurrenceId}`,
    data: target ?? undefined,
    disabled: target === null,
  });
  // Over a drop it swallows, the box shows nothing: it does not take it.
  const activeSource = active === null ? null : readActiveDragSource(active);
  const accepting =
    isOver &&
    target !== null &&
    activeSource !== null &&
    target.accepts(activeSource);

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
    </div>
  );
}
