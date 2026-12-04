import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * For a write whose wait on `handle` ended with `EpicSessionEndedError`.
 *
 * When the task's session was replaced in place, other than by a pool session
 * handing its writes to the next, the write may or may not have reached the
 * computer and the successor never lists it: the person is told what any write
 * whose answer never came back tells them. A session that ended because the
 * task closed leaves nothing to tell.
 */
export function noticeWriteEndedWithReplacedSession(
  handle: OpenEpicStoreHandle,
): void {
  const mounted = getOpenEpicRegistry().peek(handle.epicId);
  if (mounted !== null && mounted !== handle) toastIndeterminateHostWrite();
}
