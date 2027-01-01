import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToMenuClosed } from "@/components/task-bots/use-send-to-menu-closed";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { useArtifactObjectTextQuery } from "@/hooks/files/use-artifact-object-text-query";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { canvasMutationKeys } from "@/lib/query-keys/canvas-mutation-keys";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  canvasSelectionAnnotationRecord,
  captureAndAttachCanvasAnnotation,
} from "./canvas-annotation-send";
import type { CanvasSelection } from "./canvas-selection-store";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useAttachedElementId } from "./use-attached-element-id";
import { useCanvasAnnotationNewChat } from "./use-canvas-annotation-new-chat";

export interface CanvasAnnotationScope {
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  /** What the artifact is; comments and quotes are keyed by it. */
  readonly artifactType: "canvas" | "html";
  readonly hostId: string;
  readonly viewTabId: string;
}

export function CanvasSelectionAction(props: {
  readonly scope: CanvasAnnotationScope;
  readonly selection: CanvasSelection;
  readonly revisions: LiveBoardRevisions;
  readonly captureRect: () => CanvasBox | null;
  /** What the selection's board is read under now. */
  readonly authority: () => number | null;
}) {
  const source = useArtifactObjectTextQuery(props.scope.hostId, {
    epicId: props.scope.epicId,
    sha256: props.selection.servedSha256,
  });
  const startGivingId = useAttachedElementId(
    props.scope.artifactId,
    props.revisions,
  );
  return (
    <CanvasAnnotationAction
      scope={props.scope}
      record={() =>
        canvasSelectionAnnotationRecord(
          props.scope,
          props.selection,
          { source: source.data, authority: props.authority() },
          "",
        )
      }
      captureRect={props.captureRect}
      onSend={() => {
        const giveId = startGivingId();
        return (annotationId) => giveId(annotationId, props.selection);
      }}
    />
  );
}

export function CanvasAnnotationAction(props: {
  readonly scope: CanvasAnnotationScope;
  readonly record: () => CanvasAnnotationRecord;
  readonly captureRect: () => CanvasBox | null;
  /**
   * Called as a new comment is sent off. What it returns is told of the comment
   * once it is in a chat's input.
   */
  readonly onSend: (() => (annotationId: string) => void) | null;
}) {
  // An artifact is on every computer serving the task, so any bot can read it.
  const recipients = useSendToRecipients({
    epicId: props.scope.epicId,
    viewTabId: props.scope.viewTabId,
    sourceHostId: null,
  });
  const newChat = useCanvasAnnotationNewChat(props.scope);
  const menuClosed = useSendToMenuClosed();
  const [attached, setAttached] = useState<{
    chatId: string;
    record: CanvasAnnotationRecord;
  } | null>(null);
  const revealChat = useRevealChatInTab(props.scope);
  const mutation = useMutation({
    mutationKey: canvasMutationKeys.attach(props.scope.artifactId),
    mutationFn: async (chatId: string | null) => {
      // Capture on the explicit action, before revealing another tile.
      const annotation = props.record();
      const onAttached = props.onSend?.();
      if (chatId === null) {
        const isPlaced = await newChat.send({
          record: annotation,
          captureRect: props.captureRect,
          guard: null,
          awaitPickerClosed: menuClosed.awaitClosed,
        });
        if (isPlaced) onAttached?.(annotation.annotationId);
        return null;
      }
      const record = await captureAndAttachCanvasAnnotation({
        address: { epicId: props.scope.epicId, chatId },
        record: annotation,
        captureRect: props.captureRect,
        guard: null,
        awaitPickerClosed: menuClosed.awaitClosed,
      });
      if (record === null) return null;
      onAttached?.(record.annotationId);
      return { chatId, record };
    },
    onSuccess: (result) => {
      if (result === null) return;
      setAttached(result);
      revealChat(result.chatId);
    },
  });
  const selectTarget = (chatId: string): void => {
    if (attached !== null) {
      const store = useComposerDraftStore.getState();
      const { epicId } = props.scope;
      const exists = selectComposerDraft(store.drafts, {
        epicId,
        chatId: attached.chatId,
      })?.browserAnnotations.some(
        (record) => record.annotationId === attached.record.annotationId,
      );
      if (exists) {
        store.addBrowserAnnotation({ epicId, chatId }, attached.record);
        if (chatId !== attached.chatId)
          store.removeBrowserAnnotation(
            { epicId, chatId: attached.chatId },
            attached.record.annotationId,
          );
        setAttached({ chatId, record: attached.record });
        revealChat(chatId);
        return;
      }
    }
    mutation.mutate(chatId);
  };
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1">
        <SendToButton
          epicId={props.scope.epicId}
          recipients={recipients.recipients}
          sendTo={recipients.sendTo}
          verb="Send to"
          onSend={selectTarget}
          onNewBot={newChat.supported ? () => mutation.mutate(null) : null}
          variant="ghost"
          disabled={false}
          pending={mutation.isPending}
          onMenuOpenChange={menuClosed.onOpenChange}
          onMenuClosed={menuClosed.onClosed}
          menuContainer={null}
        />
      </div>
      {recipients.sendTo === null && !newChat.supported ? (
        <span className="rounded bg-popover p-1 text-ui-xs text-popover-foreground">
          Create a bot to attach this selection.
        </span>
      ) : null}
      {mutation.error === null ? null : (
        <span
          role="alert"
          className="rounded bg-popover p-1 text-ui-xs text-destructive"
        >
          {mutation.error.message}
        </span>
      )}
    </div>
  );
}
