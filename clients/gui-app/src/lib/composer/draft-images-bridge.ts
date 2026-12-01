import type { DraftImagesBridge } from "@traycer-clients/shared/platform/draft-images";
import { isRecord } from "@/lib/editor/prosemirror-json";

const BRIDGE_METHODS = [
  "put",
  "get",
  "list",
  "importedPartitions",
  "markImported",
  "clear",
  "collect",
  "onPrepare",
  "answer",
  "onSettled",
  "onCleared",
] as const;

function isDraftImagesBridge(value: unknown): value is DraftImagesBridge {
  return (
    isRecord(value) &&
    BRIDGE_METHODS.every((method) => typeof value[method] === "function")
  );
}

/**
 * The desktop main process's draft image store, or `null` on the web and the
 * phone, where draft images stay in this runtime's IndexedDB partition.
 */
export function desktopDraftImages(): DraftImagesBridge | null {
  const runnerHost: unknown = Reflect.get(globalThis, "runnerHost");
  if (!isRecord(runnerHost)) return null;
  const bridge = runnerHost.draftImages;
  return isDraftImagesBridge(bridge) ? bridge : null;
}
