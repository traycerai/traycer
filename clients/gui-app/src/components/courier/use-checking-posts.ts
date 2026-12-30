import { use, useEffect } from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { canHaveCheckingPost, type ActivityLine } from "./outside-activity";

export function useCheckingPosts(line: ActivityLine | null): void {
  const transcript = use(TranscriptOnScreenContext);
  const visible = useTileBodyVisible();
  useEffect(() => {
    if (!visible || !transcript || !line || line.checkPostsAfter === null)
      return;
    const targets: string[] = [];
    for (const conversation of line.conversations)
      for (const { arrival } of conversation.parts)
        if (arrival && canHaveCheckingPost(arrival)) {
          targets.push(arrival.messageId);
          if (arrival.deliveryId) targets.push(arrival.deliveryId);
        }
    return transcript
      .getState()
      .watchCheckingPosts(line.checkPostsAfter, targets);
  }, [line, transcript, visible]);
}
