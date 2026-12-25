import { useLayoutEffect, useMemo, useRef } from "react";
import {
  countsAreEmpty,
  shareBotKeepsPrivateNote,
} from "@/lib/chats/chat-privacy-hierarchy";
import { chatPowersNotice } from "@/lib/bots-in-tasks/chat-powers";
import { chatSearchHitJumpTarget } from "@/lib/chat-search/chat-search-results";
import { decideChatSharingMenuEntry } from "@/lib/chats/chat-sharing-ux";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { Chat, ComputerClient, Task } from "../../client";
import type { MenuItem } from "../shell/bar";
import { useNavigator, useStage, type Navigator } from "../shell/navigator";
import type { SwipeAction } from "../shell/rows";
import { toast } from "../shell/toast";
import { openBotSkills } from "../tools/skills/open";
import {
  ConfirmArchiveBot,
  ConfirmDelete,
  ConfirmMakeBot,
  ConfirmPrivate,
  privacyOf,
} from "./confirms";
import { createUnder, openNew, ownBots } from "./create";
import { restoreBot } from "./groups";
import type { ChatLine } from "./lists";
import { readTask, refreshTask, type Places, type TaskLive } from "./live";
import { openShared } from "./published";
import { openReorder } from "./Reorder";
import type { RowActions } from "./Row";
import { NotificationChoice, Rename } from "./sheets";
import {
  failureText,
  renameChat,
  setChatArchived,
  setChatShared,
  stopChat,
  type ChatPlace,
} from "./writes";

interface Context {
  computer: ComputerClient;
  task: Task;
  live: TaskLive;
  places: Places;
  go: Navigator;
  /** The chat behind the panel, which closes when it is archived or deleted. */
  openChatId: string | null;
}

/** The chat of a row, as `openChat` and the settings take it. */
export function chatOf(live: TaskLive, line: ChatLine): Chat {
  const row = live.rows.find((chat) => chat.id === line.id);
  return {
    id: line.id,
    title: line.title,
    kind: line.role === "agent" ? "worker" : line.role,
    parentId: row?.parentId ?? null,
    threadOf: row?.threadOf ?? null,
    archived: line.archived,
    ...(line.appearance === null ? {} : { appearance: line.appearance }),
    ...(row ? { createdAt: row.createdAt, updatedAt: row.updatedAt } : {}),
    ...(line.hostId === null || line.hostId === live.sessionHostId
      ? {}
      : { remoteHostId: line.hostId }),
  };
}

/** Every action of a row, the same object for as long as the list is open. */
export function useRowActions(
  computer: ComputerClient,
  task: Task,
  live: TaskLive,
  places: Places,
): RowActions {
  const go = useNavigator();
  const { chat } = useStage();
  const latest = useRef<Context>({
    computer,
    task,
    live,
    places,
    go,
    openChatId: chat?.id ?? null,
  });
  useLayoutEffect(() => {
    latest.current = {
      computer,
      task,
      live,
      places,
      go,
      openChatId: chat?.id ?? null,
    };
  });
  return useMemo(() => rowActions(() => latest.current), []);
}

