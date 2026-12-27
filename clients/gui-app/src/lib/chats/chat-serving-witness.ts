import {
  createContext,
  use,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { isPoolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  readProcessHostRpcTierPlan,
  type ChatServingKey,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  ChatCatchingUpReason,
  ChatServing,
} from "@traycer/protocol/host/chat-serving/index";
import {
  severalOwnersKnown,
  useSeveralOwnersKnown,
} from "@/lib/chats/chat-id-owners";
import { isStartedHostEntry } from "@/lib/chats/chat-owner-pool-state";
import {
  readTaskEnvironmentArmChats,
  useEnvironmentArmChats,
} from "@/hooks/environment/use-environment-arms";
import {
  isChatContinuingOnItsHost,
  useChatContinuingOnItsHost,
} from "@/lib/chats/chat-continuing-on-host";
import {
  isChatLiveMoveActiveForHost,
  useChatLiveMoveActiveForHost,
} from "@/lib/chats/chat-live-move-state";
import type { AskedChatTab } from "@/lib/chats/known-chat-tile-owner";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import type { RetainingChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * The server's word on where a chat is served. `null` in a build with no pool:
 * every chat is then served by its own host.
 */
export const ChatServingWitnessContext =
  createContext<RetainingChatServingWitness | null>(null);

/**
 * Why the witness is asked about a chat.
 *
 * - `dropped` - the chat's own host said in its list that it dropped the chat's
 *   records (`evicted`, `epic.listChatRecords@1.4`). The list can be 20 s old,
 *   so the server may overrule it. No open waits for the server's answer.
 * - `unlisted` - no list the app holds speaks for the chat's host: another host
 *   serves the task's list, the list's host is not known yet, or the chat is
 *   outside the open task. The answer names a moved chat's new host and says
 *   that a chat is catching up. It never chooses who serves the chat.
 */
type ChatServingWitnessArm = "dropped" | "unlisted";

/**
 * Whether the open epic's list says its serving host dropped `chat`'s
 * records. Reads that epic's store only when the chat is in it, since the
 * list speaks about no other chat.
 */
function useListedDropped(
  listedStore: OpenEpicStoreHandle["store"] | null,
  chatId: string,
): boolean {
  const subscribe = useCallback(
    (onChange: () => void): (() => void) =>
      listedStore === null ? () => undefined : listedStore.subscribe(onChange),
    [listedStore],
  );
  const read = (): boolean =>
    listedStore?.getState().evictedChatIds.has(chatId) ?? false;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The last thing the chat's own host said, kept while another host serves the
 * task's list. `says` is `null` while no list speaks for the chat's host.
 */
function useLastWordOfHost(
  chat: ChatServingKey,
  says: boolean | null,
): boolean {
  const key = JSON.stringify([chat.hostId, chat.epicId, chat.chatId]);
  const [last, setLast] = useState({ key, dropped: false });
  const dropped = says ?? (last.key === key && last.dropped);
  if (last.key !== key || last.dropped !== dropped) setLast({ key, dropped });
  return dropped;
}

function useChatServingWitnessArm(
  chat: ChatServingKey,
): ChatServingWitnessArm | null {
  const chatHost = useHostDirectoryEntry(chat.hostId);
  // The epic's list is the open epic's, served by its session's host: it
  // speaks about this chat only when the chat is in that epic.
  const openEpic = useMaybeOpenEpicHandle();
  const listedStore =
    openEpic !== null && openEpic.epicId === chat.epicId
      ? openEpic.store
      : null;
  const listHostId = useEpicSessionHostId();
  const listedDropped = useListedDropped(listedStore, chat.chatId);
  const speaks = listedStore !== null && listHostId === chat.hostId;
  const dropped = useLastWordOfHost(chat, speaks ? listedDropped : null);
  if (chatHost === null || isPoolHostDirectoryEntry(chatHost)) return null;
  if (dropped) return "dropped";
  return speaks ? null : "unlisted";
}

interface ApplicableWitness {
  readonly witness: RetainingChatServingWitness;
  readonly arm: ChatServingWitnessArm;
}

/**
 * The witness, when it applies to `chat` (see {@link ChatServingWitnessArm}).
 * Keeps the chat's state subscribed while the caller is mounted.
 */
function useApplicableWitness(chat: ChatServingKey): ApplicableWitness | null {
  const witness = use(ChatServingWitnessContext);
  const arm = useChatServingWitnessArm(chat);
  const applicable =
    witness !== null && readProcessHostRpcTierPlan().pool !== null
      ? witness
      : null;
  const watched = applicable !== null && arm !== null ? applicable : null;
  const { hostId, epicId, chatId } = chat;
  useEffect(
    () => watched?.retain({ hostId, epicId, chatId }),
    [watched, hostId, epicId, chatId],
  );
  // A team host's chat is environment-owned, so its publication is the row
  // appearing in the environment arm. Until then the pool ends the witness's
  // stream `CHAT_NOT_VISIBLE`; the row's arrival reopens it, leaving a
  // healthy stream and every holder alone.
  const published = useEnvironmentArmChats(watched === null ? "" : epicId).some(
    (row) => row.identity.chatId === chatId,
  );
  useEffect(() => {
    if (published) watched?.reopen({ hostId, epicId, chatId });
  }, [watched, hostId, epicId, chatId, published]);
  return watched === null || arm === null ? null : { witness: watched, arm };
}

/**
 * The server's published state for `chat`, re-read on every change. The server
 * is asked by the chat's id and names no owner, so `null` while this window
 * knows chats of several people under that id.
 */
export function useChatServing(chat: ChatServingKey): ChatServing | null {
  return useAppliedServing(chat, useApplicableWitness(chat));
}

function useAppliedServing(
  chat: ChatServingKey,
  applicable: ApplicableWitness | null,
): ChatServing | null {
  const witness = applicable?.witness ?? null;
  const subscribe = useCallback(
    (listener: () => void): (() => void) =>
      witness === null ? () => undefined : witness.subscribe(listener),
    [witness],
  );
  const serving = useSyncExternalStore(subscribe, () =>
    witness === null ? null : witness.servingFor(chat),
  );
  const openEpic = useMaybeOpenEpicHandle();
  const ambiguous = useSeveralOwnersKnown(
    chat,
    openEpic?.epicId === chat.epicId ? openEpic.store : null,
    serving !== null,
  );
  return ambiguous ? null : serving;
}

/**
 * Why a chat is catching up, as a tab says it. A transfer concerns the tab only
 * on the computer that takes the chat, where it is (`hostId`) or goes to
 * (`movesTo`, `null` for no move under way).
 */
export function catchingUpReasonFor(
  tab: { readonly hostId: string; readonly movesTo: string | null },
  serving: ChatServing | null,
): ChatCatchingUpReason | null {
  if (serving?.state !== "catching-up") return null;
  const { catchingUp, ownerHostId } = serving;
  return catchingUp === "transfer" &&
    ownerHostId !== tab.hostId &&
    ownerHostId !== tab.movesTo
    ? null
    : catchingUp;
}

/**
 * Whether `serving` is the short hydration window of a live move onto
 * `chatHost`, an awake, reachable host (`catchingUp === "transfer"`). The destination host
 * already pauses `chat.subscribe` via `awaitPendingTransfer`, so keeping the
 * route on the destination avoids detouring through a read-only pool copy.
 * Sleeping sandboxes (`at-rest` or non-awake) and non-transfer catchups
 * (`indexing`, `final-publication`) are unaffected.
 */
function isActiveLiveTransferCatchUp(
  serving: ChatServing | null,
  chatHost: HostDirectoryEntry | null,
): boolean {
  if (
    serving?.state !== "catching-up" ||
    serving.catchingUp !== "transfer" ||
    serving.ownerHostId !== chatHost?.hostId ||
    chatHost.transportDialability !== "dialable"
  ) {
    return false;
  }
  return (
    !isStartedHostEntry(chatHost) ||
    (chatHost.sandbox.state === "awake" && !chatHost.sandbox.frozen)
  );
}

/**
 * Whether the serving witness currently reports an active live-host transfer
 * catchup for `chat` (used to keep the composer locked cleanly even in windows
 * that did not initiate `chat.continueHere`).
 */
export function useChatLiveTransferCatchingUp(chat: ChatServingKey): boolean {
  const serving = useChatServing(chat);
  const chatHost = useHostDirectoryEntry(chat.hostId);
  return isActiveLiveTransferCatchUp(serving, chatHost);
}

/** Whether the server says that `chat` is live on its host, or arriving there. */
function servedOnItsHost(
  chat: ChatServingKey,
  serving: ChatServing | null,
  chatHost: HostDirectoryEntry | null,
): boolean {
  return (
    (serving?.state === "live" && serving.ownerHostId === chat.hostId) ||
    isActiveLiveTransferCatchUp(serving, chatHost)
  );
}

export interface DroppedChat {
  /**
   * The chat's host dropped its records and nothing says they are back: a
   * running host is then not asked to open the chat.
   */
  readonly dropped: boolean;
  /**
   * The list, not overruled by the server, still says so. A hold that brought
   * the chat back (`holdChatOnItsHost`) is released once this is false.
   */
  readonly held: boolean;
}

/**
 * Whether `chat`'s host dropped its records, re-read on every change. `tab` is
 * the tab that asks, `null` for a reader that is none.
 */
export function useDroppedChat(
  chat: ChatServingKey,
  tab: AskedChatTab | null,
): DroppedChat {
  const applicable = useApplicableWitness(chat);
  const serving = useAppliedServing(chat, applicable);
  const chatHost = useHostDirectoryEntry(chat.hostId);
  const continuing = useChatContinuingOnItsHost(chat);
  const liveMoveActive = useChatLiveMoveActiveForHost(chat, tab);
  const held =
    applicable?.arm === "dropped" && !servedOnItsHost(chat, serving, chatHost);
  return { dropped: held && !continuing && !liveMoveActive, held };
}

/** What says that a chat's host dropped it, read as it stands when asked. */
export interface DroppedChatFacts {
  readonly chatHost: HostDirectoryEntry | null;
  /** The open epic's store when it is the chat's own epic. */
  readonly listedStore: OpenEpicStoreHandle["store"] | null;
  /** The host serving the open epic's list. */
  readonly listHostId: string | null;
  readonly witness: RetainingChatServingWitness | null;
}

/** {@link useDroppedChat} for a click, which decides at that moment. */
export function readChatDropped(
  chat: ChatServingKey,
  facts: DroppedChatFacts,
): boolean {
  const { chatHost, listedStore, listHostId, witness } = facts;
  if (witness === null || readProcessHostRpcTierPlan().pool === null)
    return false;
  if (
    listHostId !== chat.hostId ||
    listedStore?.getState().evictedChatIds.has(chat.chatId) !== true
  )
    return false;
  const serving = severalOwnersKnown(chat, {
    task: listedStore,
    armChats: readTaskEnvironmentArmChats(chat.epicId),
  })
    ? null
    : witness.servingFor(chat);
  return (
    !servedOnItsHost(chat, serving, chatHost) &&
    !isChatContinuingOnItsHost(chat) &&
    !isChatLiveMoveActiveForHost(chat, null)
  );
}
