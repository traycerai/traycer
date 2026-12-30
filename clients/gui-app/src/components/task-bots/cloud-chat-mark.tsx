import { useMemo, type ReactNode } from "react";
import type { BotMascotSize } from "@/components/task-bots/bot-mascot-frame";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import { cloudChatRoles } from "@/components/task-bots/task-panel/cloud-chat-roles";
import { useRailTeammates } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import type { ResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";

/**
 * The mark of a chat of the open task `epicId` that the task does not record,
 * by the list the Bots panel reads its team's bots from. Pass it as the
 * `fallback` of a `TaskChatMark`, so the list is read only for such a chat.
 * `fallback` is the surface's own icon, for a chat the list does not have.
 */
export function CloudChatMark(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly className: string;
  readonly mascotSize: BotMascotSize;
  readonly fallback: ReactNode;
}): ReactNode {
  const { chatId, epicId } = props;
  const { rows } = useRailTeammates(epicId, undefined);
  const mark = useMemo<ResolvedTaskChatMark | null>(() => {
    const named = rows.filter(({ identity }) => identity.chatId === chatId);
    // A person's copy can share the id of the team's chat, which is the one a
    // mention reaches.
    const row =
      named.find(({ identity }) => identity.ownerUserId.startsWith("env_")) ??
      named.at(0);
    if (row === undefined) return null;
    const role = cloudChatRoles({
      rows,
      heldParentKind: () => null,
      ownChatIds: [],
    }).get(cloudChatRowKey(row.identity));
    if (role === "bot") return { kind: "bot", chatId, appearance: null };
    return role === "thread" || role === "agent" ? { kind: role } : null;
  }, [rows, chatId]);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      taskId={epicId}
      className={props.className}
      fallback={props.fallback}
      mascotSize={props.mascotSize}
    />
  );
}
