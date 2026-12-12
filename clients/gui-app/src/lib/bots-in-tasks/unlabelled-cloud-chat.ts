import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  LIST_CLOUD_CHATS_KIND_MINOR,
  type CloudChatSummaryV13,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  getNegotiatedHostMethods,
  getNegotiatedHostMethodVersion,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { collaboratorReference } from "@/lib/chats/collaborator-reference";

/**
 * Whether `hostId`'s cloud chat list states each chat's kind: it speaks
 * `epic.listCloudChats` at the minor that carries `chatKind`. Below it every
 * row reads as stating none, so no row may be read as unlabelled from it.
 */
function cloudChatListStatesKinds(hostId: string | null): boolean {
  if (hostId === null) return false;
  const version = getNegotiatedHostMethodVersion(hostId, "epic.listCloudChats");
  if (version === null) return false;
  return (
    version.major > 1 ||
    (version.major === 1 && version.minor >= LIST_CLOUD_CHATS_KIND_MINOR)
  );
}

/**
 * A host's {@link cloudChatListStatesKinds}, and since when: the moment this
 * app first read it for that host, or when it last changed. The list's cache
 * entry carries no method version, so only rows fetched after that moment are
 * known to answer under it ({@link cloudChatRowsStateKinds}); older ones are
 * fetched again ({@link useCloudChatRowsStateKinds}).
 */
export interface CloudChatListKinds {
  readonly states: boolean;
  readonly since: number;
}

const NO_KINDS: CloudChatListKinds = { states: false, since: 0 };
const kindsByHost = new Map<string, CloudChatListKinds>();
let watchingManifests = false;

function cloudChatListKindsOn(hostId: string): CloudChatListKinds {
  if (!watchingManifests) {
    watchingManifests = true;
    // Notes when each host already read changes, whether or not anything
    // renders it then, so a reader mounted later still sees when. A host with
    // no handshake left is forgotten: its next read is a first read.
    subscribeNegotiatedManifests(() => {
      for (const knownHostId of [...kindsByHost.keys()]) {
        if (getNegotiatedHostMethods(knownHostId) === null) {
          kindsByHost.delete(knownHostId);
        } else {
          cloudChatListKindsOn(knownHostId);
        }
      }
    });
  }
  const states = cloudChatListStatesKinds(hostId);
  const known = kindsByHost.get(hostId);
  if (known !== undefined && known.states === states) return known;
  const next = { states, since: Date.now() };
  kindsByHost.set(hostId, next);
  return next;
}

/** {@link CloudChatListKinds} for the open task's session host, as it changes. */
export function useCloudChatListKinds(): CloudChatListKinds {
  const hostId = useEpicSessionHostId();
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    hostId === null ? NO_KINDS : cloudChatListKindsOn(hostId),
  );
}

/**
 * Whether rows the list answered at `fetchedAt` (its `dataUpdatedAt`) state
 * kinds: the host's list states them, and they were fetched after this app
 * knew it did. A fetch in the same millisecond may have answered before, so
 * it does not count.
 */
export function cloudChatRowsStateKinds(
  kinds: CloudChatListKinds,
  fetchedAt: number,
): boolean {
  return kinds.states && fetchedAt > kinds.since;
}

/**
 * The task lists already asked for again under each {@link CloudChatListKinds}
 * (one per host and moment), by task id: the attempt, not its success, so a
 * computer that keeps refusing the list is asked once more, not forever.
 */
const refetchedUnder = new WeakMap<CloudChatListKinds, Set<string>>();

/**
 * {@link cloudChatRowsStateKinds} for the task `taskId`'s cloud chat list,
 * asking for that list again once when the rows it holds predate what its
 * computer now states, so a list the side list or a tile read first is not
 * left unread by position until something else refetches it. Once per task
 * per change of what the computer states, whatever that ask returns; the
 * list's own retry policy is left as it is.
 */
