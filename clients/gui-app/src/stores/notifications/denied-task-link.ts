import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import { isMobileApp } from "@/lib/mobile-app";
import { taskLinkRefusedToast } from "@/lib/toast/channels";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";

export interface DeniedTaskLink {
  readonly id: string;
  readonly viewer: number;
  readonly userId: string;
  readonly taskId: string;
}

export const useDeniedTaskLink = create<{ link: DeniedTaskLink | null }>(
  () => ({ link: null }),
);

export function showDeniedTaskLink(taskId: string): void {
  const state = useAuthStore.getState();
  const userId = signedInUserId(state);
  if (!userId) return;
  if (!state.contextMetadata?.directory && !isMobileApp()) {
    taskLinkRefusedToast.info("This task isn’t available");
    return;
  }
  useDeniedTaskLink.setState({
    link: { id: uuidv4(), viewer: currentViewerGeneration(), userId, taskId },
  });
}
