import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import type {
  A2aReviewListResponse,
  A2aReviewReadResponse,
  A2aReviewRefusal,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { A2aReviewQueueDesk } from "@/components/a2a-review/a2a-review-desk";
import { useA2aReviewDesk } from "@/components/a2a-review/use-a2a-review-desk";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useA2aReviewDecideMutation } from "@/hooks/a2a-review/use-a2a-review-decide-mutation";
import { useA2aReviewListQuery } from "@/hooks/a2a-review/use-a2a-review-list-query";
import { useA2aReviewReadQuery } from "@/hooks/a2a-review/use-a2a-review-read-query";
import { useVerifiedSession } from "@/hooks/auth/use-verified-session";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useA2aReviewClient } from "@/hooks/a2a-review/use-a2a-review-client";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import { configurationRoleOf } from "@/components/settings/environment/configuration-source";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { A2aReviewSessionEntry } from "@/lib/a2a-review/a2a-review-desk";
import type { A2aReviewPageAnswer } from "@/lib/a2a-review/a2a-review-desk-state";
import {
  a2aReviewRowIds,
  a2aReviewShortIds,
  a2aReviewTeamLabels,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import {
  addA2aReviewSessionCounts,
  a2aReviewSessionSummary,
  EMPTY_A2A_REVIEW_SESSION_COUNTS,
  type A2aReviewSessionCounts,
} from "@/lib/a2a-review/a2a-review-outcomes";
import {
  a2aReviewMethodsSupported,
  a2aReviewPagesAuthoritative,
  assignA2aReviewPages,
  confirmedA2aReviewRowIds,
  contiguousA2aReviewCursors,
  deriveA2aReviewQueueView,
  FIRST_A2A_REVIEW_PAGES,
  firstA2aReviewRefusal,
  loadedA2aReviewRows,
  sameA2aReviewCursors,
  type A2aReviewQueueView,
} from "@/lib/a2a-review/a2a-review-queue-view";
import {
  a2aReviewBodyState,
  a2aReviewEnvironmentLabels,
  type A2aReviewBodyState,
} from "@/lib/a2a-review/a2a-review-rows";
import { reconcileA2aReviewSelection } from "@/lib/a2a-review/a2a-review-selection";
import { cn } from "@/lib/utils";
import { a2aReviewQueryKeys } from "@/lib/query-keys/a2a-review-keys";
import {
  useA2aReviewQueueStore,
  type A2aReviewQueueTarget,
} from "@/stores/a2a-review/a2a-review-queue-store";

/**
 * The review queue dialog, mounted once for the window. It shows whatever
 * `openA2aReviewQueue` last opened, and remounts for every opening, so
 * nothing selected, typed or read in one carries into the next. An opening
 * ends in the store, synchronously: on close, on the next opening, or once
 * admitted, on any move of its sign-in.
 */
export function A2aReviewQueueDialogHost(): ReactNode {
  const narrow = useIsNarrowWindow();
  return <QueueOpening owner={null} narrow={narrow} />;
}

/** A notification can take over the queue. Resume with fresh reads on close. */
export function InlineReviewQueue({
  environmentId,
}: {
  readonly environmentId: string;
}): ReactNode {
  const [owner] = useState(() => Symbol());
  const occupied = useA2aReviewQueueStore(
    (state) => state.target !== null && state.target.inlineOwner !== owner,
  );
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(true);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    // Settings can share the window with two sidebars or sit inside a sheet.
    const measure = () => setNarrow(node.clientWidth < 720);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (occupied || useA2aReviewQueueStore.getState().target !== null) return;
    useA2aReviewQueueStore
      .getState()
      .open({ environmentId, hostId: null, inlineOwner: owner });
    return () => {
      const state = useA2aReviewQueueStore.getState();
      if (state.target?.inlineOwner === owner) state.close();
    };
  }, [environmentId, occupied, owner]);
  return (
    <div
      ref={ref}
      data-testid="inline-review-queue"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-card/40"
    >
      <QueueOpening owner={owner} narrow={narrow} />
    </div>
  );
}

