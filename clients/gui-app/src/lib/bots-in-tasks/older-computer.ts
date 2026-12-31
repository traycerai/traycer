import { useMemo, useSyncExternalStore } from "react";
import { isHostVersionBelow } from "@traycer/protocol/host/minimum-host-version";
import { isStrictlyNewerHostVersion } from "@traycer/protocol/host/version-order";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readHostDirectoryEntry,
  subscribeAnyHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
  type CachedCloudChatList,
} from "@/lib/chats/cloud-chat-list-cache";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import {
  hostIsTooOldToConnect,
  hostNeedsUpdateToStart,
  hostRunsOlderTraycer,
} from "@/lib/host/older-host";
import { hostAppVersionFromDirectoryEntry } from "@/lib/host/version-skew-copy";
import { queryClient } from "@/lib/query-client";
import { getEpicSessionHostId } from "@/lib/registries/epic-session-registry";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/** {@link hostRunsOlderTraycer}, as the host's handshakes change it. */
export function useHostRunsOlderTraycer(hostId: string): boolean {
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    hostRunsOlderTraycer(hostId),
  );
}

function subscribeNeedsUpdate(listener: () => void): () => void {
  const unsubscribeManifests = subscribeNegotiatedManifests(listener);
  const unsubscribeRows = subscribeAnyHostRowChanged(listener);
  return () => {
    unsubscribeManifests();
    unsubscribeRows();
  };
}

/**
 * Which of `hostIds` need an update before anything can be started there
 * ({@link hostNeedsUpdateToStart}), as their handshakes and the computers list
 * change it.
 */
export function useOlderTraycerHostIds(
  hostIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  const older = useSyncExternalStore(subscribeNeedsUpdate, () =>
    hostIds.filter((hostId) => hostNeedsUpdateToStart(hostId)).join("\n"),
  );
  return useMemo(
    () => new Set(older.length === 0 ? [] : older.split("\n")),
    [older],
  );
}

/**
 * What a task whose own computer runs an older Traycer says, at its top and
 * when a chat would be started there: nothing can be typed into it from here.
 */
export const OLDER_TASK_COMPUTER_NOTICE =
  "This task's computer runs an older Traycer. Update Traycer there to work in this task from here.";

/**
 * What a create aimed at a computer that runs an older Traycer says when that
 * computer is not the task's own, or there is no task yet: it names it.
 */
export function olderComputerCreateNotice(computerName: string): string {
  return `${computerName} runs an older Traycer. Update Traycer there to use it from here.`;
}

/**
 * Why nothing is started on `hostId` from here, or `null` when it may be: it
 * runs an older Traycer. `epicId` is the task the chat would join, `null` for
 * a new task. The task's own computer is said for the whole task.
 */
export function olderComputerCreateRefusal(
  epicId: string | null,
  hostId: string,
): string | null {
  if (!hostRunsOlderTraycer(hostId)) return null;
  if (epicId !== null && getEpicSessionHostId(epicId) === hostId)
    return OLDER_TASK_COMPUTER_NOTICE;
  return createNoticeNaming(hostId);
}

function createNoticeNaming(hostId: string): string {
  return olderComputerCreateNotice(computerNameAtSentenceStart(hostId));
}

function computerNameAtSentenceStart(hostId: string): string {
  const label = readHostDirectoryEntry(hostId)?.label ?? null;
  return hostLabelAtSentenceStart(hostNameFromLabel(label, hostId));
}

/**
 * The first host release that lists a team's chat as every member's, and the
 * staging build that first did. Before them a host listed it as its starter's.
 */
const TEAM_CHATS_LISTED_VERSION = "2.0.1";
const TEAM_CHATS_LISTED_STAGING_BUILD = "2.0.1-staging.713";

/**
 * Why the task's list lacks the team's chat `chatId` or its bot for good, or
 * `null` when it may only be late: the computer that serves the task says the
 * chat is not the person's and runs a Traycer from before a team's bot was
 * every member's. A newer one can say so too, such as before it has read the
 * person's teams, and an update would not change that.
 */
