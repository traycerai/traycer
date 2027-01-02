import { useMemo } from "react";
import type { WorktreeBindingOwnerKind } from "@traycer/protocol/host/worktree-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useWorktreeGetBinding } from "@/hooks/worktree/use-worktree-get-binding-query";
import { useActiveEpicProjection } from "@/lib/commands/sources/open/use-active-epic-projection";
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
  const latestOwner = useMemo(
    () =>
      seedHostId === null
        ? null
        : latestConversationOwner(projection, seedHostId, true),
    [projection, seedHostId],
  );
  const canReadBinding =
    epicId !== null &&
    latestOwner !== null &&
    seedHostId !== null &&
    (latestOwner.hostId === null || latestOwner.hostId === seedHostId);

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
    pending: bindingQuery.isLoading,
  };
}

/**
 * Run settings can come from any chat still held, including archived chats.
 * A null host considers every computer in the task.
 */
export function latestCreatedConversationOwner(
  projection: Pick<OpenEpicState, "chats"> | null,
  hostId: string | null,
): ConversationWorkspaceOwner | null {
  return latestConversationOwner(projection, hostId, false);
}

function latestConversationOwner(
  projection: Pick<OpenEpicState, "chats"> | null,
  hostId: string | null,
  unarchivedOnly: boolean,
): ConversationWorkspaceOwner | null {
  if (projection === null) return null;
  let latest: ConversationWorkspaceOwner | null = null;
  for (const id of projection.chats.allIds) {
    const chat = projection.chats.byId[id];
    if (unarchivedOnly && chat.archivedAt !== null) continue;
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
