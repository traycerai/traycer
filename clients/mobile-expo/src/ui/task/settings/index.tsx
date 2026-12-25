import { CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  getNegotiatedStreamMethodVersion,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useMemo, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { appendBlocksToChatDraft } from "@/components/chat/quote/append-quote-to-draft";
import type { BotSettingsFieldWrite } from "@/components/task-bots/bot-channels/use-bot-channels-form";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { displayTitle } from "@/lib/display-title";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  chatMascot,
  drawsSameMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import type { Chat, ComputerClient, Task } from "../../../client";
import { call } from "../../../live/directory/rpc";
import { Cell, useCell } from "../../settings/machine/cell";
import { fleetOf } from "../../settings/machine/fleet";
import { useBar } from "../../shell/bar";
import { AppText, EmptyState, haptic, Segmented } from "../../shell/controls";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { Group, SkeletonRows } from "../../shell/rows";
import { ownBots } from "../create";
import { Face } from "../Face";
import { refreshTask, useTaskLive, type TaskLive } from "../live";
import { useNames } from "../published/names";
import { Rename } from "../sheets";
import { renameChat, setChatAppearance, setChatDescription } from "../writes";
import { Channels } from "./connectors/Channels";
import {
  connectorsBlockSave,
  ConnectorPagesProvider,
  ConnectorScope,
  connectorWrites,
  useConnectorForms,
  useConnectorPagesFor,
  type ConnectorForms,
  type ConnectorView,
} from "./connectors/forms";
import {
  MASCOT_FIELD,
  MENTION_NAME_FIELD,
  unsavedFields,
  unsavedNotices,
} from "./connectors/save";
import { Triggers } from "./connectors/Triggers";
import { Profile } from "./Profile";

/** A bot's settings, or the name of a worker or thread. Drawn inside a sheet. */
export function ChatSettings({
  computer,
  task,
  chatId,
  tab,
}: {
  computer: ComputerClient;
  task: Task;
  chatId: string;
  /** Where a bot's settings start. */
  tab: BotSettingsTab;
}) {
  const { live, retry } = useTaskLive(computer, task.id);
  const chat = live.rows.find((row) => row.id === chatId);
  if (chat === undefined)
    return live.status === "loading" ? (
      <Group>
        <SkeletonRows count={4} />
      </Group>
    ) : (
      <EmptyState
        symbol="questionmark.circle"
        title="This chat isn’t in the task"
        action={{ label: "Try again", onPress: retry }}
      />
    );
  const role = classifyTaskChat(
    classifiableChat(chat),
    censusOf({
      chatIds: live.rows.map((row) => row.id),
      uncheckedChatIds: live.uncheckedChatIds,
    }),
  );
  if (role === "bot")
    return (
      <BotSettings
        key={chat.id}
        computer={computer}
        task={task}
        live={live}
        bot={chat}
        first={tab}
      />
    );
  return (
    <Rename
      label={role === "thread" ? "Rename thread" : "Rename worker"}
      value={chat.title}
      save={(name) =>
        renameChat(
          computer,
          { taskId: task.id, chatId, hostId: chat.hostId },
          name,
        )
      }
    />
  );
}

const NAME_FIELD = "Name";

export type BotSettingsTab = "profile" | "channels" | "triggers";
const TABS: readonly { value: BotSettingsTab; label: string }[] = [
  { value: "profile", label: "Profile" },
  { value: "channels", label: "Channels" },
  { value: "triggers", label: "Triggers" },
];

interface BotProps {
  readonly computer: ComputerClient;
  readonly task: Task;
  readonly live: TaskLive;
  readonly bot: TaskChatRow;
  readonly first: BotSettingsTab;
}
interface LookProps {
  readonly look: ChatAppearance;
  readonly setLook: (look: ChatAppearance) => void;
}

function BotSettings(props: BotProps) {
  const { computer, task, live, bot } = props;
  const [look, setLook] = useState<ChatAppearance>(() =>
    savedChatAppearance(bot.id, bot.appearance ?? null),
  );
  const { byId } = live.census.chats;
  const botKey =
    computer.remote !== null && Object.hasOwn(byId, bot.id)
      ? connectorBotKeyOf(task.id, byId[bot.id])
      : null;
  const form = { ...props, look, setLook };
  return botKey === null ? (
    <BotForm {...form} connectors={null} />
  ) : (
    <ConnectorScope>
      <ConnectedBotForm {...form} botKey={botKey} />
    </ConnectorScope>
  );
}

/** Adds what the connector service keeps about the bot. */
function ConnectedBotForm({
  botKey,
  ...props
}: BotProps & LookProps & { botKey: ConnectorBotKey }) {
  const { computer, live, bot, look } = props;
  const hostId = bot.hostId ?? live.sessionHostId;
  const hosts = useCell(fleetOf(computer).hosts);
  const connectors = useConnectorForms({
    bot: botKey,
    botName: bot.title,
    look:
      readNegotiatedMethodVersion(hostId, "epic.setChatAppearance") === null
        ? (bot.appearance ?? null)
        : look,
    teamBot:
      hosts.data?.some(
        (host) => host.hostId === hostId && host.owner?.kind === "team",
      ) ?? false,
    canEdit: grantedRole(live.role) !== null && bot.ownedByViewer,
    sandboxRemoved: useSandboxRemoved(props) && bot.ownedByViewer,
  });
  return <BotForm {...props} connectors={connectors} />;
}

/**
 * Only the task's own record proves that a sandbox was destroyed: a list of
 * computers that is still loading reads the same as one without it.
 */
function useSandboxRemoved({ computer, task, live, bot }: BotProps): boolean {
  const { remote } = computer;
  const hosts = useMemo(
    () =>
      remote === null || !remote.unaryVersion("epic.listTaskHosts")
        ? null
        : new Cell(
            () => call(remote, "epic.listTaskHosts", { taskId: task.id }, null),
            null,
          ),
    [remote, task.id],
  );
  const hostId = bot.hostId ?? live.sessionHostId;
  return (
    useCell(hosts).data?.hosts.some(
      (host) =>
        host.hostId === hostId &&
        host.label !== null &&
        host.sandboxEnd !== null,
    ) ?? false
  );
}

function BotForm({
  computer,
  task,
  live,
  bot,
  first,
  look,
  setLook,
  connectors,
}: BotProps & LookProps & { connectors: ConnectorForms | null }) {
  const go = useNavigator();
  const { byId } = live.census.chats;
  const savedDescription = Object.hasOwn(byId, bot.id)
    ? (byId[bot.id].description ?? "")
    : "";
  const savedLook = bot.appearance ?? null;
  const [picked, setTab] = useState(first);
  const tab = connectors === null ? "profile" : picked;
  const [checks, setChecks] = useState(0);
  const [name, setName] = useState(bot.title);
  const [description, setDescription] = useState(savedDescription);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState<readonly string[]>([]);

  const editable = grantedRole(live.role) !== null;
  const own = editable && bot.ownedByViewer;
  const hostId = bot.hostId ?? live.sessionHostId;
  const place = { taskId: task.id, chatId: bot.id, hostId: bot.hostId };
  const next = name.trim();
  const renamed = next !== "" && next !== bot.title;
  const taken =
    renamed &&
    ownBots(live).some(
      (other) =>
        other.id !== bot.id &&
        other.title.trim().toLowerCase() === next.toLowerCase(),
    );
  const redrawn = !drawsSameMascot(bot.id, savedLook, look);
  const described = description.trim() !== savedDescription.trim();
  const edits = connectorWrites(connectors);
  const mentions = connectors?.mentions ?? null;
  const changed =
    renamed ||
    redrawn ||
    described ||
    edits.length > 0 ||
    (mentions !== null && mentions.names.editing !== null);
  const blocked = saving || taken || connectorsBlockSave(connectors);

  /** Opens Channels on its first page, where the names are. */
  function showChannels() {
    connectors?.channels.setPanel(null);
    setTab("channels");
  }

  async function save() {
    // A look the bot never saved is the drawn one. It goes along with a Save
    // where its computer can take it.
    const sendsLook =
      redrawn ||
      (own &&
        savedLook === null &&
        connectors?.sandboxRemoved !== true &&
        readNegotiatedMethodVersion(hostId, "epic.setChatAppearance") !== null);
    const sentLook = sendsLook ? look : savedLook;
    const writes: readonly BotSettingsFieldWrite[] = [
      ...(renamed
        ? [
            {
              field: NAME_FIELD,
              write: async () => {
                await renameChat(computer, place, next);
                useBotRenameStore.getState().note(task.id, bot.id, next);
                return true;
              },
            },
          ]
        : []),
      ...(sendsLook
        ? [
            {
              field: MASCOT_FIELD,
              write: async () => {
                await setChatAppearance(computer, place, look);
                return true;
              },
            },
          ]
        : []),
      ...(described
        ? [
            {
              field: "Description",
              write: async () => {
                await setChatDescription(
                  computer,
                  place,
                  description.trim() || null,
                );
                return true;
              },
            },
          ]
        : []),
      ...edits,
    ];
    setSaving(true);
    try {
      if (
        mentions !== null &&
        mentions.names.editing !== null &&
        !(await mentions.names.accept())
      ) {
        haptic("error");
        showChannels();
        return;
      }
      const failed = await unsavedFields(writes, async () =>
        connectors?.channels.sendPicture({
          appearance: sentLook,
          look: chatMascot(bot.id, sentLook),
        }),
      );
      if (
        writes.some(
          ({ field, phase }) =>
            phase === "mention-name" ||
            phase === "mentions" ||
            field === NAME_FIELD,
        )
      )
        await mentions?.refreshNames();
      for (const { reread } of writes) void reread?.();
      setUnsaved(failed);
      haptic(failed.length ? "error" : "success");
      refreshTask(computer, task.id);
      if (failed.includes(MENTION_NAME_FIELD)) showChannels();
      if (!failed.length) go.back();
    } finally {
      setSaving(false);
    }
  }

  useBar({
    title: displayTitle(name, "bot"),
    right: editable
      ? [
          {
            label: saving ? "Saving…" : "Save",
            prominent: true,
            disabled: blocked || !changed,
            onPress: () => void save(),
          },
        ]
      : [],
  });

  function openWithDraft() {
    appendBlocksToChatDraft({ epicId: task.id, chatId: bot.id }, [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Add a trigger: " }],
      },
    ]);
    const chat: Chat = {
      id: bot.id,
      title: bot.title,
      kind: "bot",
      ...(bot.appearance ? { appearance: bot.appearance } : {}),
      ...(hostId === live.sessionHostId ? {} : { remoteHostId: hostId }),
    };
    go.dismissAll();
    go.openChat(task, chat, null);
  }
  const mayAsk =
    own && !blocked && !changed && !unsaved.length && !bot.pendingMove;

  const notices = unsavedNotices(unsaved, connectors?.channels ?? null);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.page}
    >
      <View style={styles.face}>
        <Face chatId={bot.id} appearance={look} size={64} />
      </View>
      {connectors !== null && (
        <Segmented
          // The system control moves on the press. An open name edit can keep
          // the tab, so the control is drawn again on the one still shown.
          key={checks}
          label="Edit bot"
          options={TABS}
          value={tab}
          onChange={(value) => {
            if (connectors.mentions.names.editing !== null)
              setChecks(checks + 1);
            connectors.mentions.leave(() => setTab(value));
          }}
          style={styles.tabs}
        />
      )}
      {notices.map((notice) => (
        <AppText
          key={notice}
          kind="subhead"
          tone="error"
          accessibilityRole="alert"
          style={styles.alert}
        >
          {notice}
        </AppText>
      ))}
      {tab === "profile" && (
        <Profile
          computer={computer}
          task={task}
          live={live}
          bot={bot}
          editable={editable}
          own={own}
          form={{
            name,
            setName,
            taken,
            description,
            setDescription,
            look,
            setLook,
            saving,
          }}
        />
      )}
      {connectors !== null && (
        <ConnectorTabs
          computer={computer}
          taskId={task.id}
          hostId={hostId}
          tab={tab}
          view={{
            ...connectors,
            saving,
            name: next === "" ? bot.title : next,
            renamed,
          }}
          onAsk={mayAsk ? openWithDraft : null}
        />
      )}
    </ScrollView>
  );
}

