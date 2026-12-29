import { useNavigate } from "@tanstack/react-router";
import type { RelayedChatPermission } from "@traycer/protocol/host/agent/gui/subscribe";
import { openTaskForChat } from "@/components/task-bots/task-panel/open-chat-in-task";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { relayedPermissionPlace } from "@/lib/chats/relayed-permission-place";

export function RelayedPermissionSource(props: {
  readonly source: RelayedChatPermission["source"];
}) {
  const navigate = useNavigate();
  const { epicId, chatId } = props.source;
  return (
    <button
      type="button"
      className="w-fit max-w-full text-left text-ui-xs wrap-anywhere text-muted-foreground underline underline-offset-2 pointer-fine:hover:text-foreground"
      onClick={() =>
        openTaskForChat(navigate, { taskId: epicId, chatId }, () =>
          openTaskChat(epicId, chatId, null),
        )
      }
    >
      {relayedPermissionPlace(props.source)}
    </button>
  );
}
