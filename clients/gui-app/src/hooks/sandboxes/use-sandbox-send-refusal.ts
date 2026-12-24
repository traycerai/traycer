import { useCallback, useLayoutEffect, useRef } from "react";
import { useHeldChatMessage } from "@/hooks/sandboxes/use-chat-sandbox-start";
import {
  sandboxSendRefusal,
  type ChatBoxSandbox,
} from "@/lib/sandboxes/chat-sandbox-state";

/**
 * Why nobody sends from this chat's tile now because of its sandbox, or
 * `null`. `refusalNow` answers as of the call, for a send a dialog confirms.
 */
export function useSandboxSendRefusal(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly box: ChatBoxSandbox | undefined;
}): {
  readonly refusal: string | null;
  readonly refusalNow: () => string | null;
} {
  const held = useHeldChatMessage(input.epicId, input.chatId);
  const refusal = sandboxSendRefusal(input.box, held);
  const live = useRef(refusal);
  useLayoutEffect(() => {
    live.current = refusal;
  }, [refusal]);
  const refusalNow = useCallback(() => live.current, []);
  return { refusal, refusalNow };
}
