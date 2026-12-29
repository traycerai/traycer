import { useCallback, useMemo } from "react";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import {
  readNewConversationAnnotations,
  setNewConversationAnnotations,
} from "@/stores/epics/new-conversation-modal-store";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  CREATE_CHAT_ANNOTATION_REQUIREMENT,
  supportsCreateChatAnnotations,
} from "@/lib/host/read-negotiated-method-version";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import {
  pictureFileName,
  placeCanvasAnnotation,
} from "./canvas-annotation-attach";
import {
  pictureDeadline,
  takeElementPicture,
  type CanvasAnnotationCapture,
} from "./canvas-element-picture";

export interface CanvasAnnotationNewChat {
  /**
   * Whether the tab's host can create a chat whose first message carries the
   * card. Below that, New chat is not offered at all: offering it and
   * delivering a message without the card would be worse than its absence.
   */
  readonly supported: boolean;
  /**
   * Captures the element, puts the annotation into
   * the new-conversation modal's draft and opens the modal. Nothing is
   * created until the user sends.
   */
  readonly send: (
    input: CanvasAnnotationCapture & {
      readonly record: CanvasAnnotationRecord;
    },
  ) => Promise<boolean>;
}

export function useCanvasAnnotationNewChat(
  scope: CanvasAnnotationScope,
): CanvasAnnotationNewChat {
  // Read by host id, not through a client: this runs inside the artifact's
  // frame overlays and comment popovers, outside any host runtime provider.
  const hostIds = useMemo(() => [scope.hostId], [scope.hostId]);
  const version =
    useHostNegotiatedMethodVersions(
      hostIds,
      CREATE_CHAT_ANNOTATION_REQUIREMENT.method,
    ).get(scope.hostId) ?? null;
  const supported = supportsCreateChatAnnotations(version);
  const openModal = useNewConversationModalOpenStore((state) => state.open);
  const { epicId, viewTabId } = scope;
  const send = useCallback(
    async (
      input: CanvasAnnotationCapture & {
        readonly record: CanvasAnnotationRecord;
      },
    ): Promise<boolean> => {
      const userId = signedInUserId();
      if (userId === null) return false;
      const lifetime = captureAccountWriteLifetime();
      const stillCurrent = () =>
        signedInUserId() === userId && accountWriteLifetimeCurrent(lifetime);
      // Capture first, before the modal opens over the element.
      const signal = pictureDeadline();
      const picture = await takeElementPicture(
        input,
        pictureFileName(input.record),
        signal,
      );
      if (!stillCurrent()) return false;
      const placed = await placeCanvasAnnotation(
        input.record,
        picture,
        signal,
        (record) => {
          if (!stillCurrent()) return null;
          setNewConversationAnnotations(epicId, userId, [
            ...readNewConversationAnnotations(epicId),
            record,
          ]);
          return true;
        },
      );
      if (placed === null) return false;
      openModal({
        epicId,
        tabId: viewTabId,
        placement: null,
        parentId: null,
        // An artifact lives on every host serving the epic, so the new chat
        // takes the epic's normal placement rather than a named machine.
        hostId: null,
      });
      return true;
    },
    [epicId, viewTabId, openModal],
  );
  return { supported, send };
}
