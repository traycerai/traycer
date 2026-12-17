import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostRpcRegistry } from "@/lib/host";
import { readWithinCloneSourceBudget } from "@/lib/commands/actions/clone-source-read";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { hostQueryKeys } from "@/lib/query-keys";

/**
 * Where a clone's settings-only retry finds the source chat's run settings in
 * this window, when the target has no copy of the chat to take them from.
 */
export interface CloneSourceChat {
  readonly epicId: string;
  readonly chatId: string;
  /** The chat's own computer: the host its session and its settings reads
   *  are keyed by. */
  readonly sourceHostId: string;
}

/** The tuple an open session of the chat holds, from its own computer. */
export function openSessionRunSettings(
  source: CloneSourceChat,
): ChatRunSettings | null {
  for (const handle of getChatSessionRegistry().listHandlesForHost(
    source.epicId,
    source.sourceHostId,
  )) {
    if (handle.chatId !== source.chatId) continue;
    const settings = handle.store.getState().chat?.settings ?? null;
    if (settings !== null) return settings;
  }
  return null;
}

/**
 * A tuple the chat's computer already answered to this viewer through
 * `epic.getChatRunSettings` or its batch form, at any age: a stale tuple
 * still beats none. An answer of `{ settings: null }` is not one - it says the
 * computer holds no tuple for this viewer, and the retry then falls to the
 * target's defaults.
 */
export function cachedRunSettings(
  queryClient: QueryClient,
  source: CloneSourceChat,
  viewerUserId: string,
): ChatRunSettings | null {
  if (viewerUserId.length === 0) return null;
  // Both reads key as `[...methodScope, params, viewer]` (`useChatRunSettings`,
  // `useChatRunSettingsBatch`), so the viewer and the params sit at fixed slots.
  const ownAnswers = (method: string) => ({
    queryKey: hostQueryKeys.methodScope(source.sourceHostId, method),
    predicate: (query: { readonly queryKey: readonly unknown[] }) => {
      const params = query.queryKey[3];
      return (
        query.queryKey[4] === viewerUserId &&
        isRecord(params) &&
        params.epicId === source.epicId
      );
    },
  });
  for (const [queryKey, data] of queryClient.getQueriesData<
    ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettings">
  >(ownAnswers("epic.getChatRunSettings"))) {
    const params = queryKey[3];
    if (!isRecord(params) || params.chatId !== source.chatId) continue;
    const settings = data?.settings ?? null;
    if (settings !== null) return settings;
  }
  for (const [, data] of queryClient.getQueriesData<
    ResponseOfMethod<HostRpcRegistry, "epic.getChatRunSettingsBatch">
  >(ownAnswers("epic.getChatRunSettingsBatch"))) {
    const settings =
      data?.entries.find((entry) => entry.chatId === source.chatId)?.settings ??
      null;
    if (settings !== null) return settings;
  }
  return null;
}

/**
 * The chat's tuple as its own computer answers it now, within the clone's
 * source budget; `null` when it answers none, fails, or is late.
 */
export function askSourceComputerForRunSettings(
  client: HostClient<HostRpcRegistry>,
  source: CloneSourceChat,
  abort: AbortSignal,
): Promise<ChatRunSettings | null> {
  return readWithinCloneSourceBudget(
    client
      .request("epic.getChatRunSettings", {
        epicId: source.epicId,
        chatId: source.chatId,
      })
      .then((response) => response.settings),
    abort,
  ).then((settings) => settings ?? null);
}
