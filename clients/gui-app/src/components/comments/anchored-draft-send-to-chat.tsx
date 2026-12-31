import { useLayoutEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToMenuClosed } from "@/components/task-bots/use-send-to-menu-closed";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { commentDraftText } from "@/lib/comments/comment-draft-text";
import type { CanvasAnnotationScope } from "@/components/canvas-artifact/canvas-annotation-action";
import {
  canvasSelectionAnnotationRecord,
  captureAndAttachCanvasAnnotation,
} from "@/components/canvas-artifact/canvas-annotation-send";
import type { PhotographGuard } from "@/components/canvas-artifact/canvas-annotation-attach";
import { drawPickedElement } from "@/components/canvas-artifact/canvas-element-drawing";
import type { CanvasSelectionFrame } from "@/components/canvas-artifact/canvas-frame-registry";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShowsWell,
} from "@/components/canvas-artifact/canvas-selection-geometry";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import { useCanvasAnnotationNewChat } from "@/components/canvas-artifact/use-canvas-annotation-new-chat";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import { canvasMutationKeys } from "@/lib/query-keys/canvas-mutation-keys";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { AnchoredCommentDraft } from "@/stores/comments/anchored-draft-store";

/** What the draft box needs from the surface to send its element to a chat. */
export interface AnchoredDraftSendToChatSurface {
  readonly scope: CanvasAnnotationScope;
  /** The mounted frame the selection's board is showing in, if any. */
  readonly frameFor: (boardPath: string) => HTMLIFrameElement | null;
  /** Holds back a photograph that would not be of the draft's element. */
  readonly guardOf: (draft: AnchoredCommentDraft) => PhotographGuard;
  /** What the board is read under now (`canvasSourceAuthority`). */
  readonly authorityFor: (boardPath: string) => number | null;
  /** The selection's board as it is mounted now, if it is. */
  readonly mountedBoard: (boardPath: string) => CanvasSelectionFrame;
}

interface AnchoredDraftSendToChatProps {
  readonly surface: AnchoredDraftSendToChatSurface;
  readonly draft: AnchoredCommentDraft;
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
  const { scope, frameFor } = props.surface;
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
  const tabSelected = useTabBodySelected();
  const paneVisible = usePaneVisible();
  // Back by the time the photograph is, it can still be of what was here then.
  const wasLeft = useRef(false);
  useLayoutEffect(() => {
    if (!tabSelected || !paneVisible) wasLeft.current = true;
  }, [tabSelected, paneVisible]);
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
          authority: props.surface.authorityFor(props.selection.boardPath),
        },
        commentDraftText(props.readDraft()),
      );
      const guard = props.surface.guardOf(props.draft);
      wasLeft.current = false;
      const capture = {
        captureRect: (): CanvasBox | null => {
          const frame = frameFor(props.selection.boardPath);
          return frame === null
            ? null
            : canvasSelectionCaptureRect(frame, props.selection.element.box);
        },
        guard: {
          ...guard,
          stillAllows: () => !wasLeft.current && guard.stillAllows(),
        },
        drawing: {
          showsWell: (): boolean => {
            const frame = frameFor(props.selection.boardPath);
            return (
              frame !== null &&
              canvasSelectionShowsWell(frame, props.selection.element.box)
            );
          },
          draw: () =>
            drawPickedElement(
              () => props.surface.mountedBoard(props.selection.boardPath),
              props.selection,
            ),
        },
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
