import type { SFSymbol } from "expo-symbols";
import { type ReactNode, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { chatRow } from "@/components/task-bots/chat-rows";
import { messageBotTargets } from "@/components/task-bots/message-bot-about-chat";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { taskChatMentionEntry } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { hostOptionTeamOwner } from "@/components/settings/host-scope/host-option-model";
import { ownBotsInOrder } from "@/lib/bots-in-tasks/bot-order";
import { requestComposerMention } from "@/lib/composer/composer-mention-request";
import { mentionAttachmentFromSuggestion } from "@/lib/composer/mentions/attachments";
import { taskMentionTitleFromRawTitle } from "@/lib/composer/mentions/task-mention-helpers";
import { chatNoun, displayTitle } from "@/lib/display-title";
import type { Chat, ComputerClient } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, MenuButton, Symbol } from "../../parts";
import { type Navigator, useNavigator } from "../../shell/navigator";
import { useHostList, useTaskLive } from "../../task/live";
import { ChangeComputer, type Source } from "../../task/place/ChangeComputer";
import { ForkChat } from "../../task/place/ForkChat";
import { Surface } from "../Chrome";
import { BannerButton } from "../pickers/Banner";
import { type AwayOwner, type AwayReason, awayNotice } from "./away";

/** The notice in the place of a message field nobody can write in. */
export function ClosedNotice({
  symbol,
  text,
  children,
}: {
  symbol: SFSymbol;
  text: string;
  /** What can be done about it, or null. */
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <Surface style={styles.closed}>
      <View style={styles.line}>
        <Symbol name={symbol} size={15} color={colors.muted} />
        <AppText
          kind="footnote"
          tone="muted"
          accessibilityLiveRegion="polite"
          style={styles.words}
        >
          {text}
        </AppText>
      </View>
      {children !== null && <View style={styles.actions}>{children}</View>}
    </Surface>
  );
}

/** Picks another computer for the chat to continue on. */
export function openChangeComputer(go: Navigator, source: Source): void {
  go.present({
    title: "Change computer",
    detents: "full",
    render: () => <ChangeComputer source={source} />,
  });
}

/** Copies the chat into a new one of the person's own. */
export function openClone(go: Navigator, source: Source): void {
  const { computer, hostId } = source;
  go.present({
    title: "Clone",
    detents: "full",
    render: () => (
      <ForkChat
        source={source}
        boundary={null}
        initialHostId={computer.remote?.hostId ?? hostId}
        onlyHostIds={null}
      />
    ),
  });
}

/** Stands for the field while the chat's computer is away. */
export function AwayField({
  source,
  owner,
  refused,
}: {
  source: Source;
  owner: Exclude<AwayOwner, "team">;
  /** The chat's computer answered that it no longer has the chat. */
  refused: boolean;
}) {
  const go = useNavigator();
  const { computer, hostId, kind } = source;
  const { hosts, status } = useHostList(computer);
  const host = hosts.find((option) => option.hostId === hostId);
  const reason: AwayReason = refused
    ? "refused"
    : host === undefined
      ? status === "ready"
        ? "gone"
        : "silent"
      : host.connectable
        ? "silent"
        : "offline";
  const { text, action } = awayNotice({
    reason,
    owner:
      host !== undefined && hostOptionTeamOwner(host) !== null ? "team" : owner,
    computer: host?.name ?? null,
    noun: chatNoun(kind),
    cloneOn: computer.name || "the connected computer",
  });
  return (
    <ClosedNotice symbol="desktopcomputer" text={text}>
      {action === "move" ? (
        <BannerButton
          label="Change computer"
          onPress={() => openChangeComputer(go, source)}
        />
      ) : (
        <BannerButton label="Clone" onPress={() => openClone(go, source)} />
      )}
    </ClosedNotice>
  );
}

/** For a chat on a computer that runs an older Traycer. */
export function OlderActions({ source }: { source: Source }) {
  const go = useNavigator();
  const { hosts } = useHostList(source.computer);
  return (
    <>
      {hosts.some((host) => host.hostId === source.hostId) && (
        <BannerButton
          label="Update Traycer"
          onPress={() => go.openSettings("host")}
        />
      )}
      {source.chat.kind === undefined && (
        <BannerButton label="Clone" onPress={() => openClone(go, source)} />
      )}
    </>
  );
}

/**
 * Opens a bot with this chat mentioned in its message field: the bot the chat
 * belongs to, or another one of the task from the menu. Nothing where the
 * person has no bot in the task to message.
 */
export function MessageBot({
  computer,
  taskId,
  taskTitle,
  chat,
}: {
  computer: ComputerClient;
  taskId: string;
  taskTitle: string;
  chat: Chat;
}) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, taskId);
  const { census, uncheckedChatIds, botOrder } = live;
  const targets = useMemo(
    () =>
      chatRow(census.chats.byId, chat.id) === null
        ? null
        : messageBotTargets(
            census,
            chat.id,
            (bot) => bot.ownedByViewer && !uncheckedChatIds.includes(bot.id),
          ),
    [census, uncheckedChatIds, chat.id],
  );
  const others = useMemo(
    () =>
      targets === null
        ? []
        : ownBotsInOrder(targets.others, (bot) => bot.id, botOrder),
    [targets, botOrder],
  );
  if (targets === null) return null;
  const message = (bot: TaskChatRow) => {
    const entry = taskChatMentionEntry({
      state: census,
      epicId: taskId,
      epicTitle: taskMentionTitleFromRawTitle(taskTitle),
      chatId: chat.id,
      currentChatId: null,
    });
    const mention =
      entry === null ? null : mentionAttachmentFromSuggestion(entry);
    if (mention !== null)
      requestComposerMention({ epicId: taskId, chatId: bot.id }, mention);
    go.openChatId({ id: taskId, title: taskTitle }, bot.id, null);
  };
  return (
    <>
      <BannerButton
        label={`Message ${displayTitle(targets.primary.title, "bot")}`}
        onPress={() => message(targets.primary)}
      />
      {others.length > 0 && (
        <MenuButton
          title="Message another bot"
          items={others.map((bot) => ({
            title: displayTitle(bot.title, "bot"),
            onPress: () => message(bot),
          }))}
        >
          <BannerButton label="Another bot…" onPress={null} />
        </MenuButton>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  closed: {
    minHeight: 52,
    borderRadius: 26,
    borderCurve: "continuous",
    paddingHorizontal: 16,
    paddingVertical: 10,
    justifyContent: "center",
    gap: 8,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  words: { flex: 1 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingLeft: 25,
  },
});
