import {
  setTaskBoxAnnotations,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "./new-conversation-modal-store";
import { create } from "zustand";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

/** The modal cache follows the durable cards on its existing draft patch. */
interface NewConversationAnnotationState {
  readonly byEpicId: Readonly<
    Record<string, ReadonlyArray<BrowserAnnotationRecord> | undefined>
  >;
  readonly add: (epicId: string, record: BrowserAnnotationRecord) => void;
  readonly remove: (epicId: string, annotationId: string) => void;
  readonly clear: (epicId: string) => void;
}

const NONE: ReadonlyArray<BrowserAnnotationRecord> = [];

export const useNewConversationAnnotationStore =
  create<NewConversationAnnotationState>(() => ({
    byEpicId: {},
    add: (epicId, record) =>
      setTaskBoxAnnotations(epicId, [
        ...readNewConversationAnnotations(epicId),
        record,
      ]),
    remove: (epicId, annotationId) =>
      setTaskBoxAnnotations(
        epicId,
        readNewConversationAnnotations(epicId).filter(
          (record) => record.annotationId !== annotationId,
        ),
      ),
    clear: (epicId) => setTaskBoxAnnotations(epicId, []),
  }));

function seedTaskBoxCards(state: {
  readonly draftPatchesByEpicId: Readonly<
    Record<string, NewConversationModalDraftPatch | undefined>
  >;
}): void {
  useNewConversationAnnotationStore.setState({
    byEpicId: Object.fromEntries(
      Object.entries(state.draftPatchesByEpicId).flatMap(([epicId, patch]) =>
        patch?.browserAnnotations === undefined
          ? []
          : [[epicId, patch.browserAnnotations]],
      ),
    ),
  });
}
seedTaskBoxCards(useNewConversationModalStore.getState());
useNewConversationModalStore.subscribe((current, previous) => {
  if (current.draftPatchesByEpicId !== previous.draftPatchesByEpicId)
    seedTaskBoxCards(current);
});

export function readNewConversationAnnotations(
  epicId: string,
): ReadonlyArray<BrowserAnnotationRecord> {
  return useNewConversationAnnotationStore.getState().byEpicId[epicId] ?? NONE;
}
