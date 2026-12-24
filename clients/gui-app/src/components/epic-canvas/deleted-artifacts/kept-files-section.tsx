import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  KEPT_FILE_PREVIEW_MAX_BYTES,
  type KeptFileEntry,
  type KeptFileRefusal,
  type KeptFilesListResponse,
} from "@traycer/protocol/host/epic/kept-files";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useIndexDeletionsGeneration } from "@/stores/epics/artifact-index/use-index-deletions-generation";
import { keepPreviousDataForSameHost } from "@/hooks/host/keep-previous-data-same-host";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";

/** The same page size the tile asks of the Deleted list. */
const KEPT_FILES_PAGE = 50;
const PREVIEW_LIMIT_COPY = `${KEPT_FILE_PREVIEW_MAX_BYTES / (1024 * 1024)} MB`;

type KeptEntry = Extract<
  KeptFileEntry,
  { status: "kept" | "kept-with-conflict" }
>;

function displayPath(path: string): string {
  return path.split("/").join(" / ");
}

function fileName(path: string): string {
  return path.split("/").at(-1) ?? path;
}

function keptReasonCopy(entry: KeptEntry): string {
  if (entry.size === null)
    return "Nothing was kept: the file stayed where it was";
  switch (entry.reason) {
    case "parent-deleted":
      return "Kept after its folder was deleted";
    case "replaced-during-move":
      return "Kept because it changed while its folder was deleted";
    case "interrupted":
      return "Kept when deleting its folder was interrupted";
  }
}

const REFUSED_COPY = {
  restore: "Couldn't restore this file.",
  remove: "Couldn't remove this file.",
  open: "Couldn't open this copy.",
} as const;

function refusalCopy(
  reason: KeptFileRefusal,
  action: keyof typeof REFUSED_COPY,
): string {
  switch (reason) {
    case "stale":
      return "This file changed. Refresh and try again.";
    case "gone":
      return "This file is no longer kept.";
    case "no-content":
      return "Nothing was kept for this file.";
    case "unresolved":
      return "This file is still being kept. Try again shortly.";
    case "cross-device":
      return "Couldn't restore: the kept copy is on a different disk from the task's folder.";
    case "name-unavailable":
      return "Couldn't restore: no free name for this file.";
    case "platform":
    case "not-held":
    case "refused":
      return REFUSED_COPY[action];
  }
}

/**
 * Files the host kept when a folder deletion reached them. Hidden when the
 * host has none to show or can't keep files at all.
 */
export function KeptFilesSection(props: {
  readonly epicId: string;
  readonly canChange: boolean;
}): ReactNode {
  const hostId = useTabHostId();
  if (!useHostSupportsMethod(hostId, "epic.keptFiles.list")) return null;
  return <KeptFilesList epicId={props.epicId} canChange={props.canChange} />;
}

type KeptListPage = Extract<KeptFilesListResponse, { state: "listed" }>;

const NO_CURSORS: readonly string[] = [];

/**
 * The kept list's pages. A deletion is what keeps files, so they are read
 * again whenever the task's deletions change: on the index lane, each page
 * is read under the generation of deletions the lane has stated, and the
 * previous answer shows until the new one arrives; off it, a change to the
 * projection's deleted set lists them again. Later pages belong to the
 * generation their first page is read in.
 */
