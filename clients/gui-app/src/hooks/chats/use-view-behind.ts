import { useCallback, useSyncExternalStore } from "react";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";

const nothingToStop = (): void => undefined;

/** `ChatTranscriptViews.behind`, followed. `false` with no `views`. */
export function useViewBehind(
  views: ChatTranscriptViews | null,
  index: TranscriptIndex,
): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      views === null ? nothingToStop : views.subscribe(listener),
    [views],
  );
  return useSyncExternalStore(subscribe, () => views?.behind(index) === true);
}
