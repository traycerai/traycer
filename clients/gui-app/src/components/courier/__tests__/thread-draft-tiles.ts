import { waitFor } from "@testing-library/react";
import { paneOf } from "@/lib/chats/__tests__/placement-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";

export function prepareThreadDraftEnvironment(epicId: string): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "owner-1",
      userName: "Viewer",
      email: "viewer@example.test",
      avatarUrl: null,
    },
    { userId: "owner-1", username: "viewer" },
    [],
  );
  useEpicCanvasStore.getState().openEpicTab(epicId, "Task");
}

export async function closeThreadDraftTile(
  epicId: string,
  draftId: string,
): Promise<void> {
  const location = await waitFor(() => {
    const state = useEpicCanvasStore.getState();
    for (const [tabId, tab] of Object.entries(state.tabsById)) {
      if (tab?.epicId !== epicId) continue;
      const canvas = state.canvasByTabId[tabId];
      if (canvas === undefined) continue;
      const entry = Object.entries(canvas.tilesByInstanceId).find(
        ([, tile]) => tile?.type === "chat-draft" && tile.id === draftId,
      );
      if (entry === undefined) continue;
      const [instanceId] = entry;
      return { tabId, instanceId, paneId: paneOf(tabId, instanceId) };
    }
    throw new Error(`No open tile for draft ${draftId}`);
  });
  useEpicCanvasStore
    .getState()
    .closeCanvasTab(location.tabId, location.paneId, location.instanceId);
  await waitFor(() => {
    if (useChatDrafts.getState().has(draftId)) {
      throw new Error(`Draft ${draftId} is still open`);
    }
  });
}