function useKeptFilePages(epicId: string) {
  const client = useTabHostClient();
  const queryClient = useQueryClient();
  const { hostId } = useReactiveHostReadiness(client);
  const generation = useIndexDeletionsGeneration();
  const generationKey = generation?.key ?? null;
  const [listed, setListed] = useState<{
    readonly generation: string | null;
    readonly cursors: readonly string[];
  }>({ generation: generationKey, cursors: NO_CURSORS });
  const cursors =
    listed.generation === generationKey ? listed.cursors : NO_CURSORS;
  const first = useHostQuery({
    client,
    method: "epic.keptFiles.list",
    params: { epicId, cursor: null, limit: KEPT_FILES_PAGE },
    cacheKeyIdentity: generation === null ? undefined : [generation.key],
    options: {
      enabled: generation?.stated ?? true,
      placeholderData: keepPreviousDataForSameHost(hostId),
    },
  });
  const pages = useHostQueries({
    client,
    requests: cursors.map((cursor) => ({
      method: "epic.keptFiles.list" as const,
      params: { epicId, cursor, limit: KEPT_FILES_PAGE },
    })),
    cacheKeyIdentity: generation?.key,
    options: null,
  });
  const firstPageOnly = useCallback((): void => {
    setListed({ generation: generationKey, cursors: NO_CURSORS });
  }, [generationKey]);
  // A read of this task's list still in flight is discarded first: one
  // pending with nothing cached would otherwise be reused, and its answer,
  // read before the change, shown.
  const relist = useCallback((): void => {
    firstPageOnly();
    const method = "epic.keptFiles.list";
    const filters = {
      queryKey: hostQueryKeys.methodScope(hostId, method),
      predicate: (query: { readonly queryKey: readonly unknown[] }) =>
        hostQueryKeys.matchesTaskMethodOnAnyHost(
          query.queryKey,
          method,
          epicId,
        ),
    };
    void queryClient.cancelQueries(filters);
    void queryClient.invalidateQueries(filters);
  }, [firstPageOnly, queryClient, hostId, epicId]);
  // Not read on the lane, where nothing is seen: the generation keys the
  // pages there, entering the lane included.
  const session = useArtifactIndexSession();
  const deletedArtifacts = useEpicStore((state) =>
    session === null ? state.deletedArtifacts : null,
  );
  const seenDeletions = useRef(deletedArtifacts);
  useEffect(() => {
    const previous = seenDeletions.current;
    seenDeletions.current = deletedArtifacts;
    if (previous === seenDeletions.current || seenDeletions.current === null)
      return;
    relist();
  }, [deletedArtifacts, relist]);
  const loadMore = (cursor: string): void =>
    setListed((prior) => {
      const kept =
        prior.generation === generationKey ? prior.cursors : NO_CURSORS;
      return {
        generation: generationKey,
        cursors: kept.includes(cursor) ? kept : [...kept, cursor],
      };
    });
  return {
    client,
    hostId,
    first,
    pages,
    relist,
    loadMore,
    firstPageOnly,
  };
}

/** What the section shows from the pages it has, or null to show nothing. */
function keptListView(
  first: KeptFilesListResponse | undefined,
  firstFailed: boolean,
  later: readonly (KeptFilesListResponse | undefined)[],
  landed: string | null,
): {
  readonly entries: readonly KeptFileEntry[];
  readonly incomplete: boolean;
  readonly notHeld: boolean;
  readonly nextCursor: string | null;
} | null {
  if (first === undefined && !firstFailed) return null;
  if (first?.state === "unavailable" && first.reason === "platform")
    return null;
  const listed = [first, ...later].filter(
    (page): page is KeptListPage => page?.state === "listed",
  );
  const view = {
    entries: listed.flatMap((page) => page.entries),
    incomplete: listed.some((page) => page.incomplete !== null),
    notHeld: first?.state === "unavailable",
    nextCursor: listed.at(-1)?.nextCursor ?? null,
  };
  const empty =
    !firstFailed &&
    !view.notHeld &&
    view.entries.length === 0 &&
    !view.incomplete &&
    landed === null;
  return empty ? null : view;
}

