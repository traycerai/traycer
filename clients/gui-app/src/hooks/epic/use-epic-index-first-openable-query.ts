import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useEpicIndexQuestion } from "@/hooks/epic/use-epic-index-question";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

export interface UseEpicIndexFirstOpenableArgs {
  /** The task's index session; `null` asks nothing (the task reads its own artifacts). */
  readonly session: ArtifactIndexSession | null;
  /** The task session's own host client: the computer that serves its index lane. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  /** Strictly ascending, at least one. */
  readonly kinds: readonly EpicArtifactKind[];
  readonly enabled: boolean;
}

/**
 * `epic.index.firstOpenable`: the task's first live artifact of `kinds` in
 * tree order, as the serving computer walks its own index (depth first,
 * siblings by `createdAt` then id; chats take no part).
 */
export function useEpicIndexFirstOpenable(
  args: UseEpicIndexFirstOpenableArgs,
): HostQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.index.firstOpenable">
> {
  const { epicId, kinds } = args;
  const params = useMemo(
    () => ({ epicId, kinds: [...kinds] }),
    [epicId, kinds],
  );
  return useEpicIndexQuestion({
    session: args.session,
    client: args.client,
    method: "epic.index.firstOpenable",
    params,
    enabled: args.enabled,
    keepPreviousAnswer: false,
  });
}
