import { use, useEffect } from "react";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { canHaveActivityReply, type ActivityLine } from "./outside-activity";

export function useActivityReplies(line: ActivityLine | null): void {
  const transcript = use(TranscriptOnScreenContext);
  const visible = useTileBodyVisible();
  useEffect(() => {
    if (!visible || !transcript || !line || line.replySearchAfter === null)
      return;
    const targets: string[] = [];
    for (const conversation of line.conversations)
      for (const { arrival } of conversation.parts)
        if (arrival && canHaveActivityReply(arrival)) {
          targets.push(arrival.messageId);
          if (arrival.deliveryId) targets.push(arrival.deliveryId);
        }
    return transcript
      .getState()
      .watchActivityReplies(line.replySearchAfter, targets);
  }, [line, transcript, visible]);
}
