import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EpicIndexSubtreeToken,
  EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@/lib/host";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import {
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
  useEpicIndexQuestionFailed,
} from "@/hooks/epic/use-epic-index-question";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { EpicIndexSummaryAuthority } from "./use-epic-index-selection-summary";

export interface UseEpicIndexSubtreeDescendantsArgs {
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
): Pick<EpicIndexSubtreeAnswer, "descendantsByKind" | "subtreeToken"> | null {
  if (data?.kind !== "answer" || data.nextCursor !== null) return null;
  const named = [
    ...data.notLive,
    ...data.subtrees.map((subtree) => subtree.artifactId),
  ];
  return named.length === 1 &&
    named[0] === artifactId &&
    data.subtrees.every((subtree) => subtree.selected === 1)
    ? {
        descendantsByKind: data.descendantsByKind,
        subtreeToken: data.subtrees[0]?.subtreeToken ?? null,
      }
    : null;
}

export interface EpicIndexSubtreeAnswer {
  readonly descendantsByKind: ArtifactDescendantCounts;
  readonly subtreeToken: EpicIndexSubtreeToken | null;
  readonly authority: EpicIndexSummaryAuthority;
}

/**
 * `epic.index.summarizeSubtrees` for one artifact: what deleting it also
 * deletes, by kind, counted by the serving computer from its whole index.
 *
 * Asked while `artifactId` is set, and answered only through that live
 * question: `null` until an answer about exactly that artifact arrives under
 * the lane's current confirmation, and `null` for `unavailable`, a failed ask
 * (a failed refetch included) or a question no longer asked, and while a
 * read asks again over a stale cached answer. A not-live artifact is
 * answered with no descendants.
 */
export function useEpicIndexSubtreeDescendants(
  args: UseEpicIndexSubtreeDescendantsArgs,
): ArtifactDescendantCounts | null {
  const { answer } = useEpicIndexSubtreeRead(args, undefined);
  return answer?.descendantsByKind ?? null;
}

export interface EpicIndexSubtreeRead {
  readonly answer: EpicIndexSubtreeAnswer | null;
  /** Whether the read ended without an answer about exactly that artifact. */
  readonly failed: boolean;
}

export function useEpicIndexSubtreeRead(
  args: UseEpicIndexSubtreeDescendantsArgs,
  passId: string | undefined,
): EpicIndexSubtreeRead {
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
    ...(passId === undefined ? {} : { passId }),
  });
  // A failed ask keeps Query's earlier answer beside the error, and a read
  // under way shows the stale answer it replaces: neither answers this one.
  const { data, isEnabled, isError, isStale, fetchStatus } = question;
  const questionFailed = useEpicIndexQuestionFailed(question);
  const answer = useMemo(() => {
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
    const summary = summaryOf(data, artifactId);
    return summary === null
      ? null
      : { ...summary, authority: { confirmation, hostId } };
  }, [
    artifactId,
    confirmation,
    data,
    fetchStatus,
    hostId,
    isEnabled,
    isError,
    isStale,
  ]);
  const misanswered =
    isEnabled &&
    fetchStatus === "idle" &&
    data !== undefined &&
    data.kind !== "unavailable" &&
    answer === null;
  return { answer, failed: questionFailed || misanswered };
}
