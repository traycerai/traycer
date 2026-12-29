import { createContext, useMemo } from "react";
import { connectionOfNote } from "@traycer/protocol/persistence/epic/connection-note-id";
import { courierRowPlaces } from "@/components/courier/courier-transcript-projection";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The rows that hold the last note about their connection. Only these offer a
 * way back, so a chat that heard of one connection many times offers it once.
 */
export const NewestConnectionNotesContext = createContext<ReadonlySet<string>>(
  new Set(),
);

/** By the whole index, so a note that isn't loaded counts too. */
export function newestConnectionNotes(
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: TranscriptWindow | null,
): ReadonlySet<string> {
  const newest = new Map<string, string>();
  const read = (rowId: string): void => {
    const connection = connectionOfNote(rowId);
    if (connection !== null) newest.set(connection, rowId);
  };
  const places =
    transcriptWindow === null ? null : courierRowPlaces(transcriptWindow);
  if (transcriptWindow !== null && places !== null) {
    for (let ordinal = 0; ordinal < transcriptWindow.rowCount; ordinal += 1) {
      const rowId = places.rowIdAt(ordinal);
      if (rowId !== undefined) read(rowId);
    }
  }
  // A row the index doesn't name yet stands after every row it does.
  for (const { id } of messages) {
    if (connectionOfNote(id) !== null && places?.ordinalOf(id) === undefined)
      read(id);
  }
  return new Set(newest.values());
}

/** The same set until a note comes in, whatever else the chat does. */
export function useNewestConnectionNotes(
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: TranscriptWindow | null,
): ReadonlySet<string> {
  const newest = useMemo(
    () => newestConnectionNotes(messages, transcriptWindow),
    [messages, transcriptWindow],
  );
  return useStableValue(
    newest,
    (held, next) =>
      held.size === next.size && [...next].every((rowId) => held.has(rowId)),
  );
}
