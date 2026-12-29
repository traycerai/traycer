import { useMutation } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToMenuClosed } from "@/components/task-bots/use-send-to-menu-closed";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { commentDraftText } from "@/lib/comments/comment-draft-text";
import type { CanvasAnnotationScope } from "@/components/canvas-artifact/canvas-annotation-action";
import { canvasElementPicture } from "@/components/canvas-artifact/canvas-element-picture";
import {
  canvasSelectionAnnotationRecord,
  captureAndAttachCanvasAnnotation,
} from "@/components/canvas-artifact/canvas-annotation-send";
import type { CanvasSelectionFrame } from "@/components/canvas-artifact/canvas-frame-registry";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import { useCanvasAnnotationNewChat } from "@/components/canvas-artifact/use-canvas-annotation-new-chat";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { canvasMutationKeys } from "@/lib/query-keys/canvas-mutation-keys";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";

/** What the draft box needs from the surface to send its element to a chat. */
export interface AnchoredDraftSendToChatSurface {
  readonly scope: CanvasAnnotationScope;
  /** The selection's board as it is mounted now, if it is. */
  readonly mountedBoard: (boardPath: string) => CanvasSelectionFrame;
}

interface AnchoredDraftSendToChatProps {
  readonly surface: AnchoredDraftSendToChatSurface;
  readonly selection: CanvasSelection;
  readonly readDraft: () => JsonContent;
  readonly disabled: boolean;
  /** Told when a send starts, and when it has ended either way. */
  readonly onSending: (sending: boolean) => void;
  readonly onSent: () => void;
  readonly onFailure: (text: string) => void;
}

/**
 * The footer slot: present only where there is an element to send. A draft
 * pinned on blank canvas or on the whole page has no capture to carry.
 */
export function AnchoredDraftSendToChatSlot(
  props: Omit<AnchoredDraftSendToChatProps, "surface" | "selection"> & {
    readonly surface: AnchoredDraftSendToChatSurface | null;
    readonly selection: CanvasSelection | null;
  },
) {
  const { surface, selection, ...rest } = props;
  if (surface === null || selection === null) return null;
  return (
    <AnchoredDraftSendToChat
      {...rest}
      surface={surface}
      selection={selection}
    />
  );
}

function AnchoredDraftSendToChat(props: AnchoredDraftSendToChatProps) {
  const { scope } = props.surface;
  const mountedBoard = () =>
    props.surface.mountedBoard(props.selection.boardPath);
  // An artifact is on every computer serving the task, so any bot can read it.
  const recipients = useSendToRecipients({
    epicId: scope.epicId,
    viewTabId: scope.viewTabId,
    sourceHostId: null,
  });
  const newChat = useCanvasAnnotationNewChat(scope);
  const revealChat = useRevealChatInTab(scope);
  const source = useArtifactObjectTextQuery(scope.hostId, {
    epicId: scope.epicId,
    sha256: props.selection.servedSha256,
  });
  const menuClosed = useSendToMenuClosed();
  const send = useMutation({
    mutationKey: canvasMutationKeys.attach(scope.artifactId),
    onMutate: () => props.onSending(true),
    mutationFn: async (chatId: string | null) => {
      // Read the text before anything moves: the capture and the attach are
      // async, and the box is gone once they land.
      const record = canvasSelectionAnnotationRecord(
        scope,
        props.selection,
        {
          source: source.data,
          authority: canvasSourceAuthority(mountedBoard().source),
        },
        commentDraftText(props.readDraft()),
      );
      const capture = {
        ...canvasElementPicture(mountedBoard, props.selection.element),
        awaitPickerClosed: menuClosed.awaitClosed,
      };
      if (chatId === null) {
        const sent = await newChat.send({ ...capture, record });
        return sent ? { chatId: null } : null;
      }
      const attached = await captureAndAttachCanvasAnnotation({
        ...capture,
        address: { epicId: scope.epicId, chatId },
        record,
      });
      if (attached === null) return null;
      return { chatId };
    },
    onSuccess: (result) => {
      if (result === null) return;
      props.onSent();
      if (result.chatId !== null) revealChat(result.chatId);
    },
    onError: (error: Error) => {
      props.onFailure(error.message);
    },
    onSettled: () => props.onSending(false),
  });
  return (
    <SendToButton
      epicId={scope.epicId}
      recipients={recipients.recipients}
      sendTo={recipients.sendTo}
      verb="Send to"
      onSend={(chatId) => send.mutate(chatId)}
      onNewBot={newChat.supported ? () => send.mutate(null) : null}
      variant="ghost"
      disabled={props.disabled}
      pending={send.isPending}
      onMenuOpenChange={menuClosed.onOpenChange}
      onMenuClosed={menuClosed.onClosed}
      menuContainer={null}
    />
  );
}
