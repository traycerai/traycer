import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { CHAT_DESCRIPTION_MAX_LENGTH } from "@traycer/protocol/host/epic/chat-description";
import { useState } from "react";
import { StyleSheet, TextInput } from "react-native";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  countsAreEmpty,
  shareBotKeepsPrivateNote,
} from "@/lib/chats/chat-privacy-hierarchy";
import { displayTitle } from "@/lib/display-title";
import type { ComputerClient, Task } from "../../../client";
import { type as text, useAppearance } from "../../appearance";
import { useNavigator, useStage } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { toast } from "../../shell/toast";
import { openBotSkills } from "../../tools/skills/open";
import {
  ConfirmArchiveBot,
  ConfirmDelete,
  ConfirmPrivate,
  privacyOf,
} from "../confirms";
import { deletePlan } from "../groups";
import { refreshTask, usePlaces, type TaskLive } from "../live";
import { ChangeComputer, type Source } from "../place/ChangeComputer";
import { ForkChat } from "../place/ForkChat";
import { failureText, setChatShared } from "../writes";
import { MascotEditor } from "./MascotEditor";
import { RunSettings } from "./RunSettings";

/** The description count shows from here on. */
const COUNT_FROM = CHAT_DESCRIPTION_MAX_LENGTH - 100;

/** What the fields hold until the settings' Save sends them. */
export interface ProfileForm {
  readonly name: string;
  readonly setName: (name: string) => void;
  /** Another bot of this person in the task has the name. */
  readonly taken: boolean;
  readonly description: string;
  readonly setDescription: (description: string) => void;
  readonly look: ChatAppearance;
  readonly setLook: (look: ChatAppearance) => void;
  readonly saving: boolean;
}

