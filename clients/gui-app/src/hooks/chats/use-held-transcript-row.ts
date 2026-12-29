import { useEffect } from "react";
import {
  holdTranscriptRow,
  transcriptRowKeyOf,
} from "@/lib/sandbox/overlay-owner";

/**
 * Keeps the transcript row around `inside` drawn until it is null again, for a
 * panel that row draws: the person may scroll the chat while they reach for
 * their phone.
 */
export function useHeldTranscriptRow(inside: Element | null): void {
  useEffect(() => {
    const row = transcriptRowKeyOf(inside);
    return row === null ? undefined : holdTranscriptRow(row);
  }, [inside]);
}
