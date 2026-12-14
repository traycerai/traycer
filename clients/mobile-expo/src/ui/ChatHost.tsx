import { type ReactNode, useEffect, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import type { Chat, ComputerClient, Task } from "../client";
import { Action, common, Loading, useAppearance } from "./appearance";
import { resolveChatOwner } from "../live/tasks";

interface Props {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  cancel?: () => void;
  children: (owner: ComputerClient, chat: Chat) => ReactNode;
}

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
  const [owner, setOwner] = useState<ComputerClient | null>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true;
    if (failed) {
      const listener = AppState.addEventListener("change", (state) => {
        if (state === "active") fail(false);
      });
      return () => listener.remove();
    }
    void resolveChatOwner(computer, hostId, task.id, chat.id).then(
      (client) => {
        if (active) setOwner(client);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [computer, hostId, task.id, chat.id, failed]);
  if (owner) return children(owner, chat);
  return (
    <View
      style={[
        common.center,
        cancel && [StyleSheet.absoluteFill, { zIndex: 3 }],
        { backgroundColor: colors.background },
      ]}
    >
      {failed ? (
        <>
          <Text
            style={[common.body, { color: colors.text, textAlign: "center" }]}
          >
            Can’t reach this chat on its computer.
          </Text>
          <Action label="Try again" onPress={() => fail(false)} />
        </>
      ) : (
        <Loading label="Connecting to the chat’s computer…" />
      )}
      {cancel && <Action label="Cancel" onPress={cancel} />}
    </View>
  );
}
