import { useMemo, type ReactNode } from "react";
import type { OpenChatQueuedItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { isWaitingPersonSend } from "@/components/chat/chat-queue-utils";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  heldMessageForChat,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { UnsentPersonMessagesContext } from "./used-reply-next-steps";

/** Tells a chat's transcript what the person has sent that it does not hold. */
export function UnsentPersonMessagesProvider(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly queued: ReadonlyArray<OpenChatQueuedItem>;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, chatId, queued } = props;
  const userId = useAuthStore((s) => s.profile?.userId ?? null);
  const held = usePendingSandboxSendStore((s) =>
    heldMessageForChat(s.sends, { userId, epicId, chatId }),
  );
  const unsent = useMemo(
    () => [
      ...queued.filter(isWaitingPersonSend).map((item) => ({
        text: extractPlainTextFromComposerJSONContent(item.message.content),
        sentAt: item.createdAt,
      })),
      ...(held === null
        ? []
        : [
            {
              text: extractPlainTextFromComposerJSONContent(held.content),
              sentAt: held.createdAt,
            },
          ]),
    ],
    [held, queued],
  );
  return (
    <UnsentPersonMessagesContext value={unsent}>
      {props.children}
    </UnsentPersonMessagesContext>
  );
}