/** Channels and Triggers, with what their pushed pages read. */
function ConnectorTabs({
  computer,
  taskId,
  hostId,
  tab,
  view,
  onAsk,
}: {
  computer: ComputerClient;
  taskId: string;
  hostId: string;
  tab: BotSettingsTab;
  view: ConnectorView;
  onAsk: (() => void) | null;
}) {
  const pages = useConnectorPagesFor(computer, hostId, view);
  const nameOf = useNames(
    computer,
    taskId,
    tab === "triggers" && view.triggers.bindings.length > 0,
  );
  const chat = useSyncExternalStore(subscribeNegotiatedStreamVersions, () =>
    getNegotiatedStreamMethodVersion(hostId, "chat.subscribe"),
  );
  const canPropose =
    chat?.major === 1 && chat.minor >= CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR;
  return (
    <ConnectorPagesProvider value={pages}>
      {tab === "channels" && <Channels view={view} />}
      {/* Stays mounted: its reads hold Save back, and a new webhook's key is
          kept nowhere else. */}
      <View style={tab === "triggers" ? undefined : styles.hidden}>
        <Triggers
          view={view}
          nameOf={nameOf}
          onAsk={canPropose ? onAsk : undefined}
        />
      </View>
    </ConnectorPagesProvider>
  );
}

