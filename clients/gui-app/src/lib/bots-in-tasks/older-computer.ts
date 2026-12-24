import { useMemo, useSyncExternalStore } from "react";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  readHostDirectoryEntry,
  subscribeAnyHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import { getEpicSessionHostId } from "@/lib/registries/epic-session-registry";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";

/**
 * A call every host on the 2.0 line serves, as part of a complete handshake:
 * the record listing this app reads a task's chats with. A host far newer
 * than this app answers with the frozen status-only floor alone
 * (`status-only-floor.ts`), which does not have it; a host not connected yet
 * has no answer at all. Only calls are negotiated at a connection: a stream,
 * such as the status lane, is negotiated when it opens, so no stream name
 * can stand for a complete handshake.
 */
const FULL_HANDSHAKE_METHOD = "epic.listChatRecords";

/** Served by a host that labels its chats (`epic.retryChatMigration`). */
const CHAT_LABELS_METHOD = "epic.retryChatMigration";

/**
 * The record listing's first minor that states each chat's transfer
 * watermark. A host that serves it serves the record stream's `@1.12` too.
 */
const WATERMARKED_LIST_MINOR = 13;

/**
 * Whether `hostId`'s last complete handshake in this app run showed a Traycer
 * that does not label its chats, or does not state their transfer watermarks,
 * without which this app records none of them: an older one. `false` while
 * nothing is known of it, or when what is known is not a complete handshake.
 */
export function hostRunsOlderTraycer(hostId: string): boolean {
  if (hostId === POOL_HOST_ID) return false;
  const methods = getNegotiatedHostMethods(hostId);
  if (methods === null || !methods.has(FULL_HANDSHAKE_METHOD)) return false;
  if (!methods.has(CHAT_LABELS_METHOD)) return true;
  const list = getNegotiatedHostMethodVersion(hostId, FULL_HANDSHAKE_METHOD);
  return (
    list !== null && list.major === 1 && list.minor < WATERMARKED_LIST_MINOR
  );
}

/** {@link hostRunsOlderTraycer}, as the host's handshakes change it. */
export function useHostRunsOlderTraycer(hostId: string): boolean {
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    hostRunsOlderTraycer(hostId),
  );
}

/**
 * Whether nothing can be started on `hostId` from here until its Traycer is
 * updated: {@link hostRunsOlderTraycer}, or {@link hostIsTooOldToConnect}. A
 * sandbox that is not awake never needs it, whatever its last handshake
 * showed: waking it updates it.
 */
export function hostNeedsUpdateToStart(hostId: string): boolean {
  const entry = readHostDirectoryEntry(hostId);
  if (entry !== null && isSandboxNotAwake(entry)) return false;
  return hostRunsOlderTraycer(hostId) || hostIsTooOldToConnect(hostId);
}

/**
 * Whether `hostId`, with no complete handshake, last reported a version this
 * app no longer connects to. Such a computer is refused before any handshake,
 * so the handshake alone never speaks for it, and nothing can be read from it.
 * A complete handshake wins over the report, which can lag an update.
 */
function hostIsTooOldToConnect(hostId: string): boolean {
  if (hostId === POOL_HOST_ID) return false;
  if (getNegotiatedHostMethods(hostId)?.has(FULL_HANDSHAKE_METHOD) === true)
    return false;
  const entry = readHostDirectoryEntry(hostId);
  return (
    entry !== null &&
    !isSandboxNotAwake(entry) &&
    hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  );
}

/** A sandbox that is not awake updates once it is woken, as starting there does. */
function isSandboxNotAwake(entry: HostDirectoryEntry): boolean {
  return (
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null &&
    entry.sandbox.state !== "awake"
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
  const label = readHostDirectoryEntry(hostId)?.label ?? null;
  return olderComputerCreateNotice(
    hostLabelAtSentenceStart(hostNameFromLabel(label, hostId)),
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
