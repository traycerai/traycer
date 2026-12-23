import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  isTeamSandboxHostDirectoryEntry,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EnvironmentListResponse } from "@traycer/protocol/host/environment/contracts";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { toastFromHostError } from "@/lib/host-error-toast";
import {
  beginChatLiveMove,
  clearChatLiveMoveForOperation,
  completeChatLiveMoveRequest,
  failChatLiveMove,
  isChatLiveMoveSuperseded,
} from "@/lib/chats/chat-live-move-state";
import {
  patchCachedCloudChatOwnerHost,
  replaceMovedChatTabsInEpic,
} from "@/lib/chats/chat-tab-ownership";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import { chatContinueMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import {
  evictStaleNotVisibleChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
} from "@/stores/epics/canvas/types";

const CONTINUE_METHOD = "chat.continueHere";

/** The task lists that place a chat under its owning host. */
const TASK_LIST_METHODS = ["epic.listCloudChats", "epic.listTaskHosts"];

const NO_ENTRIES: readonly HostDirectoryEntry[] = [];

/**
 * Whether the chat's own host is gone for good, as far as this device can
 * tell: no longer in the directory at all (a destroyed sandbox's host is
 * revoked), or a sandbox the server has destroyed or failed. The server's own
 * row is what the continue is decided on; this only chooses which action the
 * dead tile offers.
 */
function sourceIsRemoved(entry: HostDirectoryEntry | null): boolean {
  if (entry === null) return true;
  if (!isRemoteHostDirectoryEntry(entry) || entry.sandbox === null) {
    return false;
  }
  return (
    entry.sandbox.state === "destroyed" || entry.sandbox.state === "failed"
  );
}

/** The team that owns the environment `ownerUserId` names, or `null`. */
function environmentTeamId(
  environments: EnvironmentListResponse | undefined,
  ownerUserId: string | null,
): string | null {
  if (environments === undefined || ownerUserId === null) return null;
  const environment = environments.environments.find(
    (candidate) =>
      candidate.ownerKind === "organization" &&
      candidate.environmentId === ownerUserId,
  );
  return environment === undefined ? null : environment.ownerId;
}

/**
 * Where a removed team sandbox's chat continues: the first awake sandbox of
 * the same team, in directory order, other than the source, that is not
 * known to lack the method. A host never dialed has no manifest yet, and
 * counts: the press dials it, and a refusal falls back to the clone.
 */
function continueTargetHostId(
  directory: readonly HostDirectoryEntry[],
  teamId: string | null,
  sourceHostId: string,
): string | null {
  if (teamId === null) return null;
  const target = directory.find((entry) => {
    if (
      entry.hostId === sourceHostId ||
      !isTeamSandboxHostDirectoryEntry(entry) ||
      !isRemoteHostDirectoryEntry(entry) ||
      entry.sandbox === null ||
      entry.sandbox.ownerTeamId !== teamId ||
      entry.sandbox.state !== "awake" ||
      entry.sandbox.frozen
    ) {
      return false;
    }
    return canReceiveChat(entry.hostId);
  });
  return target === undefined ? null : target.hostId;
}

/**
 * Re-reads the task's lists (`methods`, keyed by `taskId` or `epicId`), so
 * the chat is grouped under its new host. Cancels first: `invalidateQueries`
 * joins an initial read still in flight (no data yet), and that read's
 * pre-move answer would land after the move, clear the invalidation and keep
 * the chat under its old host - the lists are not polled. See
 * `useCloudChatPayloadList` for the same rule.
 */
export function invalidateTaskLists(
  queryClient: QueryClient,
  epicId: string,
  methods: ReadonlyArray<string>,
): void {
  const filters = {
    predicate: (query: { readonly queryKey: readonly unknown[] }) => {
      const key = query.queryKey;
      const method = methods.find((candidate) =>
        hostQueryKeys.matchesMethodOnAnyHost(key, candidate),
      );
      if (method === undefined) return false;
      const params = key[key[1] === method ? 2 : 3];
      return (
        typeof params === "object" &&
        params !== null &&
        (("taskId" in params && params.taskId === epicId) ||
          ("epicId" in params && params.epicId === epicId))
      );
    },
  };
  void queryClient
    .cancelQueries(filters)
    .then(() => queryClient.invalidateQueries(filters));
}

/**
 * Continue a removed team sandbox's chat on another sandbox of its team
 * (`chat.continueHere`), keeping the chat id: the server moves the chat's
 * authority there and the new host hydrates it from its published copy.
 *
 * The target is found from the chat's environment, not from the app-wide
 * host, which is never a team's. Each tile instance stays bound to its host
 * for life, so a continue swaps the old tab in place for a fresh instance on
 * the new host (or opens one if the old tab was already closed), which says it
 * is catching up until the chat is live there. A refusal for another
 * environment, a target without the method, or a chat that never was a team
 * sandbox's falls back to `fallback`, the dead tile's Clone.
 */
export function useChatContinueHere(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  /** The chat's owner: for a team sandbox's chat, its environment. */
  readonly ownerUserId: string | null;
  readonly name: string;
  readonly fallback: () => void;
}): {
  readonly eligible: boolean;
  /** The target sandbox's name, `null` when there is none. */
  readonly targetLabel: string | null;
  readonly continueHere: () => void;
  readonly continuing: boolean;
} {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const listApplies = authorized && readProcessHostRpcTierPlan().pool !== null;
  const environments = useEnvironmentListQuery(listApplies).data;
  const teamId = environmentTeamId(environments, args.ownerUserId);
  const directory = useHostDirectoryList().data ?? NO_ENTRIES;
  const readTarget = useCallback(
    () => continueTargetHostId(directory, teamId, args.sourceHostId),
    [directory, teamId, args.sourceHostId],
  );
  const targetHostId = useSyncExternalStore(
    subscribeNegotiatedManifests,
    readTarget,
    readTarget,
  );
  const targetLabel = useMemo(
    () =>
      directory.find((entry) => entry.hostId === targetHostId)?.label ?? null,
    [directory, targetHostId],
  );
  const sourceEntry = useHostDirectoryEntry(args.sourceHostId);
  const action = useContinueMutation(args, targetHostId, targetLabel, null);
  return {
    eligible: targetHostId !== null && sourceIsRemoved(sourceEntry),
    targetLabel,
    ...action,
  };
}

