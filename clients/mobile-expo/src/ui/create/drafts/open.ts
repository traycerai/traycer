import { useEffect } from "react";
import {
  isOpenLandingDraft,
  resumableLandingDraftId,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useReopenedLandingDraftsStore } from "@/stores/home/reopened-landing-drafts-store";

/** What "Start a factory" writes in the message, for the person to finish. */
export const FACTORY_TEXT = "/factory-onboarding lets build a factory for";

/**
 * What "New task" opens. The phone has one start page, so with no text it is
 * the new task already open there, whatever that holds.
 */
export function startNewTask(text: string | null) {
  const store = useLandingDraftStore.getState();
  if (text === null) {
    if (resumableLandingDraftId() === null) mint();
    return;
  }
  const id = mint();
  store.setDraftContent(
    id,
    {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
    null,
  );
}

export function openDraft(id: string) {
  useReopenedLandingDraftsStore.getState().markReopened(id);
  useLandingDraftStore.getState().openDraft(id);
}

/** The draft on the start page. There always is one while the page is open. */
export function useStartDraftId(): string | null {
  const id = useLandingDraftStore((state) => {
    const row = state.drafts.find((item) => item.id === state.resumeDraftId);
    return row !== undefined && isOpenLandingDraft(row) ? row.id : null;
  });
  useEffect(() => {
    if (id === null) startNewTask(null);
  }, [id]);
  return id;
}

function mint(): string {
  const store = useLandingDraftStore.getState();
  const id = store.createDraft(null);
  store.setResumeDraft(id);
  return id;
}