function rowActions(read: () => Context): RowActions {
  const place = (line: ChatLine): ChatPlace => ({
    taskId: read().task.id,
    chatId: line.id,
    hostId: line.hostId,
  });
  const attempt = async (
    run: () => Promise<unknown>,
    failure: string,
  ): Promise<void> => {
    try {
      await run();
    } catch (error) {
      toast({ tone: "error", message: failureText(error, failure) });
    }
  };
  const onGone = (ids: readonly string[]) => {
    const { go, task, openChatId } = read();
    if (openChatId !== null && ids.includes(openChatId)) go.openTask(task);
  };
  const confirm = (
    title: string,
    Sheet: typeof ConfirmDelete,
    line: ChatLine,
  ) => {
    const { computer, task, go } = read();
    go.present({
      title,
      detents: "fit",
      bare: true,
      render: () => (
        <Sheet
          computer={computer}
          taskId={task.id}
          chatId={line.id}
          onGone={onGone}
        />
      ),
    });
  };
  const remove = (line: ChatLine) => confirm("Delete", ConfirmDelete, line);
  const setArchived = (line: ChatLine, archived: boolean) =>
    attempt(
      async () => {
        const outcome = await setChatArchived(
          read().computer,
          place(line),
          archived,
        );
        if (outcome === "requested")
          toast({
            message: `${archived ? "Archived" : "Unarchived"}. ${line.place ?? "Its computer"} will finish when it is back`,
          });
      },
      `Couldn’t ${archived ? "archive" : "restore"} it. Try again.`,
    );
  const archive = (line: ChatLine) => {
    if (line.role === "bot") confirm("Archive", ConfirmArchiveBot, line);
    else if (line.activity !== "idle")
      toast({
        message:
          line.activity === "working"
            ? "It’s still working. Stop it or wait for it to finish, then archive it."
            : "It still has background work running. Wait for it, or stop it in the chat, then archive it.",
      });
    else void setArchived(line, true);
  };
  const rename = (line: ChatLine) => {
    const { computer, go } = read();
    const label = line.role === "thread" ? "Rename thread" : "Rename worker";
    go.present({
      title: label,
      detents: "fit",
      bare: true,
      render: () => (
        <Rename
          label={label}
          value={line.title}
          save={(name) => renameChat(computer, place(line), name)}
        />
      ),
    });
  };
  const stop = (line: ChatLine) =>
    void attempt(
      () => stopChat(read().computer, place(line), true),
      "Couldn’t stop it. Try again.",
    );
  const add = (line: ChatLine, kind: "worker" | "thread") => {
    const { computer, task, go } = read();
    void openNew(go, task, kind, () =>
      createUnder(computer, task, kind, place(line)),
    );
  };

  function sharing(line: ChatLine): readonly MenuItem[] {
    const { computer, live } = read();
    const served = computer.remote?.unaryVersion("epic.setCloudChatVisibility");
    const entry = decideChatSharingMenuEntry({
      support: served ? "available" : "hidden",
      isChat: true,
      canMutate: line.manageable,
      visibility: line.sharing,
      pending: false,
      parentBotPrivate: line.underPrivate,
    });
    if (entry.kind === "hidden") return [];
    const share = entry.action === "share";
    return [
      {
        title: share ? "Share with task" : "Make private",
        symbol: share ? "person.2" : "eye.slash",
        subtitle: entry.disabledTooltip ?? undefined,
        disabled: entry.disabled,
        onPress: () => {
          const { task } = read();
          if (
            !share &&
            line.role === "bot" &&
            !countsAreEmpty(privacyOf(read().live, line.id).becomingPrivate)
          ) {
            confirm("Make private", ConfirmPrivate, line);
            return;
          }
          void attempt(async () => {
            await setChatShared(computer, task.id, line.id, share);
            refreshTask(computer, task.id);
            const note =
              share && line.role === "bot"
                ? shareBotKeepsPrivateNote(
                    privacyOf(live, line.id).stayingPrivate,
                  )
                : null;
            if (note !== null) toast({ message: note });
          }, "Couldn’t update sharing.");
        },
      },
    ];
  }

  const notifications = (line: ChatLine): readonly MenuItem[] =>
    read().computer.remote?.unaryVersion("host.notifications.watch")
      ? [
          {
            title: "Notifications",
            symbol: "bell",
            onPress: () => {
              const { computer, go } = read();
              go.present({
                title: "Notifications",
                detents: "fit",
                bare: true,
                render: () => (
                  <NotificationChoice computer={computer} place={place(line)} />
                ),
              });
            },
          },
        ]
      : [];

  const reordering = (): readonly MenuItem[] =>
    read().live.botOrderEdit === null || !severalBots(read().live)
      ? []
      : [
          {
            title: "Reorder bots",
            symbol: "arrow.up.arrow.down",
            onPress: () => {
              const { computer, go, task } = read();
              openReorder(go, computer, task);
            },
          },
        ];

  function menu(line: ChatLine): readonly MenuItem[] {
    if (line.moving) return [];
    if (line.teammate) return line.role === "bot" ? reordering() : [];
    const { manageable } = line;
    const last: MenuItem = {
      title: "",
      inline: true,
      children: [
        {
          title: "Delete",
          symbol: "trash",
          destructive: true,
          onPress: () => remove(line),
        },
      ],
    };
    if (line.archived)
      return manageable
        ? [
            {
              title: "Restore",
              symbol: "arrow.uturn.backward",
              onPress: () => restore(line),
            },
            last,
          ]
        : [];
    const running: readonly MenuItem[] =
      manageable && line.activity !== "idle"
        ? [{ title: "Stop", symbol: "stop.circle", onPress: () => stop(line) }]
        : [];
    const archiving: MenuItem = {
      title: "Archive",
      symbol: "archivebox",
      onPress: () => archive(line),
    };
    if (line.role === "bot")
      return [
        {
          title: "Edit bot",
          symbol: "pencil",
          onPress: () => {
            const { go, task, live } = read();
            go.editChat(task, chatOf(live, line));
          },
        },
        {
          title: "Skills",
          symbol: "sparkles",
          onPress: () => {
            const { computer, go } = read();
            void openBotSkills(go, computer, place(line));
          },
        },
        ...(manageable
          ? [
              {
                title: "New thread",
                symbol: "plus.bubble",
                onPress: () => add(line, "thread"),
              } satisfies MenuItem,
              {
                title: "New worker",
                symbol: "cpu",
                onPress: () => add(line, "worker"),
              } satisfies MenuItem,
            ]
          : []),
        ...notifications(line),
        ...reordering(),
        ...(manageable ? [...running, archiving, ...sharing(line), last] : []),
      ];
    if (!manageable) return notifications(line);
    const naming: MenuItem = {
      title: "Rename",
      symbol: "pencil",
      onPress: () => rename(line),
    };
    if (line.role === "agent") return [naming, ...running, archiving, last];
    return [
      ...notifications(line),
      naming,
      ...running,
      archiving,
      ...sharing(line),
      {
        title: "Make bot…",
        symbol: "person.crop.square",
        onPress: () => confirm("Make bot", ConfirmMakeBot, line),
      },
      last,
    ];
  }

  function restore(line: ChatLine) {
    const { computer, task } = read();
    if (line.role !== "bot") {
      void setArchived(line, false);
      return;
    }
    void attempt(async () => {
      const live = readTask(computer, task.id);
      const bot = live.rows.find((chat) => chat.id === line.id);
      if (bot) await restoreBot(computer, task.id, live, bot);
    }, "Couldn’t restore it. Try again.");
  }

  return {
    menu,
    restore,
    open(line, hit) {
      const { computer, go, task, live, places } = read();
      if (line.teammate) {
        const shared = live.cloudChats.find(
          ({ identity }) => cloudChatRowKey(identity) === line.key,
        );
        if (shared !== undefined)
          openShared(go, computer, task, shared, places);
        return;
      }
      if (line.moving) {
        toast({
          message: "It’s still being updated. It opens when that is done.",
        });
        return;
      }
      if (line.powers === "set-aside") {
        toast({ message: chatPowersNotice("set-aside", line.role) });
        return;
      }
      go.openChat(
        task,
        chatOf(live, line),
        hit === null ? null : { jump: chatSearchHitJumpTarget(hit) },
      );
    },
    swipe(line) {
      if (!line.manageable) return NO_SWIPE;
      const removal: SwipeAction = {
        title: "Delete",
        symbol: "trash",
        destructive: true,
        onPress: () => remove(line),
      };
      if (line.archived) return { leading: [], trailing: [removal] };
      return {
        leading:
          line.role === "bot"
            ? [
                {
                  title: "Thread",
                  symbol: "plus.bubble",
                  onPress: () => add(line, "thread"),
                },
              ]
            : [
                {
                  title: "Rename",
                  symbol: "pencil",
                  onPress: () => rename(line),
                },
              ],
        trailing: [
          line.role === "agent" && line.activity !== "idle"
            ? {
                title: "Stop",
                symbol: "stop.circle",
                onPress: () => stop(line),
              }
            : {
                title: "Archive",
                symbol: "archivebox",
                onPress: () => archive(line),
              },
          removal,
        ],
      };
    },
  };
}

const severalBots = (live: TaskLive) =>
  ownBots(live).length > 1 ||
  live.cloudChats.some((chat) => !chat.isOwnedByViewer);

const NO_SWIPE = { leading: [], trailing: [] };
