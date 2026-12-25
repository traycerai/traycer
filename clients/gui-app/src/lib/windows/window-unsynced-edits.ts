import { useSyncExternalStore } from "react";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { epicDisplayTitle } from "@/lib/display-title";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { UnsyncedEditsEntry } from "@/stores/epics/open-epic/session-registry";
import {
  openingsWithTypedText,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";

type UnsyncedEdits = ReadonlyArray<UnsyncedEditsEntry>;

let lastRead: UnsyncedEdits = [];

/**
 * What a reload of this window, its close or a quit would lose: the tasks'
 * unsynced edits, and the text typed for a chat that still waits for its
 * computer until a draft has it. One row for each task. Equal rows are the same array.
 */
export function readWindowUnsyncedEdits(): UnsyncedEdits {
  const rows = withTypedText(getOpenEpicRegistry().getUnsyncedEdits());
  if (!jsonValuesEqual(rows, lastRead)) lastRead = rows;
  return lastRead;
}

/** {@link readWindowUnsyncedEdits} for an exit that has just flushed the tasks' edits. */
export function readWindowUnsyncedEditsAfterFlush(): UnsyncedEdits {
  return withTypedText(getOpenEpicRegistry().getUnsyncedEditsAfterFlush());
}

/**
 * The part of it that can never be saved, however long the exit waits. An
 * update asks about this part only: other edits sync before it restarts.
 */
export function readWindowUnsyncableWork(): UnsyncedEdits {
  return withTypedText(getOpenEpicRegistry().unsyncableWork());
}

export function subscribeToWindowUnsyncedEdits(
  listener: () => void,
): () => void {
  const stops = [
    getOpenEpicRegistry().subscribe(listener),
    useOpeningSendStore.subscribe(listener),
  ];
  return () => stops.forEach((stop) => stop());
}

export function useWindowUnsyncedEdits(): UnsyncedEdits {
  return useSyncExternalStore(
    subscribeToWindowUnsyncedEdits,
    readWindowUnsyncedEdits,
    readWindowUnsyncedEdits,
  );
}

function withTypedText(unsynced: UnsyncedEdits): UnsyncedEdits {
  const byId = new Map(unsynced.map((entry) => [entry.epicId, entry]));
  for (const { id, content } of openingsWithTypedText()) {
    const entry = byId.get(id) ?? {
      epicId: id,
      title: epicDisplayTitle({
        title: tabNameOf(id),
        initialUserPrompt: extractPlainTextFromComposerJSONContent(content),
      }),
      queueSize: 0,
      isDirty: true,
    };
    // No sync takes this text, and its own draft has not taken it yet.
    byId.set(id, { ...entry, unsyncable: true });
  }
  return [...byId.values()];
}

/** The task's name, which its tab keeps when its session is closed. */
function tabNameOf(epicId: string): string {
  const { tabsById } = useEpicCanvasStore.getState();
  return (
    Object.values(tabsById).find((tab) => tab?.epicId === epicId)?.name ?? ""
  );
}
