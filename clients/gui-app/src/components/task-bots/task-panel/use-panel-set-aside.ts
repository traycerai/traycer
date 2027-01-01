import {
  useChatRowPowers,
  readChatPowersFacts,
  readChatPowersForAddress,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { chatPowers } from "@/lib/bots-in-tasks/chat-powers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectNewTaskHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

import {
  ShowWorkersContext,
  PanelMigrationContext,
} from "./panel-worker-context";
import type { OpenChatRows } from "@/providers/open-chat-rows-context";
import { createContext, use, useCallback, useMemo } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import { useMaybeEpicStoreWhen } from "@/hooks/use-epic-store";
import type { TaskChatRow } from "./task-bots-model";

export type PanelChatIdentity = Pick<TaskChatRow, "hostId" | "id" | "userId">;

/** The lane's set-aside membership, indexed once for a panel's row model. */
export function usePanelSetAside(): (chat: PanelChatIdentity) => boolean {
  const laneHostId = useEpicSessionHostId();
  const enabled = use(ShowWorkersContext);
  const chats = useMaybeEpicStoreWhen(
    (state) => state.chats.byId,
    EMPTY_CHATS_SLICE.byId,
    !enabled,
  );
  const displayed = use(PanelMigrationContext);
  const live = useMaybeEpicStoreWhen(
    (state) => state.chatMigration.result,
    null,
    displayed === undefined,
  );
  const result = displayed === undefined ? live : displayed;
  const ownersByChat = useMemo(() => {
    const index = new Map<string, Set<string>>();
    for (const entry of result?.setAsideChatIds ?? []) {
      const owners = index.get(entry.chatId);
      if (owners === undefined)
        index.set(entry.chatId, new Set([entry.ownerUserId]));
      else owners.add(entry.ownerUserId);
    }
    return index;
  }, [result]);
  return useCallback(
    (chat: PanelChatIdentity) => {
      if (chat.hostId === null || chat.hostId !== laneHostId) return false;
      const owners = ownersByChat.get(chat.id);
      if (owners === undefined) return false;
      if (enabled) return chat.userId === null || owners.has(chat.userId);
      const row = Object.hasOwn(chats, chat.id) ? chats[chat.id] : null;
      const owner =
        row !== null && (row.hostId === chat.hostId || row.hostId === null)
          ? row.userId
          : null;
      return owner === null || owners.has(owner);
    },
    [chats, enabled, laneHostId, ownersByChat],
  );
}

// The row's gate belongs to the displayed record. A new owner in the live
// slot must neither lock this row nor lift its lock before it is replaced.
export function usePanelRowPowers(chat: TaskChatRow) {
  const live = useChatRowPowers(chat.id, chat.hostId);
  const result = use(PanelMigrationContext);
  const laneHostId = useEpicSessionHostId();
  if (result === undefined) return live;
  const displayed = chatPowers(
    {
      chatId: chat.id,
      hostId: chat.hostId,
      record: {
        chatId: chat.id,
        ownerUserId: chat.userId,
        chatKind: chat.chatKind,
        threadOf: chat.threadOf,
      },
    },
    { laneHostId, result },
    readChatPowersFacts(chat.id, chat.hostId, laneHostId),
  );
  return displayed === "unknown" && live === "older" ? live : displayed;
}

export const PanelListReaderContext = createContext<
  OpenChatRows["read"] | null
>(null);

// The first send can be replaced before the task lists its bot. An unlisted
// first chat can also outlive that send and still open through the usual path.
function matchesFirstSend(chat: PanelChatIdentity, epicId: string) {
  const viewer = useAuthStore.getState().profile?.userId ?? null;
  if (viewer !== null && viewer !== chat.userId) return false;
  const handoff = selectNewTaskHandoff(
    useInitialChatHandoffStore.getState(),
    epicId,
    viewer,
  );
  return (
    handoff === null ||
    (handoff.chatId === chat.id &&
      (handoff.hostId === null || handoff.hostId === chat.hostId))
  );
}

// List titles may precede any record. Only a conflicting record vetoes
// their normal opener. Search and worker tiles require a current record.
export function usePanelCanOpen(source: "title" | "record") {
  const enabled = use(ShowWorkersContext);

  const handle = useMaybeOpenEpicHandle();
  const readList = source === "title" ? use(PanelListReaderContext) : null;
  return useCallback(
    (chat: PanelChatIdentity, openingTaskId: string | undefined) => {
      if (!enabled) return true;
      if (openingTaskId && !matchesFirstSend(chat, openingTaskId)) return false;
      if (!handle) return readList !== null;
      const state = handle.store.getState();
      const rows = (readList ? readList(state) : state).chats.byId;
      if (!Object.hasOwn(rows, chat.id)) return readList !== null;
      const current = rows[chat.id];
      const sessionHost = getEpicSessionHandleHostId(handle) ?? handle.hostId;
      const currentHost = current.hostId ?? sessionHost;
      return (
        !current.pendingMove &&
        current.userId === chat.userId &&
        currentHost === (chat.hostId ?? sessionHost) &&
        readChatPowersForAddress(handle, {
          chatId: current.id,
          hostId: currentHost,
          ownerUserId: current.userId,
        }) !== "set-aside"
      );
    },
    [enabled, handle, readList],
  );
}
