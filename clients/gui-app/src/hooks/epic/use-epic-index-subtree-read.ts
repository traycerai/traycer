import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicIndexSummarizeSubtreesResponse } from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@/lib/host";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
} from "@/hooks/epic/use-epic-index-question";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

type DescendantCounts = Readonly<Record<EpicArtifactKind, number>>;

interface UseEpicIndexSubtreeReadArgs {
  /** The task's index session; `null` asks nothing. */
  readonly session: ArtifactIndexSession | null;
  /** The task session's own host client: the computer that serves its index lane. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  /** The artifact to ask about; `null` asks nothing. */
  readonly artifactId: string | null;
}

/**
 * The counts of a completed answer about exactly `artifactId`. The answer
 * splits the selection between `subtrees` and `notLive`. A matching subtree
 * must have weight one because an outermost entry can cover more selected rows.
 */
function summaryOf(
  data: EpicIndexSummarizeSubtreesResponse | undefined,
  artifactId: string,
): DescendantCounts | null {
  if (data?.kind !== "answer" || data.nextCursor !== null) return null;
  const named = [
    ...data.notLive,
    ...data.subtrees.map((subtree) => subtree.artifactId),
  ];
  return named.length === 1 &&
    named[0] === artifactId &&
    data.subtrees.every((subtree) => subtree.selected === 1)
    ? data.descendantsByKind
    : null;
}

/** The complete descendant counts for the artifact whose export menu is open. */
export function useEpicIndexSubtreeRead(
  args: UseEpicIndexSubtreeReadArgs,
): DescendantCounts | null {
  const { epicId, artifactId } = args;
  const confirmation = useEpicIndexConfirmation(args.session);
  const hostId = useRequesterHostId(args.client);
  const params = useMemo(
    () => ({
      epicId,
      selection: {
        positions: [],
        include: artifactId === null ? [] : [artifactId],
        exclude: [],
      },
      cursor: null,
    }),
    [epicId, artifactId],
  );
  const question = useEpicIndexQuestion({
    session: args.session,
    client: args.client,
    method: "epic.index.summarizeSubtrees",
    params,
    enabled: artifactId !== null,
    keepPreviousAnswer: false,
  });
  // A failed ask keeps Query's earlier answer beside the error, and a read
  // under way shows the stale answer it replaces: neither answers this one.
  const { data, isEnabled, isError, isStale, fetchStatus } = question;
  if (
    artifactId === null ||
    confirmation === null ||
    hostId === null ||
    !isEnabled ||
    isError ||
    (isStale && fetchStatus !== "idle")
  ) {
    return null;
  }
  return summaryOf(data, artifactId);
}