function sameTransferOwner(
  source: HostDirectoryEntry,
  target: HostDirectoryEntry,
): boolean {
  if (
    !source.owner ||
    !target.owner ||
    source.owner.kind !== target.owner.kind ||
    source.owner.id !== target.owner.id
  )
    return false;
  return (
    source.owner.kind === "user" ||
    (isRemoteHostDirectoryEntry(target) &&
      target.sandbox?.state === "awake" &&
      !target.sandbox.frozen)
  );
}

// A first pick can precede the destination's first handshake.
function canReceiveChat(hostId: string): boolean {
  return getNegotiatedHostMethods(hostId)?.has(CONTINUE_METHOD) !== false;
}

function moveCandidate(
  source: HostDirectoryEntry | null,
  target: HostDirectoryEntry,
  offline: boolean,
): boolean {
  if (source === null || sourceIsRemoved(source)) return false;
  // An offline source may have no handshake yet. The destination still
  // asks for a Give before taking over from the saved transcript.
  const gives = getNegotiatedHostMethods(source.hostId)?.has("chat.give");
  return (
    (gives ?? offline) &&
    target.hostId !== source.hostId &&
    target.transportDialability === "dialable" &&
    sameTransferOwner(source, target) &&
    canReceiveChat(target.hostId)
  );
}

export function useOfflineMoveTargets(sourceHostId: string) {
  const source = useHostDirectoryEntry(sourceHostId);
  const directory = useHostDirectoryList();
  const entries = directory.data ?? NO_ENTRIES;
  // One flag per directory row keeps the snapshot stable across unrelated handshakes.
  const readSupport = useCallback(
    () =>
      entries
        .map((entry) => (moveCandidate(source, entry, true) ? "1" : "0"))
        .join(""),
    [entries, source],
  );
  const support = useSyncExternalStore(
    subscribeNegotiatedManifests,
    readSupport,
    readSupport,
  );
  return {
    loading: directory.isLoading,
    targets: entries.filter((_, index) => support[index] === "1"),
  };
}

export function useLiveChatContinueHere(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly offline?: boolean;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const source = useHostDirectoryEntry(args.sourceHostId);
  const target = useHostDirectoryEntry(args.targetHostId);
  const readTarget = useCallback(() => {
    return target !== null &&
      moveCandidate(source, target, args.offline === true)
      ? target.hostId
      : null;
  }, [args.offline, source, target]);
  const targetHostId = useSyncExternalStore(
    subscribeNegotiatedManifests,
    readTarget,
    readTarget,
  );
  const targetLabel = target?.label;
  const action = useContinueMutation(
    { ...args, fallback: null },
    targetHostId,
    targetLabel ?? null,
    args.onClose,
  );
  return { targetHostId, targetLabel, ...action };
}

