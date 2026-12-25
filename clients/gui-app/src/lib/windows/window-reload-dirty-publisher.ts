import {
  readWindowUnsyncedEdits,
  subscribeToWindowUnsyncedEdits,
} from "@/lib/windows/window-unsynced-edits";

/** Installed once by desktop bootstrap and owned by the renderer document. */
export function installWindowReloadDirtyPublisher(
  report: (dirty: boolean) => void,
): void {
  let previous: boolean | null = null;
  const publish = () => {
    const dirty = readWindowUnsyncedEdits().length > 0;
    if (dirty === previous) return;
    report(dirty);
    previous = dirty;
  };
  // Both stores notify synchronously when a local edit latches isDirty or is
  // held. Desktop reports over synchronous IPC on that same admission path.
  subscribeToWindowUnsyncedEdits(publish);
  publish();
}