export function useCloudChatRowsStateKinds(list: {
  readonly taskId: string;
  readonly dataUpdatedAt: number;
  readonly isFetching: boolean;
  readonly hasData: boolean;
  readonly refetch: (options: { readonly cancelRefetch: boolean }) => unknown;
}): boolean {
  const kinds = useCloudChatListKinds();
  const statesKinds = cloudChatRowsStateKinds(kinds, list.dataUpdatedAt);
  const stale =
    kinds.states && list.hasData && !statesKinds && !list.isFetching;
  const { refetch, taskId } = list;
  useEffect(() => {
    if (!stale) return;
    const asked = refetchedUnder.get(kinds) ?? new Set<string>();
    if (asked.has(taskId)) return;
    asked.add(taskId);
    refetchedUnder.set(kinds, asked);
    // Joins a fetch already under way, so readers of one list ask once.
    void refetch({ cancelRefetch: false });
  }, [kinds, refetch, stale, taskId]);
  return statesKinds;
}

/**
 * Whether a cloud row is a chat its own computer has not labelled yet: it
 * states no kind and no thread origin. Read only from a list that states kinds.
 */
export function isUnlabelledCloudChat(chat: CloudChatSummaryV13): boolean {
  return chat.chatKind === undefined && chat.threadOf === undefined;
}

/**
 * Whether the open task's cloud list holds the chat `chatId` of
 * `ownerUserId` with no label, from the list the task panel and side list
 * read (one cached read). `false` while that list has not answered, from a
 * host whose list states no kinds, and from rows fetched before it began to.
 */
export function useUnlabelledCloudChat(input: {
  readonly epicId: string;
  readonly ownerUserId: string | null;
  readonly chatId: string;
}): boolean {
  const { epicId, ownerUserId, chatId } = input;
  const client = useEpicSessionHostClient();
  const kinds = useCloudChatListKinds();
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0 && ownerUserId !== null && kinds.states,
  });
  const rows = list.data?.chats;
  const statesKinds = useCloudChatRowsStateKinds({
    taskId: epicId,
    dataUpdatedAt: list.dataUpdatedAt,
    isFetching: list.isFetching,
    hasData: rows !== undefined,
    refetch: list.refetch,
  });
  return useMemo(() => {
    if (!statesKinds || rows === undefined || ownerUserId === null) {
      return false;
    }
    const row = rows.find(
      (chat) =>
        chat.identity.chatId === chatId &&
        chat.identity.ownerUserId === ownerUserId,
    );
    return row !== undefined && isUnlabelledCloudChat(row);
  }, [chatId, ownerUserId, rows, statesKinds]);
}

/** A panel row's line for a chat its own computer has not labelled yet. */
export const NOT_UPDATED_ROW_LINE = "Not updated yet";

/**
 * What a teammate's chat that is not labelled yet says, on its row and in
 * place of its message box: whose it is, the steps that make it a bot, and
 * that it reads here meanwhile. Their computer's version is not visible from
 * here, so both steps are named.
 */
export function teammateUnlabelledNotice(ownerName: string | null): string {
  return `This chat is ${collaboratorReference(ownerName)}'s and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.`;
}

/**
 * The step an offline copy of the person's own unlabelled chat adds when its
 * computer is known to run a current Traycer: it labels the task's chats once
 * the task opens there.
 */
export const OPEN_TASK_THERE_SENTENCE = "Open this task there to update it.";

/**
 * What a row of the person's own agent says while its computer, named
 * `computerName`, has not labelled it and is not known to run an older
 * Traycer: the step it needs only where one is known to apply, the task
 * opened on that computer, when it opens here as its copy (`opensCopy`) and
 * that computer runs a current Traycer (`current`).
 */
export function ownUnlabelledNotice(input: {
  readonly computerName: string;
  readonly opensCopy: boolean;
  readonly current: boolean;
}): string {
  return input.opensCopy && input.current
    ? `This agent is on ${input.computerName}, which is offline. ${OPEN_TASK_THERE_SENTENCE}`
    : `This agent is on ${input.computerName} and hasn't been updated yet.`;
}