function QueueOpening({
  owner,
  narrow,
}: {
  readonly owner: symbol | null;
  readonly narrow: boolean;
}): ReactNode {
  const target = useA2aReviewQueueStore((state) => state.target);
  const openingId = useA2aReviewQueueStore((state) => state.openingId);
  const viewerId = useA2aReviewQueueStore((state) => state.viewerId);
  const lifetime = useA2aReviewQueueStore((state) => state.signal);
  return target === null ||
    lifetime === null ||
    (target.inlineOwner ?? null) !== owner ? null : (
    <ReviewQueue
      narrow={narrow}
      key={openingId}
      target={target}
      openingId={openingId}
      viewerId={viewerId}
      lifetime={lifetime}
    />
  );
}

/**
 * Admits the open queue once the window's viewer is verified: the store takes
 * that sign-in's lifetime at this commit, and from then on any move of it
 * closes the queue.
 */
function useA2aReviewAdmission(admitted: boolean): void {
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const verified = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  useLayoutEffect(() => {
    if (admitted || !verified || auth === null) return;
    useA2aReviewQueueStore.getState().admit(auth, viewerId);
  }, [admitted, verified, auth, viewerId]);
}

interface A2aReviewPages {
  /** Each page's query, oldest rows first. */
  readonly queries: ReadonlyArray<HostQueryResult<A2aReviewListResponse>>;
  /** Each page's assignment and answer, for the page "Load more" asked for. */
  readonly answers: readonly A2aReviewPageAnswer[];
  /** Every page starts right after the page before it. */
  readonly contiguous: boolean;
  /** Rows of the leading pages that answered for current assignments. */
  readonly confirmed: ReadonlySet<string>;
  readonly loadMore: () => void;
  readonly reset: () => void;
}

/**
 * The queue's loaded pages. Every page after the first starts right after the
 * page before it as that page last answered for its own assignment, so a
 * refresh never leaves a pending row between pages. Each assignment of a
 * cursor to a page has its own query (`A2aReviewPageAssignment`).
 */
function useA2aReviewPages(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly openingId: number;
  readonly lifetime: AbortSignal;
  readonly enabled: boolean;
}): A2aReviewPages {
  const [pageCount, setPageCount] = useState(1);
  const [assigned, setAssigned] = useState(FIRST_A2A_REVIEW_PAGES);
  const cursors = assigned.pages.map((page) => page.cursor);
  const requests = assigned.pages.map((page) => ({
    afterReviewId: page.cursor,
    cacheKeyIdentity: a2aReviewQueryKeys.pageIdentity(
      args.viewerId,
      args.openingId,
      page.generation,
    ),
  }));
  // The page assignments as last committed: an answer for any other is
  // stale, and its refusal is not this list's.
  const currentPages = useRef<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    currentPages.current = new Set(
      requests.map((request) => request.cacheKeyIdentity),
    );
  });
  const queries = useA2aReviewListQuery({
    client: args.client,
    environmentId: args.environmentId,
    pages: requests,
    lifetime: args.lifetime,
    isCurrentPage: (identity) => currentPages.current.has(identity),
    enabled: args.enabled,
  });
  const next = contiguousA2aReviewCursors(pageCount, queries, cursors);
  const contiguous = sameA2aReviewCursors(next, cursors);
  if (!contiguous) setAssigned(assignA2aReviewPages(assigned, next));
  return {
    queries,
    answers: assigned.pages.map((page, index) => {
      const query = queries[index];
      const data = query.data;
      return {
        generation: page.generation,
        rowIds:
          data?.status === "ok"
            ? data.reviews.map((row) => row.reviewId)
            : null,
        failed: data === undefined && query.error !== null,
      };
    }),
    contiguous,
    confirmed: confirmedA2aReviewRowIds(queries, cursors, next),
    loadMore: () => setPageCount(cursors.length + 1),
    reset: () => setPageCount(1),
  };
}

interface A2aReviewQueueNames {
  /** The person's own environments' labels, by id. */
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly naming: A2aReviewNaming;
  /** The queue's team, by the name the app already has for it. */
  readonly teamLabel: string | null;
  /** This viewer may edit the team's message review in Settings. */
  readonly settingsHint: boolean;
}

/**
 * The names the queue may show, all from what the app already reads for this
 * person: no directory is asked for anything.
 */