function liveMoveUnavailable(): void {
  toast("This chat can't move to that computer right now.");
}

function makeReplacedChatTileRef(input: {
  readonly chatId: string;
  readonly name: string;
  readonly ownerHostId: string;
  readonly ownerUserId: string | undefined;
}): EpicArtifactRef {
  const replacement = makeOpenableNodeRef({
    id: input.chatId,
    instanceId: crypto.randomUUID(),
    type: "chat",
    name: input.name,
    hostId: input.ownerHostId,
  });
  return input.ownerUserId === undefined
    ? replacement
    : { ...replacement, ownerUserId: input.ownerUserId };
}

function shouldReplaceMovedChatTile(
  tile: EpicArtifactRef,
  criteria: {
    readonly chatId: string;
    readonly sourceHostId: string | null;
    readonly ownerHostId: string;
    readonly canReplaceTile: ((tile: EpicArtifactRef) => boolean) | null;
  },
): boolean {
  if (tile.id !== criteria.chatId || tile.hostId === criteria.ownerHostId) {
    return false;
  }
  if (criteria.sourceHostId !== null && tile.hostId !== criteria.sourceHostId) {
    return false;
  }
  return criteria.canReplaceTile === null || criteria.canReplaceTile(tile);
}

/**
 * Swaps matching chat tiles for `chatId` in `epicId`'s task tabs for a fresh
 * instance bound to `ownerHostId`, keeping pane, index, and active state
 * without mutating the old instance's bound host. Pass `sourceHostId` for a
 * single-host Continue Here, or `canReplaceTile` for a task move so staying
 * same-id chats owned by another user stay untouched.
 */
