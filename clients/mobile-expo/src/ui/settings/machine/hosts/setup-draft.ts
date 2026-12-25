import { browserTabId } from "@/lib/browser-tab-identity";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import type { JsonContent } from "@traycer/protocol/common/registry";

/** Leaves a new task on the start page, written and set to run on `hostId`. */
export function draftOnHost(hostId: string, content: JsonContent) {
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(null);
  drafts.setDraftContent(id, content, null);
  drafts.setResumeDraft(id);
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(composerSurfaceKey(browserTabId()), hostId);
  drafts.restoreDraftWorkspaceForHost(id, hostId);
}
