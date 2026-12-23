import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { useEpicStore } from "@/hooks/use-epic-store";
import { isEditableRole } from "@/lib/epic-permissions";
import { browserMutationKeys } from "@/lib/query-keys";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

/**
 * When the person's role on this open task stops being editable in this
 * window, tells the desktop to close the task's real tabs here.
 *
 * Tidy-up only: the network a real tab uses is its computer's, not the
 * task's, so nothing else depends on this, and a window that is not
 * connected simply keeps its tab until it is closed. Fires on the edge, once
 * per loss; a role that comes back and goes again fires again.
 */
export function useCloseRealTabsWhenNotEditable(epicId: string): void {
  const browserView = useRunnerHostOrNull()?.browserView ?? null;
  const notEditable = useEpicStore(
    (s) =>
      s.accessLost ||
      (s.permissionRole !== null && !isEditableRole(s.permissionRole)),
  );
  const { mutate } = useMutation({
    mutationKey: browserMutationKeys.closeRealTabsOfTask(epicId),
    mutationFn: async (): Promise<void> => {
      if (browserView === null) return;
      await browserView.closeRealTabsOfTask(epicId);
    },
  });
  const wasNotEditable = useRef(notEditable);
  useEffect(() => {
    const before = wasNotEditable.current;
    wasNotEditable.current = notEditable;
    if (before || !notEditable || browserView === null) return;
    mutate();
  }, [notEditable, browserView, mutate]);
}