/** Opens a bot's settings on one of their tabs. */
export function openBotSettings(
  go: Navigator,
  computer: ComputerClient,
  task: Task,
  chatId: string,
  tab: BotSettingsTab,
) {
  go.present({
    title: "Bot",
    detents: "full",
    render: () => (
      <ChatSettings computer={computer} task={task} chatId={chatId} tab={tab} />
    ),
  });
}

/** Opens the settings of a bot, or the rename sheet of a worker or thread. */
export function openChatSettings(
  go: Navigator,
  computer: ComputerClient,
  task: Task,
  chat: { readonly id: string; readonly kind?: string },
) {
  if (chat.kind === "bot") {
    openBotSettings(go, computer, task, chat.id, "profile");
    return;
  }
  go.present({
    title: "Rename",
    detents: "fit",
    bare: true,
    render: () => (
      <ChatSettings
        computer={computer}
        task={task}
        chatId={chat.id}
        tab="profile"
      />
    ),
  });
}

const styles = StyleSheet.create({
  page: { paddingBottom: 40 },
  face: { alignItems: "center", paddingTop: 20, paddingBottom: 6 },
  tabs: { marginHorizontal: 16, marginTop: 10 },
  alert: { paddingHorizontal: 32, paddingTop: 8 },
  hidden: { display: "none" },
});
