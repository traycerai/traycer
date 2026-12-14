import type { ReactNode } from "react";
import { Archive, Pencil, Plus, Trash2 } from "lucide-react";
import {
  openBotConfirm,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import {
  useBotDeleteOffer,
  useIsLastBot,
} from "@/hooks/epic/use-bot-delete-refusal";
import { useBotArchiveSupported } from "@/hooks/epic/use-chat-archive-support";
import { useEpicStore } from "@/hooks/use-epic-store";
import { startFreshThread } from "@/lib/bots-in-tasks";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { LAST_BOT_REASON } from "@/lib/task-bots/bot-delete-guard";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatRow } from "@/components/task-bots/chat-rows";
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
}

/**
 * A bot row's menu entries, from its "…" and its context menu (a long press on
 * touch): Edit bot, New thread, Archive and Delete. Edit bot opens the bot's
 * settings, where its name, description, mascot and connectors are. Archive
 * and Delete open the confirms the settings open, offered where the settings
 * offer them (to the bot's owner, with an editor role) and off for the same
 * reasons, said on the entry.
 */
export function BotRowMenuContent(props: {
  readonly target: BotRowMenuTarget;
  readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
}): ReactNode {
  const { target } = props;
  const canEditTask = isEditableRole(useEpicPermissionRole());
  const own = target.bot.ownedByViewer && canEditTask;
  const chat = useEpicStore((state) =>
    own ? chatRow(state.chats.byId, target.bot.id) : null,
  );
  const leading = leadingEntries(target);
  if (chat === null) return props.render(leading);
  return (
    <OwnBotRowMenuContent
      target={target}
      chat={chat}
      leading={leading}
      render={props.render}
    />
  );
}

/** Edit bot and, where the row offers it, New thread. */
function leadingEntries(
  target: BotRowMenuTarget,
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
  if (!target.offersThread) return [edit];
  return [
    edit,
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

/**
 * The owner's entries: the leading ones, then Archive (where the bot's host
 * takes it) and Delete, each off with the reason its settings give.
 */
function OwnBotRowMenuContent(props: {
  readonly target: BotRowMenuTarget;
  readonly chat: ChatProjection;
  readonly leading: ReadonlyArray<SidebarRowMenuEntry>;
  readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
}): ReactNode {
  const { target, chat } = props;
  const { epicId } = target;
  const hostId = chat.hostId ?? target.sessionHostId;
  const archiveSupported = useBotArchiveSupported(hostId);
  const last = useIsLastBot(epicId, chat.id);
  const deleteRefusal = useBotDeleteOffer(epicId, chat).refusal;
  const confirm = (view: "archive" | "delete"): void => {
    openBotConfirm({
      taskId: epicId,
      botChatId: chat.id,
      view,
      opener: target.opener(),
      releaseAnchor: target.holdAnchor?.() ?? null,
    });
  };
  const archive: ReadonlyArray<SidebarRowMenuEntry> = archiveSupported
    ? [
        {
          kind: "item",
          id: "archive-bot",
          label: "Archive",
          icon: <Archive className="size-3.5" />,
          disabled: last,
          disabledTooltip: last ? LAST_BOT_REASON : null,
          variant: "default",
          testIds: {
            dropdown: `task-panel-bot-archive-${chat.id}`,
            context: `task-panel-bot-context-archive-${chat.id}`,
          },
          onSelect: () => {
            confirm("archive");
          },
        },
      ]
    : [];
  return props.render([
    ...props.leading,
    ...archive,
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete-bot",
      label: "Delete",
      icon: <Trash2 className="size-3.5" />,
      disabled: deleteRefusal !== null,
      disabledTooltip: deleteRefusal,
      variant: "destructive",
      testIds: {
        dropdown: `task-panel-bot-delete-${chat.id}`,
        context: `task-panel-bot-context-delete-${chat.id}`,
      },
      onSelect: () => {
        confirm("delete");
      },
    },
  ]);
}
