import { useMemo, useState } from "react";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR } from "@traycer/protocol/host/epic/chat-records";
import { useWorktreeGetBinding } from "@/hooks/worktree/use-worktree-get-binding-query";
import {
  useActiveEpicHandle,
  useActiveEpicProjection,
} from "@/lib/commands/sources/open/use-active-epic-projection";
import {
  hasWholeChatList,
  useRequireWholeChatListFor,
} from "@/hooks/chats/use-whole-chat-list-demand";
import type { ForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import { buildForkWorkspaceSeed } from "@/lib/worktree/fork-workspace-seed";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

export interface LatestConversationWorkspaceSeed extends ForkWorkspaceSeed {
  readonly sourceOwnerId: string;
  readonly sourceOwnerKind: WorktreeBindingOwnerKind;
}

export interface ConversationWorkspaceOwner {
  readonly id: string;
  readonly ownerKind: WorktreeBindingOwnerKind;
  readonly createdAt: number;
  readonly hostId: string | null;
}

/**
 * A caller that will create the chat on a specific host (a pinned
 * new-conversation modal) passes that host here so the seed is read from and
 * about the SAME host - seeding from the app-wide active host would suggest a
 * worktree that may not exist where the chat is actually created. `null`
 * keeps the historical behavior: active host, active client.
 */
export interface ConversationSeedHostPin {
  readonly hostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}

/**
 * The latest conversation's workspace seed, and whether the binding it is
 * built from is still being read: until that read lands, the seed reads as
 * absent, the same as for a conversation with no binding.
 */
export function useLatestConversationWorkspaceSeed(
  epicId: string | null,
  pin: ConversationSeedHostPin | null,
): {
  readonly seed: LatestConversationWorkspaceSeed | null;
  readonly pending: boolean;
} {
  const projection = useActiveEpicProjection(epicId);
  const activeHostId = useAddressableHostId();
  const activeClient = useHostClient();
  const seedHostId = pin === null ? activeHostId : pin.hostId;
  const client = pin === null ? activeClient : pin.hostClient;
  const { owner: latestOwner, awaitingInventory } = useLatestWorkspaceOwner({
    epicId,
    projection,
    seedHostId,
  });
  const canReadBinding =
    epicId !== null &&
    !awaitingInventory &&
    latestOwner !== null &&
    seedHostId !== null;

  const bindingQuery = useWorktreeGetBinding({
    client,
    epicId: epicId ?? "",
    ownerId: latestOwner?.id ?? "",
    ownerKind: latestOwner?.ownerKind ?? "chat",
    enabled: canReadBinding,
    staleTime: 0,
    refetchOnWindowFocus: false,
    poll: false,
  });

  const stagingKey = useMemo<WorktreeStagingKey | null>(() => {
    if (epicId === null || latestOwner === null) return null;
    return {
      surface: "owner",
      hostId: seedHostId,
      epicId,
      ownerKind: latestOwner.ownerKind,
      ownerId: latestOwner.id,
    };
  }, [epicId, latestOwner, seedHostId]);
  const stagingKeyId =
    stagingKey === null ? null : worktreeStagingKeyString(stagingKey);
  const stagedIntent = useWorktreeIntentStagingStore((state) =>
    stagingKeyId === null ? null : (state.intentByKey[stagingKeyId] ?? null),
  );
  const binding = bindingQuery.data?.binding ?? null;

  const seed = useMemo(() => {
    if (!canReadBinding) return null;
    const seed = buildForkWorkspaceSeed({
      binding,
      stagedIntent,
      hostId: seedHostId,
    });
    if (seed.intent === null) return null;
    return {
      ...seed,
      sourceOwnerId: latestOwner.id,
      sourceOwnerKind: latestOwner.ownerKind,
    };
  }, [binding, canReadBinding, latestOwner, seedHostId, stagedIntent]);
  return {
    seed,
    // `isLoading` is a first fetch in flight, so a read the owner rules out
    // (a disabled query) is never pending.
    pending: awaitingInventory || bindingQuery.isLoading,
  };
}

function useLatestWorkspaceOwner(input: {
  readonly epicId: string | null;
  readonly projection: OpenEpicState | null;
  readonly seedHostId: string | null;
}): {
  readonly owner: ConversationWorkspaceOwner | null;
  readonly awaitingInventory: boolean;
} {
  const { projection, seedHostId } = input;
  const { store, whole, needsInventory } = useWorkspaceSeedInventory(input);
  const [held, setHeld] = useState<{
    readonly store: typeof store;
    readonly hostId: string | null;
    readonly owner: ConversationWorkspaceOwner | null;
  } | null>(null);
  const prepared = held?.store === store && held.hostId === seedHostId;
  const awaitingInventory = needsInventory && !prepared;
  useRequireWholeChatListFor(store, awaitingInventory);
  const ownerNow = useMemo(
    () =>
      awaitingInventory
        ? null
        : latestCreatedConversationOwnerForHost(projection, seedHostId),
    [awaitingInventory, projection, seedHostId],
  );
  if (whole) {
    if (!prepared || held.owner !== ownerNow)
      setHeld({ store, hostId: seedHostId, owner: ownerNow });
    return { owner: ownerNow, awaitingInventory: false };
  }
  if (prepared) return { owner: held.owner, awaitingInventory: false };
  if (held !== null) setHeld(null);
  return {
    owner: ownerNow,
    awaitingInventory:
      awaitingInventory && projection?.chatRecordListFailed !== true,
  };
}

/** An omitted worker can supply the newest workspace on the chosen computer. */
function useWorkspaceSeedInventory(input: {
  readonly epicId: string | null;
  readonly projection: OpenEpicState | null;
  readonly seedHostId: string | null;
}) {
  const { epicId, projection, seedHostId } = input;
  const handle = useActiveEpicHandle(epicId);
  const store = handle?.store ?? null;
  const version = useHostMethodSchemaVersion(
    handle?.hostId ?? null,
    "epic.listChatRecords",
  );
  const whole = projection !== null && hasWholeChatList(projection);
  const canBeShort =
    projection?.chatRecordListWithoutAgents === true ||
    (projection?.chatRecordListAuthoritative !== true &&
      version?.major === 1 &&
      version.minor >= CHAT_RECORD_WITHOUT_AGENTS_LIST_MINOR);
  return {
    store,
    whole,
    needsInventory:
      store !== null && seedHostId !== null && !whole && canBeShort,
  };
}

export function latestCreatedConversationOwner(
  projection: Pick<OpenEpicState, "chats"> | null,
): ConversationWorkspaceOwner | null {
  return latestCreatedConversationOwnerForHost(projection, null);
}

/**
 * Latest created conversation in `projection` whose host matches `hostId` (or
 * legacy chats with no host stamp). Passing `null` considers every host.
 */
export function latestCreatedConversationOwnerForHost(
  projection: Pick<OpenEpicState, "chats"> | null,
  hostId: string | null,
): ConversationWorkspaceOwner | null {
  if (projection === null) return null;
  let latest: ConversationWorkspaceOwner | null = null;
  for (const id of projection.chats.allIds) {
    const chat = projection.chats.byId[id];
    if (hostId !== null && chat.hostId !== null && chat.hostId !== hostId) {
      continue;
    }
    const owner: ConversationWorkspaceOwner = {
      id: chat.id,
      ownerKind: "chat",
      createdAt: chat.createdAt,
      hostId: chat.hostId,
    };
    if (
      latest === null ||
      owner.createdAt > latest.createdAt ||
      (owner.createdAt === latest.createdAt && owner.id > latest.id)
    ) {
      latest = owner;
    }
  }
  return latest;
}
