import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

/** Installed once by desktop bootstrap and owned by the renderer document. */
export function installWindowReloadDirtyPublisher(
  report: (dirty: boolean) => void,
): void {
  const registry = getOpenEpicRegistry();
  let previous: boolean | null = null;
  const publish = () => {
    const dirty = registry.getUnsyncedEdits().length > 0;
    if (dirty === previous) return;
    report(dirty);
    previous = dirty;
  };
  // The registry notifies synchronously when a local edit latches isDirty.
  // Desktop reports over synchronous IPC on that same admission path.
  registry.subscribe(publish);
  publish();
}
