import type { ReactNode } from "react";
import { FilePlus } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { useChatDrafts } from "@/stores/task-bots/chat-draft-store";

/** A New bot or New thread tab's icon: the one its chat's tab will have. */
export function ChatDraftMark(props: { readonly draftId: string }): ReactNode {
  const draft = useChatDrafts((drafts) => drafts.get(props.draftId));
  // Not read from this device yet.
  if (draft === undefined)
    return <FilePlus className="size-3.5 shrink-0 text-muted-foreground" />;
  return draft.thread === null ? (
    <BotMascot chatId={draft.chatId} appearance={null} taskId={null} />
  ) : (
    <ThreadMark className="size-3.5" />
  );
}
