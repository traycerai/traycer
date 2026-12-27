import { notificationMenuEntry } from "@/components/notifications/notification-menu-entry";
import type { ReactNode } from "react";
import { Archive, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  openBotConfirm,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import {
  botPrivacyMenuEntries,
  type BotPrivacyControl,
} from "@/components/task-bots/use-bot-privacy-control";
import { useBotArchiveSupported } from "@/hooks/epic/use-chat-archive-support";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { startFreshThread } from "@/lib/bots-in-tasks";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { ChangeToEntry } from "./change-to-entry";
import type { TaskChatRow } from "./task-bots-model";

/** What a bot row's menu needs to act for the row it was opened from. */
export interface BotRowMenuTarget {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bot: TaskChatRow;
  /** Whether the row offers New thread: the bot takes one here, from this person. */
  readonly offersThread: boolean;
  /** The row's "…", which a dialog opened from the menu gives focus back to. */
  readonly opener: () => HTMLElement | null;
  /** Keeps the row mounted until that dialog has given focus back. */
  readonly holdAnchor: (() => () => void) | null;
  /** Opens the bot's skills in Settings. Held above the menu, which closes on the press, before the server has said where they are. */
  readonly openSkills: () => void;
  /** Opens the list of "Change to…" at the row, which outlives the menu. */
  readonly openChangeList: () => void;
  /** The bot's Make private or Share with task, where its owner has one. */
  readonly privacy: BotPrivacyControl | null;
}

/**
 * A bot row's menu entries, from its "…" and its context menu (a long press on
 * touch): Edit bot, Skills, New thread, Change to…, Archive, Make private or
 * Share with task, and Delete. Edit bot opens the bot's settings, where its name,
 * description, mascot and connectors are; Skills opens the ones it uses in
 * Settings. Archive and Delete open confirmations for the bot's owner
 * with an editor role. The assistant task always keeps its bot, so its
 * menu offers neither Change to…, Archive nor Delete. The
 * privacy entry is the row's own control. Nothing here reads the
 * rest of the task, so a list of many bots pays nothing for its menus.
 */
export function BotRowMenuContent(props: {
  readonly target: BotRowMenuTarget;
  readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
}): ReactNode {
  const { target } = props;
  const { epicId, bot } = target;
  // Only a person's own chats are drawn ahead of the task's list of them, in a
  // task nobody else has: what its owner is offered has its place already.
  const ahead = useChatsDrawnAhead();
  const canEditTask = isEditableRole(useEpicPermissionRole()) || ahead;
  const assistantTask = useIsAssistantTask(epicId);
  const archiveSupported = useBotArchiveSupported(
    bot.hostId ?? target.sessionHostId,
  );
  const leading = [
    ...leadingEntries(target),
    notificationMenuEntry({ epicId, chatId: bot.id, hostId: bot.hostId }),
  ];
  if (!bot.ownedByViewer || !canEditTask) return props.render(leading);
  const confirm = (view: "archive" | "delete"): void => {
    openBotConfirm({
      taskId: epicId,
      botChatId: bot.id,
      view,
      opener: target.opener(),
      releaseAnchor: target.holdAnchor?.() ?? null,
    });
  };
  const change: ReadonlyArray<SidebarRowMenuEntry> =
    ahead || assistantTask
      ? []
      : [
          {
            kind: "submenu",
            id: "change-to",
            render: (surface) => (
              <ChangeToEntry
                epicId={epicId}
                botId={bot.id}
                openList={target.openChangeList}
                surface={surface}
              />
            ),
          },
        ];
  const archive: ReadonlyArray<SidebarRowMenuEntry> =
    archiveSupported && !assistantTask
      ? [
          {
            kind: "item",
            id: "archive-bot",
            label: "Archive",
            icon: <Archive className="size-3.5" />,
            disabled: false,
            disabledTooltip: null,
            variant: "default",
            testIds: {
              dropdown: `task-panel-bot-archive-${bot.id}`,
              context: `task-panel-bot-context-archive-${bot.id}`,
            },
            onSelect: () => {
              confirm("archive");
            },
          },
        ]
      : [];
  const deletion: ReadonlyArray<SidebarRowMenuEntry> = assistantTask
    ? []
    : [
        { kind: "separator", id: "before-delete" },
        {
          kind: "item",
          id: "delete-bot",
          label: "Delete",
          icon: <Trash2 className="size-3.5" />,
          disabled: false,
          disabledTooltip: null,
          variant: "destructive",
          testIds: {
            dropdown: `task-panel-bot-delete-${bot.id}`,
            context: `task-panel-bot-context-delete-${bot.id}`,
          },
          onSelect: () => {
            confirm("delete");
          },
        },
      ];
  return props.render([
    ...leading,
    ...change,
    ...archive,
    ...botPrivacyMenuEntries(bot.id, target.privacy, target.opener),
    ...deletion,
  ]);
}

type BotSettingsTarget = Pick<
  BotRowMenuTarget,
  "epicId" | "opener" | "holdAnchor" | "openSkills"
> & { readonly bot: { readonly id: string } };

/** The row menu's Edit bot and Skills alone, for a bot without a row. */
export function BotSettingsMenuContent(props: {
  readonly target: BotSettingsTarget;
  readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
}): ReactNode {
  return props.render(settingsEntries(props.target));
}

function settingsEntries(
  target: BotSettingsTarget,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { epicId, bot } = target;
  const edit: SidebarRowMenuEntry = {
    kind: "item",
    id: "edit-bot",
    label: "Edit bot",
    icon: <Pencil className="size-3.5" />,
    disabled: false,
    disabledTooltip: null,
    variant: "default",
    testIds: {
      dropdown: `task-panel-bot-edit-${bot.id}`,
      context: `task-panel-bot-context-edit-${bot.id}`,
    },
    onSelect: () => {
      openBotSettings(
        epicId,
        bot.id,
        target.opener(),
        target.holdAnchor?.() ?? null,
      );
    },
  };
  const skills: SidebarRowMenuEntry = {
    kind: "item",
    id: "bot-skills",
    label: "Skills",
    icon: <Sparkles className="size-3.5" />,
    disabled: false,
    disabledTooltip: null,
    variant: "default",
    testIds: {
      dropdown: `task-panel-bot-skills-${bot.id}`,
      context: `task-panel-bot-context-skills-${bot.id}`,
    },
    onSelect: target.openSkills,
  };
  return [edit, skills];
}

/** Edit bot, Skills and, where the row offers it, New thread. */
function leadingEntries(
  target: BotRowMenuTarget,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { epicId, bot } = target;
  const settings = settingsEntries(target);
  if (!target.offersThread) return settings;
  return [
    ...settings,
    {
      kind: "item",
      id: "new-thread",
      label: "New thread",
      icon: <Plus className="size-3.5" />,
      disabled: false,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `task-panel-bot-new-thread-${bot.id}`,
        context: `task-panel-bot-context-new-thread-${bot.id}`,
      },
      onSelect: () => {
        startFreshThread(epicId, bot.id);
      },
    },
  ];
}
