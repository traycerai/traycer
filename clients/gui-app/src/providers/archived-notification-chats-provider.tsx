import { useMemo, type ReactNode } from "react";
import { shallow } from "zustand/shallow";
import { useOpenTaskAncestries } from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { useFleetNotificationIndicators } from "@/hooks/notifications/use-fleet-notification-indicators";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { notificationEntityFromPayload } from "@/lib/notifications";
import { chatIndicatorHostScopes } from "@/lib/notifications/chat-indicator-scopes";
import {
  ArchivedNotificationChatsContext,
  notificationTaskKey,
} from "@/stores/notifications/archived-notification-chats";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import { useMergedNotificationRows } from "@/stores/notifications/merged-notifications";

const NO_HOSTS: ReadonlySet<string> = new Set();

function openArchiveState(
  chats: ChatsSlice["byId"] | undefined,
  id: string,
  hostId: string | null,
): boolean | undefined {
  if (!chats || !Object.hasOwn(chats, id)) return undefined;
  let chat = chats[id];
  if (chat.hostId !== null && hostId !== null && chat.hostId !== hostId)
    return undefined;
  const seen = new Set<string>();
  while (!seen.has(chat.id)) {
    seen.add(chat.id);
    if (chat.archivedAt !== null) return true;
    if (chat.chatKind === "bot" || !chat.parentId) return false;
    if (!Object.hasOwn(chats, chat.parentId)) return undefined;
    chat = chats[chat.parentId];
  }
  return false;
}

/** One set of archive reads for all surfaces, including tasks without a tab. */
export function ArchivedNotificationChatsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const rows = useMergedNotificationRows();
  const unread = useMemo(
    () =>
      rows.flatMap((row) => {
        if (
          row.readAt !== null ||
          (row.severity !== "done" && row.severity !== "failure") ||
          row.agentSurface === "tui"
        )
          return [];
        const entity = notificationEntityFromPayload(row.payload);
        if (entity?.chatId === undefined) return [];
        const hostId =
          row.payload?.kind === "chat"
            ? (row.payload.hostId ?? row.originHostId)
            : row.originHostId;
        return [{ epicId: entity.epicId, chatId: entity.chatId, hostId }];
      }),
    [rows],
  );
  const epicIds = useStableValue(
    [...new Set(unread.map((row) => row.epicId))],
    shallow,
  );
  const open = useOpenTaskAncestries(epicIds);
  const targets = useMemo(
    () =>
      unread.flatMap(({ epicId, chatId, hostId }) =>
        hostId === null ? [] : [{ epicId, chatId, hostId }],
      ),
    [unread],
  );
  const chatEpicIds = useMemo(
    () => Object.fromEntries(targets.map((row) => [row.chatId, row.epicId])),
    [targets],
  );
  const answers = useFleetNotificationIndicators({
    scopes: useMemo(() => chatIndicatorHostScopes(targets), [targets]),
    unaskedHostIds: NO_HOSTS,
    chatEpicIds,
    freshnessMode: "archive",
    // The local partition carries archive state even when it has no rows.
    isCloud: true,
    enabled: true,
  });
  const archived = useMemo(() => {
    const result = new Map<string, Set<string>>();
    const byHost = new Map(
      answers.map((answer) => [
        answer.hostId,
        new Set(answer.data.archivedChatIds),
      ]),
    );
    for (const { epicId, chatId, hostId } of unread) {
      const chats = open.get(epicId)?.chats.byId;
      const hidden =
        openArchiveState(chats, chatId, hostId) ??
        (chatEpicIds[chatId] === epicId &&
          hostId !== null &&
          byHost.get(hostId)?.has(chatId));
      if (!hidden) continue;
      const key = notificationTaskKey(epicId, hostId);
      const ids = result.get(key) ?? new Set<string>();
      ids.add(chatId);
      result.set(key, ids);
    }
    return result;
  }, [answers, chatEpicIds, open, unread]);
  const stable = useStableValue(
    archived,
    (held, next) =>
      held.size === next.size &&
      [...held].every(([key, ids]) => shallow(ids, next.get(key))),
  );
  return (
    <ArchivedNotificationChatsContext value={stable}>
      {children}
    </ArchivedNotificationChatsContext>
  );
}
