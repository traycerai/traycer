import type { ReactNode } from "react";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useChatsAskingPermission } from "@/components/chat/use-open-chat-requests";
import { useAnsweringChat } from "@/components/task-bots/answering-chat";
import { Button } from "@/components/ui/button";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A permission in the chat that asks for it. A worker shows the person no
 * card: its bot or thread does (`ChildRequestStack`), so the worker's chat
 * says where the answer is waited for and opens that chat. `children`, the
 * card, stays in every other chat, and in a worker's while that other chat
 * would not show it, so a waiting turn can always be answered somewhere.
 */
export function AnsweredAbove(props: {
  /** Whether the person has something to answer in `children`. */
  readonly waiting: boolean;
  /** What stays in this chat under the line: rows nobody answers. */
  readonly kept: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const scope = useChatAttachmentScope();
  // Most cards wait for nothing: those follow no task.
  const epicId = props.waiting ? (scope?.epicId ?? "") : "";
  const chatId = scope?.chatId ?? "";
  const above = useAnsweringChat(epicId, chatId, scope?.hostId ?? null);
  // What the chat above lists by (`useChildChatRequests`).
  const listed = useChatsAskingPermission(epicId).has(chatId);
  if (!props.waiting || above === null || !listed) return props.children;
  return (
    <div className="flex flex-col gap-2">
      <WaitingAboveLine epicId={epicId} chat={above} />
      {props.kept}
    </div>
  );
}

function WaitingAboveLine(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
}): ReactNode {
  const { epicId, chat } = props;
  const name = displayTitle(chat.title, useChatTitleKind(chat.id));
  const { openTile } = useEpicTileNavigation();
  const buildOpenRef = useEpicAgentOpenRef({ epicId, nodeId: chat.id, name });
  return (
    <div
      data-testid="answered-above"
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-sm border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-ui-xs text-warning-foreground"
    >
      <span className="min-w-0 wrap-anywhere">
        Waiting for your approval in {name}
      </span>
      <Button
        type="button"
        size="xs"
        variant="warning-ghost"
        onClick={(event) => {
          openTile(
            {
              node: buildOpenRef(),
              target: { epicId },
              gesture: "explicit",
              modifiers: modifiersFromMouseEvent(event),
              placement: null,
              dedupe: true,
              source: "direct_ui",
            },
            "user",
          );
        }}
      >
        <span className="min-w-0 wrap-anywhere">Open {name}</span>
      </Button>
    </div>
  );
}
