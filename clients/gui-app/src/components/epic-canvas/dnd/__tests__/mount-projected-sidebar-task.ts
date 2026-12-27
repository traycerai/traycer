import { onTestFinished, vi } from "vitest";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

/** Publish the already-mounted task to the tab used by a drag fixture. */
export function publishMountedSidebarTask(epicId: string, tabId: string): void {
  const controller = getEpicSessionController();
  const read = controller.readTabSnapshot.bind(controller);
  const snapshot = vi
    .spyOn(controller, "readTabSnapshot")
    .mockImplementation((taskId, viewTabId) => {
      const current = read(taskId, viewTabId);
      return taskId === epicId && viewTabId === tabId
        ? {
            ...current,
            handle: getOpenEpicRegistry().peek(epicId),
            artifactIndexSession: null,
          }
        : current;
    });
  onTestFinished(() => {
    snapshot.mockRestore();
  });
}
