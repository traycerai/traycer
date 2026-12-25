import { type ReactNode, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { Chat, ComputerClient, Task } from "../client";
import { useReadable } from "../live/directory/use-readable";
import { chatServing } from "../live/serving";
import { Action, common, Loading, useAppearance } from "./appearance";
import { RestingLine } from "./create/sandbox/resting";
import { titleKind } from "./chat/composer/access";
import { AwayField } from "./chat/composer/ClosedNotice";
import { ChatRefusedContext } from "./chat/composer/refused";
import { EmptyState } from "./parts";

interface Props {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  cancel?: () => void;
  children: (owner: ComputerClient, chat: Chat) => ReactNode;
}

/** Opens a chat through whatever serves it: its computer, or its cloud copy. */
export function ChatHost(props: Props) {
  const { chat, task, computer, children } = props;
  if (!chat.remoteHostId) return children(computer, chat);
  return (
    <RemoteChat
      key={JSON.stringify([task.id, chat.remoteHostId, chat.id])}
      {...props}
      hostId={chat.remoteHostId}
    />
  );
}

function RemoteChat({
  computer,
  task,
  chat,
  cancel,
  children,
  hostId,
}: Props & { hostId: string }) {
  const { colors } = useAppearance();
  const serving = useMemo(
    () => chatServing(computer, { hostId, taskId: task.id, chatId: chat.id }),
    [computer, hostId, task.id, chat.id],
  );
  const { place, client, refused } = useReadable(serving);
  if (client !== null)
    return (
      <ChatRefusedContext value={refused}>
        {children(client, chat)}
      </ChatRefusedContext>
    );
  return (
    <View
      style={[
        common.center,
        cancel && [StyleSheet.absoluteFill, { zIndex: 3 }],
        { backgroundColor: colors.background },
      ]}
    >
      {place === "nowhere" ? (
        <>
          <EmptyState
            symbol="desktopcomputer.trianglebadge.exclamationmark"
            title="Can’t reach this chat on its computer."
            action={{ label: "Try again", onPress: serving.retry }}
          />
          <RestingLine taskId={task.id} chat={chat} session={null} />
          {computer.remote !== null && (
            <View style={styles.away}>
              <AwayField
                source={{ computer, task, chat, kind: titleKind(chat), hostId }}
                owner="viewer"
                refused={refused}
              />
            </View>
          )}
        </>
      ) : (
        <Loading label="Connecting to the chat’s computer…" />
      )}
      {cancel && <Action label="Cancel" onPress={cancel} />}
    </View>
  );
}

const styles = StyleSheet.create({
  away: { alignSelf: "stretch", paddingHorizontal: 16 },
});
