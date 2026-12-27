import { use, useEffect } from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";

export function useActivityReplies(after: number | null): void {
  const transcript = use(TranscriptOnScreenContext);
  const visible = useTileBodyVisible();
  useEffect(() => {
    if (!visible || !transcript || after === null) return;
    return transcript.getState().watchActivityReplies(after);
  }, [after, transcript, visible]);
}
