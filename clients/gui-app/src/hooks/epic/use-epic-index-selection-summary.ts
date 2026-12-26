import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { epicArtifactKindSchema } from "@traycer/protocol/common/registry";
import type {
  EpicIndexSelection,
  EpicIndexSummarizeSubtreesResponse,
} from "@traycer/protocol/host/epic/index-questions";
import type { HostRpcRegistry } from "@/lib/host";
import type { ArtifactDescendantCounts } from "@/lib/epic-tree-cascade";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
  useEpicIndexQuestion,
} from "./use-epic-index-question";

type SummaryPage = Extract<
  EpicIndexSummarizeSubtreesResponse,
  { kind: "answer" }
>;

export type EpicIndexSummarizedSubtree = SummaryPage["subtrees"][number];

export interface EpicIndexSelectionSummary {
  readonly subtrees: readonly EpicIndexSummarizedSubtree[];
  /** The `include` ids with no live artifact. */
  readonly notLive: readonly string[];
  readonly selectedCount: number;
  readonly descendantsByKind: ArtifactDescendantCounts;
}

export interface EpicIndexSummaryAuthority {
  readonly hostId: string;
  readonly confirmation: string;
}

interface Reading {
  readonly kind: "reading";
  readonly cursor: string | null;
  readonly pages: readonly SummaryPage[];
}

type Progress =
  | Reading
  | { readonly kind: "answer"; readonly summary: EpicIndexSelectionSummary }
  | { readonly kind: "unavailable"; readonly retryOnNewConfirmation: boolean };

const UNAVAILABLE: Progress = {
  kind: "unavailable",
  retryOnNewConfirmation: false,
};

interface Pass {
  readonly selection: EpicIndexSelection;
  readonly confirmation: string | null;
  readonly hostId: string | null;
  readonly generation: number;
  readonly awaitingConfirmation: boolean;
  readonly progress: Progress;
}

type SelectionSummaryResult =
  | {
      readonly kind: "answer";
      readonly authority: EpicIndexSummaryAuthority;
      readonly summary: EpicIndexSelectionSummary;
    }
  | { readonly kind: "pending" | "unavailable" };

function startPass(args: Omit<Pass, "progress">): Pass {
  return { ...args, progress: { kind: "reading", cursor: null, pages: [] } };
}

function complete(
  earlier: readonly SummaryPage[],
  last: SummaryPage,
): Progress {
  const descendantsByKind = { ...last.descendantsByKind };
  for (const page of earlier) {
    for (const kind of epicArtifactKindSchema.options) {
      descendantsByKind[kind] += page.descendantsByKind[kind];
    }
  }
  const subtrees: EpicIndexSummarizedSubtree[] = [];
  const notLive: string[] = [];
  const roots = new Set<string>();
  let selectedCount = 0;
  for (const page of [...earlier, last]) {
    notLive.push(...page.notLive);
    for (const subtree of page.subtrees) {
      if (roots.has(subtree.artifactId)) return UNAVAILABLE;
      roots.add(subtree.artifactId);
      selectedCount += subtree.selected;
      subtrees.push(subtree);
    }
  }
  return {
    kind: "answer",
    summary: { subtrees, notLive, selectedCount, descendantsByKind },
  };
}

function addPage(reading: Reading, page: SummaryPage): Progress {
  const cursor = page.nextCursor;
  if (cursor === null) return complete(reading.pages, page);
  if (reading.pages.some((earlier) => earlier.nextCursor === cursor)) {
    return UNAVAILABLE;
  }
  return { kind: "reading", cursor, pages: [...reading.pages, page] };
}

function advance(
  reading: Reading,
  data: EpicIndexSummarizeSubtreesResponse | undefined,
  isError: boolean,
): Progress | "cursorExpired" | null {
  if (isError) return UNAVAILABLE;
  // The question owns the one recovery ask for a page that is still loading.
  if (
    data === undefined ||
    (data.kind === "unavailable" && data.reason === "loading")
  )
    return null;
  if (data.kind === "cursorExpired" && reading.cursor !== null)
    return "cursorExpired";
  if (data.kind === "answer") return addPage(reading, data);
  return data.kind === "unavailable" && data.reason === "notOpen"
    ? { kind: "unavailable", retryOnNewConfirmation: true }
    : UNAVAILABLE;
}

function resultForPass(
  pass: Pass,
  current: boolean,
  queryUnavailable: boolean,
): SelectionSummaryResult {
  const { confirmation, hostId, progress } = pass;
  if (
    progress.kind === "unavailable" &&
    (current || !progress.retryOnNewConfirmation)
  )
    return { kind: "unavailable" };
  if (!current) return { kind: "pending" };
  if (confirmation !== null && hostId !== null && progress.kind === "answer") {
    return {
      kind: "answer",
      authority: { confirmation, hostId },
      summary: progress.summary,
    };
  }
  return { kind: queryUnavailable ? "unavailable" : "pending" };
}