function useA2aReviewQueueNames(args: {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly rows: readonly A2aReviewSummary[];
  readonly log: readonly A2aReviewSessionEntry[];
}): A2aReviewQueueNames {
  const list = useEnvironmentListQuery(true);
  const environments = list.data?.environments;
  const session = useVerifiedSession();
  const environmentLabels = a2aReviewEnvironmentLabels(environments);
  // The team's own entry, read as Settings reads it for the editor's page: a
  // failed re-read leaves the role unknown.
  const team = environments?.find(
    (environment) =>
      environment.environmentId === args.environmentId &&
      environment.ownerKind === "organization",
  );
  const role =
    team === undefined || list.isError ? null : configurationRoleOf(team);
  const named = [
    ...args.rows,
    ...args.log.flatMap((entry) =>
      entry.review === undefined ? [] : [entry.review],
    ),
  ];
  return {
    environmentLabels,
    teamLabel: environmentLabels.get(args.environmentId) ?? null,
    settingsHint: session !== null && (role === "admin" || role === "editor"),
    naming: {
      viewerId: args.viewerId,
      teamLabels: a2aReviewTeamLabels(environments),
      shortIds: a2aReviewShortIds([
        ...named.flatMap(a2aReviewRowIds),
        ...args.log.map((entry) => entry.reviewId),
      ]),
    },
  };
}

/** The dialog's title, with the queue's team where the app has its name. */
function QueueHeader(props: { readonly teamLabel: string | null }): ReactNode {
  return (
    <DialogHeader>
      <DialogTitle className="flex items-center gap-2">
        <Inbox aria-hidden="true" className="size-4.5 shrink-0" />
        Messages to review
        {props.teamLabel === null ? null : (
          <span
            className="font-normal text-muted-foreground"
            data-testid="a2a-review-queue-team"
          >
            · {props.teamLabel}
          </span>
        )}
      </DialogTitle>
    </DialogHeader>
  );
}

/**
 * Shared by Settings and notifications: the desk while the queue answers,
 * else the state it is in, with the session's counts once it was refused.
 */
function QueueContent(props: {
  readonly inline: boolean;
  readonly view: A2aReviewQueueView;
  readonly summary: A2aReviewSessionCounts;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly renderDesk: (
    ready: Extract<A2aReviewQueueView, { kind: "ready" }>,
  ) => ReactNode;
}): ReactNode {
  const { view } = props;
  if (view.kind === "ready") {
    const desk = props.renderDesk(view);
    return props.inline ? (
      <div className="flex h-[68dvh] min-h-0 flex-col">{desk}</div>
    ) : (
      desk
    );
  }
  return (
    <QueueStateMessage
      view={view}
      summary={
        view.kind === "refused"
          ? a2aReviewSessionSummary(props.summary, view.reason)
          : null
      }
      retrying={props.refreshing}
      onRetry={props.onRefresh}
    />
  );
}

/** Each read message's state, by review id. */
function bodyStates(
  readIds: readonly string[],
  reads: ReadonlyArray<{
    readonly data: A2aReviewReadResponse | undefined;
    readonly error: unknown;
  }>,
): ReadonlyMap<string, A2aReviewBodyState> {
  return new Map(
    readIds.map((id, index) => [
      id,
      a2aReviewBodyState(id, reads[index].data, reads[index].error !== null),
    ]),
  );
}