function KeptFilesList(props: {
  readonly epicId: string;
  readonly canChange: boolean;
}): ReactNode {
  const { epicId } = props;
  const { client, hostId, first, pages, relist, loadMore, firstPageOnly } =
    useKeptFilePages(epicId);
  const [landed, setLanded] = useState<string | null>(null);
  const [refusals, setRefusals] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const [previewing, setPreviewing] = useState<KeptEntry | null>(null);
  const [removing, setRemoving] = useState<KeptEntry | null>(null);
  const refuse = (keptId: string, copy: string | null): void =>
    setRefusals((prior) => {
      const next = new Map(prior);
      if (copy === null) next.delete(keptId);
      else next.set(keptId, copy);
      return next;
    });
  const restore = useHostScopedMutationForClient(client, {
    method: "epic.keptFiles.restore",
    mutationKey: [...epicMutationKeys.restoreKeptFile(), hostId, epicId],
    errorMessage: "Couldn't restore this file",
    invalidateMethods: ["epic.keptFiles.list"],
    onSuccess: (result, variables) => {
      if (result.status === "not-restored") {
        refuse(variables.keptId, refusalCopy(result.reason, "restore"));
        return;
      }
      setLanded(result.path);
      firstPageOnly();
    },
  });
  const remove = useHostScopedMutationForClient(client, {
    method: "epic.keptFiles.remove",
    mutationKey: [...epicMutationKeys.removeKeptFile(), hostId, epicId],
    errorMessage: "Couldn't remove this file",
    invalidateMethods: ["epic.keptFiles.list"],
    onSuccess: (result, variables) => {
      setRemoving(null);
      if (result.status === "not-removed") {
        refuse(variables.keptId, refusalCopy(result.reason, "remove"));
        return;
      }
      firstPageOnly();
    },
  });
  const view = keptListView(
    first.data,
    first.isError,
    pages.map((page) => page.data),
    landed,
  );
  if (view === null) return null;
  const pendingRestore = restore.isPending ? restore.variables.keptId : null;
  return (
    <section aria-label="Kept files" className="mt-6 space-y-3">
      <div>
        <h2 className="font-semibold">Kept files</h2>
        <p className="text-ui-sm text-muted-foreground">
          Files that may have changed when their parent was deleted. They stay
          until you remove them.
        </p>
      </div>
      {landed !== null ? (
        <p role="status" className="text-ui-sm">
          Restored to {displayPath(landed)}
        </p>
      ) : null}
      <KeptFilesNotes
        failed={first.isError}
        notHeld={view.notHeld}
        incomplete={view.incomplete}
        fetching={first.isFetching}
        onRelist={relist}
      />
      <ul className="space-y-2">
        {view.entries.map((entry) => (
          <li key={entry.keptId} className="rounded-lg border p-4">
            {entry.status === "unresolved" ? (
              <p className="text-muted-foreground">Still being kept…</p>
            ) : (
              <KeptFileRow
                entry={entry}
                canChange={props.canChange}
                restoring={pendingRestore === entry.keptId}
                refusal={refusals.get(entry.keptId) ?? null}
                onOpen={() => setPreviewing(entry)}
                onRestore={() => {
                  refuse(entry.keptId, null);
                  restore.mutate({ epicId, keptId: entry.keptId });
                }}
                onRemove={() => {
                  refuse(entry.keptId, null);
                  if (entry.size === null)
                    remove.mutate({ epicId, keptId: entry.keptId });
                  else setRemoving(entry);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <KeptFilesMore
        // A later page the host can't serve now gets the same Retry as a failed one.
        failedPage={
          pages.find(
            (page) => page.isError || page.data?.state === "unavailable",
          ) ?? null
        }
        loading={pages.some((page) => page.isFetching)}
        firstPageSettled={
          !first.isPlaceholderData && !first.isFetching && !first.isError
        }
        nextCursor={view.nextCursor}
        onLoadMore={loadMore}
      />
      {previewing !== null ? (
        <KeptFileCopyDialog
          epicId={epicId}
          entry={previewing}
          onClose={() => setPreviewing(null)}
          onRelist={relist}
        />
      ) : null}
      <ConfirmDestructiveDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title="Remove this kept file?"
        description={`The kept copy of ${removing === null ? "" : displayPath(removing.path)} will be permanently removed.`}
        cascadeSummary={null}
        actionLabel="Remove for good"
        isPending={remove.isPending}
        blockedReason={null}
        onConfirm={() => {
          if (removing === null) return;
          remove.mutate({ epicId, keptId: removing.keptId });
        }}
      />
    </section>
  );
}

/** Why the list can't be trusted to be whole, with the way to ask again. */
function KeptFilesNotes(props: {
  readonly failed: boolean;
  readonly notHeld: boolean;
  readonly incomplete: boolean;
  readonly fetching: boolean;
  readonly onRelist: () => void;
}): ReactNode {
  if (props.failed || props.notHeld)
    return (
      <div>
        <p className="text-muted-foreground">
          {props.notHeld
            ? "Kept files can't be checked right now."
            : "Couldn't load kept files."}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={props.fetching}
          onClick={props.onRelist}
        >
          Retry
        </Button>
      </div>
    );
  if (!props.incomplete) return null;
  return (
    <div>
      <p className="text-ui-sm text-muted-foreground">
        This list may be missing files that changed while it loaded.
      </p>
      <Button
        variant="outline"
        size="sm"
        disabled={props.fetching}
        onClick={props.onRelist}
      >
        Refresh
      </Button>
    </div>
  );
}

function KeptFilesMore(props: {
  readonly failedPage: {
    readonly isFetching: boolean;
    refetch(): unknown;
  } | null;
  readonly loading: boolean;
  /**
   * The first page shown is its generation's own, and read: a later page
   * continues the first page it was read after, so none starts from one
   * being read again, or one that failed to be.
   */
  readonly firstPageSettled: boolean;
  readonly nextCursor: string | null;
  readonly onLoadMore: (cursor: string) => void;
}): ReactNode {
  const { failedPage, nextCursor } = props;
  if (failedPage !== null)
    return (
      <div>
        <p className="text-muted-foreground">Couldn't load more kept files.</p>
        <Button
          variant="outline"
          size="sm"
          disabled={failedPage.isFetching}
          onClick={() => {
            void failedPage.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (nextCursor === null) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={props.loading || !props.firstPageSettled}
      onClick={() => props.onLoadMore(nextCursor)}
    >
      {props.loading ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Load more
    </Button>
  );
}

function KeptFileRow(props: {
  readonly entry: KeptEntry;
  readonly canChange: boolean;
  readonly restoring: boolean;
  readonly refusal: string | null;
  readonly onOpen: () => void;
  readonly onRestore: () => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { entry } = props;
  const name = fileName(entry.path);
  const hasBytes = entry.size !== null;
  return (
    <div className="space-y-2">
      <div className="min-w-0">
        <p className="truncate font-medium">{name}</p>
        <p className="truncate text-ui-xs text-muted-foreground">
          {displayPath(entry.path)}
        </p>
        <p className="text-ui-xs text-muted-foreground">
          {keptReasonCopy(entry)}
        </p>
      </div>
      {props.refusal !== null ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {props.refusal}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {hasBytes ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Open copy of ${name}`}
            onClick={props.onOpen}
          >
            Open copy
          </Button>
        ) : null}
        {hasBytes ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Restore ${name}`}
            disabled={!props.canChange || props.restoring}
            onClick={props.onRestore}
          >
            {props.restoring ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Restore
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          aria-label={hasBytes ? `Remove ${name} for good` : `Dismiss ${name}`}
          disabled={!props.canChange}
          onClick={props.onRemove}
        >
          {hasBytes ? "Remove for good…" : "Dismiss"}
        </Button>
      </div>
    </div>
  );
}

function KeptFileCopyDialog(props: {
  readonly epicId: string;
  readonly entry: KeptEntry;
  readonly onClose: () => void;
  /** Lists again, so the row names the file as it is now. */
  readonly onRelist: () => void;
}): ReactNode {
  const client = useTabHostClient();
  const copy = useHostQuery({
    client,
    method: "epic.keptFiles.read",
    params: { epicId: props.epicId, keptId: props.entry.keptId },
    cacheKeyIdentity: undefined,
    options: { enabled: true },
  });
  const data = copy.data;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="grid max-h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,48rem)] max-w-[min(92vw,48rem,var(--safe-area-width))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
        <DialogHeader>
          <DialogTitle>{fileName(props.entry.path)}</DialogTitle>
          <DialogDescription>
            Read-only copy · {displayPath(props.entry.path)}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto">
          {copy.isLoading ? (
            <p className="text-muted-foreground">Loading copy…</p>
          ) : null}
          {copy.isError ? (
            <div>
              <p className="text-muted-foreground">Couldn't open this copy.</p>
              <Button
                variant="outline"
                size="sm"
                disabled={copy.isFetching}
                onClick={() => {
                  void copy.refetch();
                }}
              >
                Retry
              </Button>
            </div>
          ) : null}
          {data?.kind === "text" ? (
            <>
              {data.truncated ? (
                <p className="mb-2 text-ui-sm text-muted-foreground">
                  Showing the start of this file: the first {PREVIEW_LIMIT_COPY}
                  .
                </p>
              ) : null}
              <pre className="font-mono text-ui-sm break-words whitespace-pre-wrap">
                {data.text}
              </pre>
            </>
          ) : null}
          {data?.kind === "binary" ? (
            <p className="text-muted-foreground">
              This file can't be previewed.
            </p>
          ) : null}
          {data?.kind === "unavailable" ? (
            <div>
              <p className="text-muted-foreground">
                {refusalCopy(data.reason, "open")}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  props.onClose();
                  props.onRelist();
                }}
              >
                Refresh list
              </Button>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