export function Profile({
  computer,
  task,
  live,
  bot,
  editable,
  own,
  form,
}: {
  computer: ComputerClient;
  task: Task;
  live: TaskLive;
  bot: TaskChatRow;
  /** This person may change the task. */
  editable: boolean;
  /** This person may also change the bot, which is theirs. */
  own: boolean;
  form: ProfileForm;
}) {
  const go = useNavigator();
  const { chat: open } = useStage();
  const { colors } = useAppearance();
  const places = usePlaces(computer);
  const { name, taken, description, look, saving } = form;
  const place = { taskId: task.id, chatId: bot.id, hostId: bot.hostId };

  const onGone = (ids: readonly string[]) => {
    go.dismissAll();
    if (open !== null && ids.includes(open.id)) go.openTask(task);
  };
  const confirm = (title: string, Sheet: typeof ConfirmDelete) =>
    go.present({
      title,
      detents: "fit",
      bare: true,
      render: () => (
        <Sheet
          computer={computer}
          taskId={task.id}
          chatId={bot.id}
          onGone={onGone}
        />
      ),
    });
  const refusal = deletePlan(live, bot, true).refused;
  const field = [text.body, styles.field, { color: colors.text }];
  const hostId = bot.hostId ?? live.sessionHostId;
  const source: Source = {
    computer,
    task,
    hostId,
    kind: "bot",
    chat: {
      id: bot.id,
      title: bot.title,
      kind: "bot",
      ...(bot.appearance ? { appearance: bot.appearance } : {}),
      ...(hostId === live.sessionHostId ? {} : { remoteHostId: hostId }),
    },
  };

  return (
    <>
      <Group
        title="Name"
        footer={
          taken
            ? `Another bot in this task is called ${name.trim()}. Pick a different name.`
            : undefined
        }
      >
        <TextInput
          accessibilityLabel="Name"
          clearButtonMode="while-editing"
          editable={editable && !saving}
          placeholder={displayTitle("", "bot")}
          placeholderTextColor={colors.muted}
          returnKeyType="done"
          value={name}
          onChangeText={form.setName}
          style={field}
        />
      </Group>
      <Group
        title="Description"
        footer={
          "The bot reads this, and other agents see it when they pick a bot." +
          (description.length >= COUNT_FROM
            ? ` ${description.length}/${CHAT_DESCRIPTION_MAX_LENGTH}`
            : "")
        }
      >
        <TextInput
          accessibilityLabel="Description"
          editable={own && !saving}
          maxLength={CHAT_DESCRIPTION_MAX_LENGTH}
          multiline
          placeholder="What this bot is for"
          placeholderTextColor={colors.muted}
          value={description}
          onChangeText={form.setDescription}
          style={[field, styles.tall]}
        />
      </Group>
      {own && (
        <Group>
          <Row
            title="Customize mascot"
            symbol="paintpalette"
            trailing="chevron"
            disabled={saving}
            onPress={() =>
              go.push({
                title: "Customize mascot",
                render: () => (
                  <MascotEditor
                    chatId={bot.id}
                    initial={look}
                    onChange={form.setLook}
                  />
                ),
              })
            }
          />
        </Group>
      )}
      <RunSettings
        computer={computer}
        place={place}
        editable={own}
        working={live.activity.working.has(bot.id)}
      />
      <Group>
        <Row
          title="Computer"
          symbol="desktopcomputer"
          value={places.get(hostId)?.name ?? computer.name}
          {...(own && computer.remote !== null
            ? {
                trailing: "chevron",
                disabled: saving,
                onPress: () =>
                  go.push({
                    title: "Change computer",
                    render: () => <ChangeComputer source={source} />,
                  }),
              }
            : {})}
        />
        {editable && computer.remote !== null && (
          <Row
            title="Fork bot"
            symbol="arrow.triangle.branch"
            trailing="chevron"
            disabled={saving}
            onPress={() =>
              go.push({
                title: "Fork bot",
                render: () => (
                  <ForkChat
                    source={source}
                    boundary={null}
                    initialHostId={hostId}
                    onlyHostIds={null}
                  />
                ),
              })
            }
          />
        )}
        <Row
          title="Skills"
          symbol="sparkles"
          trailing="chevron"
          onPress={() => void openBotSkills(go, computer, { ...place, hostId })}
        />
      </Group>
      <Privacy
        computer={computer}
        taskId={task.id}
        botId={bot.id}
        live={live}
        editable={own}
        confirm={() => confirm("Make private", ConfirmPrivate)}
      />
      {own && (
        <Group footer={refusal === null ? undefined : `Delete bot: ${refusal}`}>
          <Row
            title="Archive bot"
            symbol="archivebox"
            disabled={saving}
            onPress={() => confirm("Archive", ConfirmArchiveBot)}
          />
          <Row
            title="Delete bot"
            symbol="trash"
            tone="error"
            disabled={saving || refusal !== null}
            onPress={() => confirm("Delete", ConfirmDelete)}
          />
        </Group>
      )}
    </>
  );
}

/** Takes effect at once, not with Save. */
function Privacy({
  computer,
  taskId,
  botId,
  live,
  editable,
  confirm,
}: {
  computer: ComputerClient;
  taskId: string;
  botId: string;
  live: TaskLive;
  editable: boolean;
  confirm: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const row = live.cloudChats.find(
    (chat) => chat.isOwnedByViewer && chat.identity.chatId === botId,
  );
  if (
    row === undefined ||
    !computer.remote?.unaryVersion("epic.setCloudChatVisibility")
  )
    return null;
  const shared = row.visibility === "task";
  const counts = privacyOf(live, botId);
  async function write(share: boolean) {
    setBusy(true);
    try {
      await setChatShared(computer, taskId, botId, share);
      const note = share
        ? shareBotKeepsPrivateNote(counts.stayingPrivate)
        : null;
      if (note !== null) toast({ message: note });
      refreshTask(computer, taskId);
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn’t update sharing."),
      });
    }
    setBusy(false);
  }
  return (
    <Group
      title="Privacy"
      footer={
        shared
          ? "Collaborators on this task can view and clone this bot."
          : "Only you can see this bot and its threads."
      }
    >
      <Row
        title={shared ? "Make private" : "Share with task"}
        symbol={shared ? "eye.slash" : "person.2"}
        disabled={!editable || busy}
        onPress={() => {
          if (shared && !countsAreEmpty(counts.becomingPrivate)) confirm();
          else void write(!shared);
        }}
      />
    </Group>
  );
}

const styles = StyleSheet.create({
  field: { minHeight: 50, paddingHorizontal: 16, paddingVertical: 12 },
  tall: { minHeight: 84, textAlignVertical: "top" },
});
