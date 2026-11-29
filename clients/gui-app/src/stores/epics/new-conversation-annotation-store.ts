import {
  updateTaskBoxAnnotations,
  useNewConversationModalStore,
} from "./new-conversation-modal-store";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

const NONE: ReadonlyArray<BrowserAnnotationRecord> = [];

export function useNewConversationAnnotations(
  epicId: string,
): ReadonlyArray<BrowserAnnotationRecord> {
  return useNewConversationModalStore(
    (state) => state.draftPatchesByEpicId[epicId]?.browserAnnotations ?? NONE,
  );
}

export function readNewConversationAnnotations(
  epicId: string,
): ReadonlyArray<BrowserAnnotationRecord> {
  return (
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
      ?.browserAnnotations ?? NONE
  );
}

export function addNewConversationAnnotation(
  epicId: string,
  record: BrowserAnnotationRecord,
): void {
  updateTaskBoxAnnotations(epicId, (current) => [...current, record]);
}

export function removeNewConversationAnnotation(
  epicId: string,
  annotationId: string,
): void {
  updateTaskBoxAnnotations(epicId, (current) => {
    const next = current.filter(
      (record) => record.annotationId !== annotationId,
    );
    return next.length === current.length ? null : next;
  });
}
