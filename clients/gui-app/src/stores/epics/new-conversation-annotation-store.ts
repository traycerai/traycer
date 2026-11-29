import {
  setTaskBoxAnnotations,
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
  setTaskBoxAnnotations(epicId, (records) => [...records, record]);
}

export function removeNewConversationAnnotation(
  epicId: string,
  annotationId: string,
): void {
  setTaskBoxAnnotations(epicId, (records) => {
    const next = records.filter(
      (record) => record.annotationId !== annotationId,
    );
    return next.length === records.length ? records : next;
  });
}