export function olderComputerHidesTeamChat(
  taskId: string,
  chatId: string,
): string | null {
  const hostId = getEpicSessionHostId(taskId);
  if (hostId === null || !predatesSharedTeamChats(hostId)) return null;
  const rows =
    queryClient.getQueryData<CachedCloudChatList>(
      cloudChatListQueryKey({
        hostId,
        viewerUserId: cloudChatViewerIdSnapshot(),
        taskId,
      }),
    )?.chats ?? [];
  const teamRow = (id: string) =>
    rows.find(
      ({ identity }) =>
        identity.chatId === id && identity.ownerUserId.startsWith("env_"),
    );
  const chat = teamRow(chatId);
  const bot = chat?.threadOf === undefined ? chat : teamRow(chat.threadOf);
  if (chat?.isOwnedByViewer !== false && bot?.isOwnedByViewer !== false)
    return null;
  return `${computerNameAtSentenceStart(hostId)} runs an older Traycer. Update it in Settings → Hosts to start a thread on this bot.`;
}

function predatesSharedTeamChats(hostId: string): boolean {
  const version = hostAppVersionFromDirectoryEntry(
    readHostDirectoryEntry(hostId),
  );
  if (version === null) return false;
  // A release candidate sorts below the staging builds of its own line, so
  // only a staging build is placed among them.
  return (
    isHostVersionBelow(version, TEAM_CHATS_LISTED_VERSION) ||
    (version.startsWith(`${TEAM_CHATS_LISTED_VERSION}-staging.`) &&
      isStrictlyNewerHostVersion(TEAM_CHATS_LISTED_STAGING_BUILD, version))
  );
}

/**
 * What a surface that lets the person choose the computer says while the one
 * chosen, `hostId`, needs an update ({@link hostNeedsUpdateToStart}), else
 * `null`. It names the computer even when it is the task's own, since another
 * one can be chosen.
 */
export function useNeedsUpdateToStartNotice(
  hostId: string | null,
): string | null {
  return useSyncExternalStore(subscribeNeedsUpdate, () =>
    hostId !== null && hostNeedsUpdateToStart(hostId)
      ? createNoticeNaming(hostId)
      : null,
  );
}

/**
 * What the model picker says in place of the models of a computer it can read
 * none from ({@link hostIsTooOldToConnect}), else `null`. An older computer
 * that is connected still answers for its models, so the picker keeps them.
 */
export function useTooOldToConnectNotice(hostId: string): string | null {
  return useSyncExternalStore(subscribeNeedsUpdate, () =>
    hostIsTooOldToConnect(hostId) ? createNoticeNaming(hostId) : null,
  );
}

/**
 * A chat this app would not start on a computer that runs an older Traycer.
 * Raised before anything is sent, so nothing was created; its message is the
 * sentence to show.
 */
export class OlderComputerError extends HostRpcError {
  constructor(message: string) {
    super({
      code: "RPC_ERROR",
      message,
      requestId: "client-preflight",
      method: "epic.createChat",
      fatalDetails: null,
    });
    this.name = "OlderComputerError";
  }
}

/**
 * Throws {@link OlderComputerError} for a chat to be started on `hostId` in
 * the task `epicId` while that host runs an older Traycer: nothing is started
 * there from here until it updates. Every `epic.createChat` this app sends
 * calls it first.
 */
export function refuseChatOnOlderComputer(
  epicId: string,
  hostId: string,
): void {
  const refusal = olderComputerCreateRefusal(epicId, hostId);
  if (refusal !== null) throw new OlderComputerError(refusal);
}

/**
 * What a chat on such a host says in place of its message box, naming it by
 * its kind ("This bot is on…").
 */
export function olderComputerNotice(
  computerName: string | null,
  chatKind: ChatTitleKind,
): string {
  return `This ${chatNoun(chatKind)} is on ${computerName ?? "another computer"}, which runs an older Traycer. Update Traycer there to use it from here.`;
}
