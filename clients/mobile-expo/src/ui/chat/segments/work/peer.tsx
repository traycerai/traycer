import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type {
  AgentMessagePeer,
  AgentMessagePeerOrigin,
} from "@traycer/protocol/host/agent/message-peer";
import type { ComputerClient } from "../../../../client";
import { openTaskNow } from "../../../../live/directory/task";
import { useAgent } from "../../../../live/directory/use-agent";
import { useNavigator } from "../../../shell/navigator";
import { Face } from "../../../task/Face";
import { useChatName, useTranscript } from "../context";

interface Peer {
  /** What it is called now, or null when it is not known here. */
  readonly name: string | null;
  /** A bot's own face. */
  readonly mark: ReactNode | undefined;
  /** Goes to its chat, at one message there. Null where nothing opens. */
  readonly open: ((jump: ChatTranscriptJumpTarget | null) => void) | null;
  readonly found: AgentMessagePeer | null;
}

/** The other end of a message, in this task or another. */
export function usePeer(
  agentId: string | null,
  origin: AgentMessagePeerOrigin | null,
): Peer {
  const { chat, computer, openChat, taskId } = useTranscript();
  const navigator = useNavigator();
  const found = useAgent({
    computer,
    taskId,
    chatId: chat.id,
    agentId,
    origin,
  });
  const listed = useChatName(agentId);
  if (found === null)
    return {
      name: listed,
      mark: undefined,
      open:
        listed === null || agentId === null ? null : () => openChat(agentId),
      found,
    };
  return {
    name: found.title ?? listed,
    mark: faceOf(computer, found),
    // A bot's own session is in no task, so there is no chat to open.
    open:
      found.bot !== null
        ? null
        : (jump) =>
            navigator.openChatId(
              { id: found.epicId, title: "" },
              found.agentId,
              jump === null ? null : { jump },
            ),
    found,
  };
}

function faceOf(
  computer: ComputerClient,
  { agentId, bot, epicId }: AgentMessagePeer,
): ReactNode | undefined {
  const census = openTaskNow(computer, epicId)?.census;
  if (census === undefined || bot !== null) return undefined;
  if (chatTitleKindIn(census, agentId) !== "bot") return undefined;
  return (
    <View style={styles.face}>
      <Face
        chatId={agentId}
        appearance={census.chats.byId[agentId]?.appearance ?? null}
        size={16}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  face: { width: 18, alignItems: "center" },
});
