import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import { useEpicChatTitleQuery } from "@/hooks/chats/use-epic-chat-title-query";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import type { SandboxSetupVersion } from "./sandbox-setup-account";

export interface SandboxSetupSourceChat {
  readonly name: string;
  readonly open: () => void;
}

type WithSourceChat = (chat: SandboxSetupSourceChat | null) => ReactNode;

/**
 * Draws `children` with the chat `version` was proposed in, or with `null`
 * where the viewer cannot open it or the version does not say which it was.
 */
export function SandboxSetupWithSourceChat(props: {
  readonly version: SandboxSetupVersion;
  readonly children: WithSourceChat;
}): ReactNode {
  const { sourceTaskId, sourceChatId, sourceHostId } = props.version;
  const client = useOptionalHostClient();
  return client !== null && sourceTaskId && sourceChatId && sourceHostId ? (
    <NamedSourceChat
      client={client}
      taskId={sourceTaskId}
      chatId={sourceChatId}
      hostId={sourceHostId}
    >
      {props.children}
    </NamedSourceChat>
  ) : (
    props.children(null)
  );
}

function NamedSourceChat(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly children: WithSourceChat;
}): ReactNode {
  const { client, taskId, chatId, hostId } = props;
  const openChat = useOpenA2AMessagePeer();
  // The cloud answers for the viewer: no chat is one they may not read.
  const chat = useEpicChatTitleQuery({ client, taskId, chatId }).data?.chat;
  if (chat === undefined || chat === null) return props.children(null);
  const name = titleOrUntitled(chat.title, "chat");
  return props.children({
    name,
    open: () =>
      openChat(
        {
          epicId: taskId,
          agentId: chatId,
          hostId,
          title: chat.title,
          surface: "gui",
          bot: null,
        },
        name,
        null,
      ),
  });
}