/**
 * Reads one selection while its confirmation dialog is open, and reads again
 * from the first page when given another. The caller keeps the object stable.
 * Only a completed pass exposes tokens or counts. Each dialog owns its query
 * keys, so discarding an expired cursor cannot evict another reader's answer.
 */
export function useEpicIndexSelectionSummary(args: {
  readonly session: ArtifactIndexSession;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly selection: EpicIndexSelection;
}): {
  readonly result: SelectionSummaryResult;
  readonly refresh: () => void;
} {
  const { session, client, epicId, selection } = args;
  const dialogId = useId();
  const queryClient = useQueryClient();
  const confirmation = useEpicIndexConfirmation(session);
  const hostId = client?.getActiveHostId() ?? null;
  const [pass, setPass] = useState(() =>
    startPass({
      selection,
      confirmation,
      hostId,
      generation: 0,
      awaitingConfirmation: false,
    }),
  );
  const needed = useRef(true);
  const binding = useRef({ session, client });
  const { progress } = pass;
  const current =
    pass.selection === selection &&
    pass.confirmation === confirmation &&
    pass.hostId === hostId;
  const passId = `${dialogId}/${pass.generation}`;
  const reading =
    current && !pass.awaitingConfirmation && progress.kind === "reading"
      ? progress
      : null;
  const passIsCurrent = useCallback(
    () =>
      needed.current &&
      binding.current.session === session &&
      binding.current.client === client &&
      !pass.awaitingConfirmation &&
      epicIndexConfirmationOf(session) === pass.confirmation &&
      client?.getActiveHostId() === pass.hostId,
    [
      client,
      pass.awaitingConfirmation,
      pass.confirmation,
      pass.hostId,
      session,
    ],
  );
  const { data, fetchStatus, isError, isEnabled } = useEpicIndexQuestion({
    session,
    client,
    method: "epic.index.summarizeSubtrees",
    params: { epicId, selection, cursor: reading?.cursor ?? null },
    enabled: reading !== null,
    keepPreviousAnswer: false,
    passId,
    passIsCurrent,
  });
  const discardPages = useCallback(() => {
    queryClient.removeQueries({
      predicate: (query) => query.queryKey.at(-2) === passId,
    });
  }, [passId, queryClient]);
  const refresh = useCallback(() => {
    if (!current || !passIsCurrent()) return;
    discardPages();
    setPass((previous) =>
      previous === pass
        ? startPass({
            selection,
            confirmation,
            hostId,
            generation: pass.generation + 1,
            awaitingConfirmation: false,
          })
        : previous,
    );
  }, [
    confirmation,
    current,
    discardPages,
    hostId,
    pass,
    passIsCurrent,
    selection,
  ]);

  useLayoutEffect(() => {
    needed.current = true;
    binding.current = { session, client };
    return () => {
      needed.current = false;
    };
  }, [session, client]);
  useEffect(
    () => () => {
      // Strict Mode can remount the same observer before the turn ends.
      queueMicrotask(() => {
        if (!needed.current) discardPages();
      });
    },
    [discardPages],
  );

  useEffect(() => {
    const replace = (next: Pass) =>
      setPass((previous) => (previous === pass ? next : previous));
    const restart = (awaitingConfirmation: boolean) => {
      discardPages();
      replace(
        startPass({
          selection,
          confirmation,
          hostId,
          generation: pass.generation + 1,
          awaitingConfirmation,
        }),
      );
    };
    if (progress.kind === "unavailable" && !progress.retryOnNewConfirmation)
      return;
    if (!current) {
      // The requester can point at the new host before the stream reports its
      // new standing. The previous host's confirmation cannot authorize B.
      restart(
        confirmation !== null &&
          confirmation === pass.confirmation &&
          (hostId !== pass.hostId || pass.awaitingConfirmation),
      );
      return;
    }
    if (reading === null || !isEnabled || fetchStatus !== "idle") return;
    if (!passIsCurrent()) return;
    const next = advance(reading, data, isError);
    if (next === null) return;
    if (next === "cursorExpired") {
      restart(false);
      return;
    }
    if (next.kind !== "reading") discardPages();
    replace({ ...pass, progress: next });
  }, [
    confirmation,
    current,
    data,
    discardPages,
    fetchStatus,
    hostId,
    isEnabled,
    isError,
    pass,
    passIsCurrent,
    progress,
    reading,
    selection,
  ]);

  const queryUnavailable =
    fetchStatus === "idle" && data?.kind === "unavailable";
  return { result: resultForPass(pass, current, queryUnavailable), refresh };
}
