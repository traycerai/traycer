import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { useStatusReadFromNow } from "@/components/settings/move/use-status-read-from-now";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useStopNotesStore,
  type StopNote,
} from "@/stores/settings/stop-notes-store";

/** Every Stop note still waiting for its computer's results. */
export function StopNotes(): ReactNode {
  const notes = useStopNotesStore((state) => state.notes);
  return notes.map((note) => <StopNoteWatch key={note.id} note={note} />);
}

/**
 * Reads the status from now until the stop's results are no longer pending,
 * then says the lines once. An unreadable status, and a computer that shares
 * again, say nothing; null results are a stop with nothing to say.
 */
function StopNoteWatch(props: { readonly note: StopNote }): ReactNode {
  const { note } = props;
  const client = useHostClientForHostId(note.hostId);
  const { data, unread } = useStatusReadFromNow(client, note.hostId);
  const results = data?.stoppedAt === null ? null : (data?.stopResults ?? null);
  const waiting = !unread && (data === null || results?.state === "pending");
  // Said once per press, however often the effect runs.
  const said = useRef(false);
  useEffect(() => {
    if (waiting || said.current) return;
    said.current = true;
    const ended = results?.state === "ended" ? results.profileResults : [];
    for (const line of note.lines(ended)) toast(line);
    useStopNotesStore.getState().settle(note);
  }, [waiting, note, results]);
  return null;
}