/** Copy for each state the queue draws in place of its rows. */
function QueueStateMessage(props: {
  readonly view: Exclude<A2aReviewQueueView, { kind: "ready" }>;
  /** What the person completed before a refusal, as counts; `null` if nothing. */
  readonly summary: string | null;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { view } = props;
  switch (view.kind) {
    case "loading":
      return (
        <div className="flex justify-center px-5 py-6">
          <AgentSpinningDots
            className={undefined}
            testId="a2a-review-queue-loading"
            variant={undefined}
            tone="muted"
          />
        </div>
      );
    case "computer-needed":
      return (
        <div className="px-3 py-4">
          <ComputerNeededState testId="a2a-review-queue-computer-needed" />
        </div>
      );
    case "error":
      return (
        <div
          className="flex flex-col items-start gap-2 px-5 py-6 text-ui-sm"
          data-testid="a2a-review-queue-error"
        >
          <p>Couldn't load the queue.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-busy={props.retrying}
            onClick={props.onRetry}
          >
            {props.retrying ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Try again
          </Button>
        </div>
      );
    case "no-host":
    case "unsupported":
      return (
        <p
          className="px-5 py-6 text-ui-sm"
          data-testid={`a2a-review-queue-${view.kind}`}
        >
          {stateCopy(view)}
        </p>
      );
    case "refused":
      return (
        <div
          className="flex flex-col gap-2 px-5 py-6 text-ui-sm"
          data-testid={`a2a-review-queue-${view.reason}`}
        >
          <p>{stateCopy(view)}</p>
          {props.summary === null ? null : (
            <p
              className="text-muted-foreground"
              data-testid="a2a-review-queue-session-summary"
            >
              {props.summary}
            </p>
          )}
        </div>
      );
  }
}

function stateCopy(
  view: Extract<
    A2aReviewQueueView,
    { kind: "no-host" } | { kind: "unsupported" } | { kind: "refused" }
  >,
): string {
  switch (view.kind) {
    case "no-host":
      return "Your computer isn't connected.";
    case "unsupported":
      return "Update Traycer on this computer to review messages.";
    case "refused":
      return view.reason === "not_admin"
        ? "You're not an admin or editor of this environment."
        : "This computer can’t review messages for you.";
  }
}

function openingView(
  refusal: A2aReviewRefusal["reason"] | null,
  waitingForOwner: boolean,
  viaSignIn: boolean,
  input: Parameters<typeof deriveA2aReviewQueueView>[0],
): A2aReviewQueueView {
  if (refusal !== null) return { kind: "refused", reason: refusal };
  if (waitingForOwner) return { kind: "loading" };
  return deriveA2aReviewQueueView({
    ...input,
    methodsSupported: viaSignIn || input.methodsSupported,
  });
}

function ReviewQueue(props: {
  readonly narrow: boolean;
  readonly target: A2aReviewQueueTarget;
  readonly openingId: number;
  /** The viewer this opening was admitted for; `null` until admitted. */
  readonly viewerId: string | null;
  /** Aborts the moment this opening ends. */
  readonly lifetime: AbortSignal;
}): ReactNode {
  const { environmentId } = props.target;
  const queryClient = useQueryClient();
  const { client, viaSignIn, waitingForOwner } = useA2aReviewClient(
    props.target.hostId,
    props.viewerId,
  );
  const hostId = useRequesterHostId(client);
  useA2aReviewAdmission(props.viewerId !== null);
  const viewerId = props.viewerId ?? "";
  const identity = a2aReviewQueryKeys.identity(viewerId, props.openingId);
  const listSupport = useHostMethodSupport(hostId, "a2aReview.list");
  const readSupport = useHostMethodSupport(hostId, "a2aReview.read");
  const decideSupport = useHostMethodSupport(hostId, "a2aReview.decide");
  const { narrow } = props;
  const inline = props.target.inlineOwner !== undefined;
  // Once any call is refused the queue stops answering for this person until
  // it is opened again: nothing is read, and only counts are kept. A list,
  // read or decide answer latches it in the store as it arrives
  // (`refuseA2aReviewOpening`); an answer seen only while rendering latches
  // it here.
  const latched = useA2aReviewQueueStore((state) => state.refusal);
  const [observed, setObserved] = useState<A2aReviewRefusal["reason"] | null>(
    null,
  );
  const refusal = latched ?? observed;
  const [cleared, setCleared] = useState(false);
  const [sessionCounts, setSessionCounts] = useState(
    EMPTY_A2A_REVIEW_SESSION_COUNTS,
  );
  const reading =
    !waitingForOwner && props.viewerId !== null && refusal === null;

  const list = useA2aReviewPages({
    client,
    environmentId,
    viewerId,
    openingId: props.openingId,
    lifetime: props.lifetime,
    enabled: reading,
  });
  const [firstPage, ...laterPages] = list.queries;
  const loadedRows = loadedA2aReviewRows(list.queries);
  const decide = useA2aReviewDecideMutation(client);
  const desk = useA2aReviewDesk({
    rows: firstPage.data?.status === "ok" ? loadedRows : null,
    authoritative: a2aReviewPagesAuthoritative(list.queries, list.contiguous),
    confirmed: list.confirmed,
    narrow,
    refused: refusal !== null,
    decider: {
      environmentId,
      lifetime: props.lifetime,
      decide: decide.mutateAsync,
      onConfirmed: (results) =>
        setSessionCounts((current) =>
          addA2aReviewSessionCounts(current, results),
        ),
    },
  });
  // Only the messages on screen are read, and only while their rows are this
  // opening's own answers: nothing is read ahead.
  const readIds = reading
    ? reconcileA2aReviewSelection(desk.onScreenIds, loadedRows)
    : [];
  const reads = useA2aReviewReadQuery({
    client,
    environmentId,
    reviewIds: readIds,
    identity,
    lifetime: props.lifetime,
  });
  const readsById = new Map(readIds.map((id, index) => [id, reads[index]]));
  const names = useA2aReviewQueueNames({
    environmentId,
    viewerId,
    rows: loadedRows,
    log: desk.state.log,
  });

  const answers = {
    firstPage,
    laterPages,
    reads: reads.map((read) => read.data),
    decide: decide.data,
  };
  const observedRefusal = firstA2aReviewRefusal(answers);
  if (observed === null && observedRefusal !== null) {
    setObserved(observedRefusal);
  }
  if (refusal !== null && !cleared) {
    setCleared(true);
    desk.reset();
    list.reset();
  }
  // The opening's end, in the store's transition that ends it, cancels every
  // read still out, so no late answer is kept, and drops what it read.
  const { lifetime, openingId } = props;
  useEffect(() => {
    const drop = (): void => {
      const filters = {
        predicate: (query: { readonly queryKey: readonly unknown[] }) =>
          a2aReviewQueryKeys.isOpeningRead(query.queryKey, viewerId, openingId),
      };
      void queryClient.cancelQueries(filters);
      queryClient.removeQueries(filters);
    };
    if (lifetime.aborted) drop();
    else lifetime.addEventListener("abort", drop, { once: true });
    return () => lifetime.removeEventListener("abort", drop);
  }, [lifetime, openingId, queryClient, viewerId]);
  // A refusal drops everything this viewer's queue read for the environment,
  // from every opening: its rows and message bodies leave the cache, and the
  // last decision's answer goes with them.
  const resetDecide = decide.reset;
  useEffect(() => {
    if (refusal === null) return;
    const filters = {
      predicate: (query: { readonly queryKey: readonly unknown[] }) =>
        a2aReviewQueryKeys.isViewerQueueRead(
          query.queryKey,
          environmentId,
          viewerId,
        ),
    };
    void queryClient.cancelQueries(filters);
    queryClient.removeQueries(filters);
    resetDecide();
  }, [refusal, environmentId, viewerId, queryClient, resetDecide]);

  const view = openingView(refusal, waitingForOwner, viaSignIn, {
    ...answers,
    clientBound: client !== null,
    viewerVerified: props.viewerId !== null,
    computerNeeded: firstPage.computerNeeded,
    pagesContiguous: list.contiguous,
    methodsSupported: a2aReviewMethodsSupported([
      listSupport,
      readSupport,
      decideSupport,
    ]),
  });
  if (view.kind === "ready") desk.sync(view, list.answers, list.contiguous);
  const refreshing = list.queries.some((page) => page.isFetching);
  const refresh = (): void => {
    for (const page of list.queries) void page.refetch();
  };

  const content = (
    <QueueContent
      inline={inline}
      view={view}
      summary={sessionCounts}
      refreshing={refreshing}
      onRefresh={refresh}
      renderDesk={(ready) => (
        <A2aReviewQueueDesk
          ready={ready}
          desk={desk}
          naming={names.naming}
          environmentLabels={names.environmentLabels}
          bodies={bodyStates(readIds, reads)}
          onRetryBody={(reviewId) => {
            void readsById.get(reviewId)?.refetch();
          }}
          narrow={narrow}
          canDecide={viaSignIn || decideSupport === true}
          pendingDecision={
            decide.isPending ? decide.variables.request.decision : null
          }
          inline={inline}
          settingsHint={!inline && names.settingsHint}
          refreshing={refreshing}
          onRefresh={refresh}
          onLoadMore={() => {
            desk.dispatch({ type: "earmark", index: list.answers.length });
            list.loadMore();
          }}
        />
      )}
    />
  );
  if (inline) return content;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) useA2aReviewQueueStore.getState().close();
      }}
    >
      <DialogContent
        layout="banded"
        aria-describedby={undefined}
        className={cn(
          "flex w-full min-w-0 flex-col overflow-hidden",
          view.kind === "ready" ? "h-[80dvh] sm:max-w-5xl" : "sm:max-w-2xl",
        )}
        data-testid="a2a-review-queue-dialog"
      >
        <QueueHeader teamLabel={names.teamLabel} />
        {content}
        {view.kind !== "ready" ? <DialogFooter showCloseButton /> : null}
      </DialogContent>
    </Dialog>
  );
}
