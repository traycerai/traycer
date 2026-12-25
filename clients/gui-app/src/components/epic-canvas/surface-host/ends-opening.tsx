import { use, useLayoutEffect } from "react";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { TranscriptShownContext } from "@/components/chat/transcript-shown-context";

/**
 * Drawn by the page that replaces a failed chat: the message and the message
 * box that stood in for the chat until it was ready go in the same commit.
 * Nothing else would end them, and the box has no chat left to send to.
 */
export function EndsOpening(): null {
  const transcript = use(TranscriptShownContext);
  const composer = use(RestoredComposerContext);
  useLayoutEffect(() => {
    transcript?.shown();
    composer?.lowerRowsDrawn();
  }, [composer, transcript]);
  return null;
}
