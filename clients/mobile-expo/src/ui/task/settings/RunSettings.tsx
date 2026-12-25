import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { RunControls } from "../../chat/pickers/RunControls";
import { useRun } from "../../chat/pickers/run";
import { AppText } from "../../shell/controls";
import { Group, Row, SkeletonRows } from "../../shell/rows";
import { useScreenActive } from "../../shell/stack";
import { toast } from "../../shell/toast";
import { ownerWhile, type ChatPlace } from "../writes";

type Read =
  | { readonly state: "loading" | "failed" }
  | {
      readonly state: "ready";
      readonly owner: ComputerClient;
      readonly settings: ChatRunSettings | null;
    };

/**
 * The agent, account, model, effort and permissions a bot runs with. A change
 * is saved as it is made and applies from the bot's next message.
 */
export function RunSettings({
  computer,
  place,
  editable,
  working,
}: {
  computer: ComputerClient;
  place: ChatPlace;
  editable: boolean;
  working: boolean;
}) {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { taskId, chatId, hostId } = place;
  useEffect(() => {
    const here = new AbortController();
    const { signal } = here;
    async function load(): Promise<Read> {
      const owner =
        computer.remote === null
          ? computer
          : await ownerWhile(computer, hostId, signal);
      if (owner.remote === null)
        return { state: "ready", owner, settings: null };
      const { settings } = await request(
        owner.remote,
        "epic.getChatRunSettings",
        { epicId: taskId, chatId },
      );
      return { state: "ready", owner, settings };
    }
    void load().then(
      (next) => signal.aborted || setRead(next),
      () => signal.aborted || setRead({ state: "failed" }),
    );
    return () => here.abort();
  }, [computer, taskId, chatId, hostId, attempt]);
  return (
    <Group
      title="Runs with"
      footer={
        working ? "A change applies from the bot’s next message." : undefined
      }
    >
      {read.state === "ready" ? (
        <Controls
          key={read.owner.remote?.hostId}
          owner={read.owner}
          place={place}
          settings={read.settings}
          editable={editable}
          working={working}
        />
      ) : read.state === "loading" ? (
        <SkeletonRows count={1} />
      ) : (
        <Row
          title="Couldn’t load these settings. Try again"
          symbol="arrow.clockwise"
          onPress={() => {
            setRead({ state: "loading" });
            setAttempt((count) => count + 1);
          }}
        />
      )}
    </Group>
  );
}

function Controls({
  owner,
  place,
  settings: saved,
  editable,
  working,
}: {
  owner: ComputerClient;
  place: ChatPlace;
  settings: ChatRunSettings | null;
  editable: boolean;
  working: boolean;
}) {
  const [settings, setSettings] = useState(saved);
  const active = useScreenActive();
  const run = useRun({
    computer: owner,
    target: {
      kind: "chat",
      epicId: place.taskId,
      chatId: place.chatId,
      line: null,
    },
    settings,
    settingsPending: false,
    accountChosen: true,
    active,
    onSettings: ({ settings: next }) => {
      setSettings(next);
      const { remote } = owner;
      if (remote === null) return;
      void enqueuePersistChatRunSettings(
        (params) => request(remote, "epic.updateChatRunSettings", params),
        { epicId: place.taskId, chatId: place.chatId, settings: next },
      ).then((written) => {
        if (written === null)
          toast({
            tone: "error",
            message: "Couldn’t save the bot’s settings. Try again.",
          });
      });
    },
  });
  return (
    <View style={styles.row}>
      <AppText kind="body" style={styles.label}>
        Model and permissions
      </AppText>
      <RunControls
        run={run}
        disabled={!editable}
        turnActive={working}
        onSheet={() => undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, gap: 4 },
  label: { flexShrink: 1 },
});