export function replaceMovedChatTabs(args: {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string | null;
  readonly canReplaceTile: ((tile: EpicArtifactRef) => boolean) | null;
  readonly ownerHostId: string;
  readonly nextOwnerUserId: string | null;
  readonly name: string;
}): boolean {
  const {
    epicId,
    chatId,
    sourceHostId,
    canReplaceTile,
    ownerHostId,
    nextOwnerUserId,
    name,
  } = args;
  if (ownerHostId === sourceHostId) return false;
  const state = useEpicCanvasStore.getState();
  let replaced = false;
  for (const tab of Object.values(state.tabsById)) {
    if (tab === undefined || tab.epicId !== epicId) continue;
    const canvas = state.canvasByTabId[tab.tabId];
    if (canvas === undefined) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (
          tile?.type !== "chat" ||
          !shouldReplaceMovedChatTile(tile, {
            chatId,
            sourceHostId,
            ownerHostId,
            canReplaceTile,
          })
        ) {
          continue;
        }
        state.replacePublishedChatTileInTab(
          tab.tabId,
          pane.id,
          instanceId,
          makeReplacedChatTileRef({
            chatId,
            name,
            ownerHostId,
            ownerUserId: nextOwnerUserId ?? tile.ownerUserId,
          }),
        );
        replaced = true;
      }
    }
  }
  return replaced;
}
function useContinueMutation(
  args: {
    readonly epicId: string;
    readonly chatId: string;
    readonly sourceHostId: string;
    readonly name: string;
    readonly fallback: (() => void) | null;
  },
  targetHostId: string | null,
  targetLabel: string | null,
  onClose: (() => void) | null,
) {
  const namedClient = useHostClientForHostId(targetHostId);
  const targetClient = targetHostId === null ? null : namedClient;
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const { epicId, chatId, sourceHostId, name, fallback } = args;
  const noun = chatNoun(useChatTitleKind(chatId));
  const retryRef = useRef<(() => void) | null>(null);
  const mutation = useHostMutation({
    client: targetClient,
    method: "chat.continueHere",
    mapVariables: (variables: { readonly operationId: string }) => ({
      epicId,
      chatId,
      operationId: variables.operationId,
      force: false,
    }),
    options: {
      mutationKey: chatContinueMutationKeys.continueHere(epicId, chatId),
      // A Give can close the source session before the reply arrives.
      // Mutation-level callbacks survive the source tile unmounting.
      onSuccess: (answer, variables) => {
        if (isChatLiveMoveSuperseded(epicId, chatId, variables.operationId)) {
          return;
        }
        if (answer.kind === "refused") {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          if (answer.reason === "other-environment") {
            (fallback ?? liveMoveUnavailable)();
            return;
          }
          if (answer.reason === "source-live") {
            if (fallback === null) liveMoveUnavailable();
            else
              toast(`This ${noun}'s sandbox still exists. Resume it instead.`);
            return;
          }
          if (answer.reason === "never-published") {
            toast(`This ${noun} has nothing saved to continue from.`);
            return;
          }
        }
        // Accepted, ready, or already moved by another press: open the
        // chat where it now belongs.
        const ownerHostId = answer.ownerHostId;
        if (ownerHostId === null) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          return;
        }
        evictStaleNotVisibleChatSessions(epicId, chatId, ownerHostId);
        completeChatLiveMoveRequest({
          epicId,
          chatId,
          operationId: fallback === null ? variables.operationId : null,
          sourceHostId,
          ownerHostId,
          targetLabel: ownerHostId === targetHostId ? targetLabel : null,
        });
        patchCachedCloudChatOwnerHost({
          queryClient,
          epicId,
          chatId,
          sourceHostId,
          ownerHostId,
        });
        invalidateTaskLists(queryClient, epicId, TASK_LIST_METHODS);
        if (
          replaceMovedChatTabsInEpic({
            epicId,
            chatId,
            sourceHostId,
            ownerHostId,
            ownerUserId: undefined,
            name,
          })
        ) {
          return;
        }
        openTile(
          {
            node: {
              id: chatId,
              instanceId: crypto.randomUUID(),
              type: "chat",
              name,
              hostId: ownerHostId,
            },
            target: { epicId },
            gesture: "explicit",
            modifiers: null,
            placement: null,
            // Dedupe is per host so a second press focuses the destination tab
            // when the source tab was already closed before the move answered.
            dedupe: true,
            source: "direct_ui",
          },
          "user",
        );
      },
      onError: (error, variables) => {
        if (isChatLiveMoveSuperseded(epicId, chatId, variables.operationId)) {
          return;
        }
        if (isUnservedMethodCode(error.code)) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          (fallback ?? liveMoveUnavailable)();
          return;
        }
        const toastFallbackMessage = `Couldn't continue this ${noun} here.`;
        let inlineErrorMessage: string | null = null;
        // The target refuses before the chat moves when its store cannot keep
        // the chat's kind or thread, or when the chat states no kind for a
        // copy to carry: the chat stays where it was. The latter rides
        // `RPC_ERROR` with a machine prefix that is never shown.
        if (
          error.code === "CHAT_STORE_FEATURE_UNAVAILABLE" ||
          (error.code === "RPC_ERROR" &&
            error.message.startsWith("KIND_UNSTATED:"))
        ) {
          inlineErrorMessage = `This computer can't take this ${noun} yet.`;
          toast(`This ${noun} can't continue here yet.`);
        } else if (error.code === "TASK_UPDATING") {
          inlineErrorMessage = TASK_UPDATING_MESSAGE;
          toast(TASK_UPDATING_MESSAGE);
        } else {
          toastFromHostError(error, toastFallbackMessage);
        }
        if (fallback !== null) {
          clearChatLiveMoveForOperation(epicId, chatId, variables.operationId);
          return;
        }
        failChatLiveMove({
          epicId,
          chatId,
          operationId: variables.operationId,
          sourceHostId,
          targetHostId: targetHostId ?? sourceHostId,
          targetLabel,
          errorMessage: inlineErrorMessage,
          retry: retryRef.current,
        });
      },
    },
  });
  const { mutate, isPending } = mutation;
  const continueHere = useCallback(() => {
    if (targetHostId === null) return;
    evictStaleNotVisibleChatSessions(epicId, chatId, targetHostId);
    // One id per press: the mutation's own retry (and a lost answer) reuses
    // it, so the server moves the chat at most once for this press.
    const operationId = crypto.randomUUID();
    if (fallback === null) {
      const sourceHandle = getChatSessionRegistry().peek(
        epicId,
        chatId,
        sourceHostId,
      );
      const sourceState = sourceHandle?.store.getState() ?? null;
      beginChatLiveMove({
        epicId,
        chatId,
        operationId,
        sourceHostId,
        targetHostId,
        targetLabel,
        carriedMessages:
          sourceState?.snapshotLoaded === true ? sourceState.messages : null,
        carriedTranscriptWindow:
          sourceState?.snapshotLoaded === true &&
          sourceState.transcriptWindow.rowCount > 0
            ? sourceState.transcriptWindow
            : null,
        retry: () => retryRef.current?.(),
      });
    }
    mutate(
      { operationId },
      onClose === null ? undefined : { onSettled: onClose },
    );
  }, [
    chatId,
    epicId,
    fallback,
    mutate,
    onClose,
    sourceHostId,
    targetHostId,
    targetLabel,
  ]);
  useLayoutEffect(() => {
    retryRef.current = continueHere;
  }, [continueHere]);
  return { continueHere, continuing: isPending };
}
