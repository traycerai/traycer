import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { estimatedHeapBytes } from "@/stores/replica-memory/retained-value-size";
import type { ArtifactIndexMemory } from "./artifact-index-memory";
import { withReplyTime, type ReplyTime } from "@/lib/windowing/read-ahead";
import {
  epicIndexReadAnswersRequest,
  type EpicArtifactIndexNotice,
  type EpicIndexReadRequest,
  EPIC_INDEX_READ_PREPARATION_WAIT_MS,
  type EpicIndexReadResponse,
  type EpicIndexReadResult,
} from "@traycer/protocol/host/epic/index-read";
import {
  EPIC_INDEX_MAX_IDS,
  EPIC_INDEX_QUESTION_TARGET_BYTES,
} from "@traycer/protocol/host/epic/index-shapes";
import { canonicalIndexLevelKey } from "./artifact-index-store";
import { mergeArtifactPageDemands } from "./artifact-index-page-plan";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  applyArtifactPageNotice,
  applyArtifactPageRead,
  type ArtifactPageReadDeletionRanks,
  artifactPageIdIsReusable,
  artifactPagePointIsReusable,
  artifactPageReadIsCoherent,
  artifactPageRevealIsReusable,
  artifactPageWindowIsReusable,
  artifactPageWirePointKey,
  coversRevision,
  emptyArtifactPageCache,
  measureArtifactPages,
  joinArtifactPageRevisions,
  releaseArtifactPageDemand,
  sameArtifactPageRevision,
  sameReveal,
  shedArtifactPages,
  type ArtifactPageCache,
  type ArtifactPageDemand,
  type ArtifactPageRevision,
  type ArtifactPageWindow,
} from "./artifact-page-cache";

const MAX_CACHED_ROWS = 12_800;
const INITIAL_READ_RETRY_MS = 1_000;
const MAX_READ_RETRY_MS = 30_000;
/** The computer's notice count limit, EPIC_INDEX_SQLITE_BUILD_UNIT_ROWS. */
const MAX_NOTICE_DELETION_IDS = 256;
const NO_DEMAND: ArtifactPageDemand = { windows: [], ids: [] };
const utf8 = new TextEncoder();

export interface ArtifactPageScope {
  readonly serial: number;
  readonly authorityEpoch: string;
  readonly current: () => boolean;
}

export interface ArtifactPageState {
  readonly scope: ArtifactPageScope | null;
  readonly deletions: number;
  readonly status:
    | "detached"
    | "loading"
    | "ready"
    | "retrying"
    | "unavailable";
  readonly cache: ArtifactPageCache;
  readonly replyTime: ReplyTime | null;
  readonly landingReadExhausted: boolean;
}

export interface ArtifactPageSource {
  readonly hostId?: string;
  readonly authorityEpoch: string;
  readonly current: () => boolean;
  readonly read: (
    request: EpicIndexReadRequest,
    signal: AbortSignal,
  ) => Promise<EpicIndexReadResult>;
}

export interface ArtifactPageAttachment {
  /** Withdraws reads for this attachment while leaving its drawing in place. */
  hold(): void;
  notice(frame: EpicArtifactIndexNotice): void;
  close(): void;
}

interface PageCacheChange {
  readonly cache: ArtifactPageCache;
  readonly next: ArtifactPageCache;
}

interface ReadDeletions {
  readonly ids: Map<string, number>;
  readonly ranks: ArtifactPageReadDeletionRanks;
  bytes: number;
  newest: ArtifactPageRevision | null;
  readonly request: EpicIndexReadRequest;
  readonly abort: AbortController;
}

type PageReadOutcome = "accepted" | "retry" | "refused";

export interface ArtifactPageViewportDemand extends ArtifactPageDemand {
  readonly withoutReadAhead?: ArtifactPageDemand["windows"];
}

interface CloudReadSize {
  refusedWindows: readonly ArtifactPageWindow[] | null;
  blocked: boolean;
  idBatchSize: number;
}

function windowsOverlap(a: ArtifactPageWindow, b: ArtifactPageWindow): boolean {
  if (canonicalIndexLevelKey(a) !== canonicalIndexLevelKey(b)) return false;
  if (a.limit === 0 || b.limit === 0) return false;
  return a.offset < b.offset + b.limit && b.offset < a.offset + a.limit;
}

interface ActiveReadSource {
  readonly size: CloudReadSize | null;
  readonly source: ArtifactPageSource;
  readonly abort: AbortController;
  pending: boolean;
  forceRead: boolean;
  scheduled: boolean;
  reading: ReadDeletions | null;
  retryTimer: number | null;
  retryDelay: number;
  readFailures: number;
  explicitRefreshGeneration: number;
  revealNext: boolean;
  revealWithView: boolean;
  overflowedAt: ArtifactPageRevision | null;
}

export interface ArtifactPageSession {
  readonly store: Pick<
    StoreApi<ArtifactPageState>,
    "getState" | "getInitialState" | "subscribe"
  >;
  attach(source: ArtifactPageSource): ArtifactPageAttachment;
  setDemand(plan: ArtifactPageDemand): void;
  setViewportDemand(
    owner: symbol,
    plan: ArtifactPageViewportDemand | null,
  ): void;
  setReadDemand(owner: symbol, window: ArtifactPageWindow | null): void;
  refresh(): void;
  retryMissing(): void;
  memory(): ArtifactIndexMemory;
  shedCache(bytes: number): number;
}

function answeredRefreshGeneration(
  cache: ArtifactPageCache,
  revision: ArtifactPageRevision,
  startedGeneration: number,
  explicitRefreshGeneration: number,
): number {
  // A single answer can cover all notices received while it was in flight.
  // An explicit refresh still requires a read begun after that refresh.
  return cache.noticedRevision !== null &&
    coversRevision(revision, cache.noticedRevision) &&
    startedGeneration >= explicitRefreshGeneration
    ? cache.refreshGeneration
    : startedGeneration;
}

function windowReadStalled(
  before: ArtifactPageCache,
  after: ArtifactPageCache,
  input: EpicIndexReadRequest,
  response: EpicIndexReadResponse,
): boolean {
  let shortWindow = false;
  for (const [
    index,
    { position, sort, offset, limit },
  ] of input.windows.entries()) {
    const { rows, total } = response.windows[index];
    if (
      rows.length > 0 &&
      !artifactPageWindowIsReusable(before, {
        position,
        sort,
        offset,
        limit: rows.length,
      })
    )
      return false;

    const expected = Math.max(0, Math.min(limit, total - offset));
    if (
      rows.length < expected &&
      !artifactPageWindowIsReusable(after, { position, sort, offset, limit })
    )
      shortWindow = true;
  }
  return shortWindow;
}

function oldestLookupFirst(
  cache: ArtifactPageCache,
  a: string,
  b: string,
): number {
  const first = cache.ids.get(a);
  const second = cache.ids.get(b);
  if (first === undefined) return second === undefined ? 0 : -1;
  if (second === undefined) return 1;
  return (
    first.revision.published - second.revision.published ||
    first.revision.edits - second.revision.edits ||
    first.refreshGeneration - second.refreshGeneration
  );
}

function plannedRead(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  force: boolean,
  idBatchSize: number,
): ArtifactPageDemand {
  const reveal =
    force || !artifactPageRevealIsReusable(cache) ? demand.reveal : undefined;
  const assigned = new Set<string>();
  const windows = demand.windows
    .filter((window) => force || !artifactPageWindowIsReusable(cache, window))
    .map(({ points, ...window }) => {
      const required = points?.filter((point) => {
        if (!force && artifactPagePointIsReusable(cache, window, point))
          return false;
        const key = artifactPageWirePointKey(window, point);
        if (assigned.has(key)) return false;
        assigned.add(key);
        return true;
      });
      return required?.length ? { ...window, points: required } : window;
    });
  const ids = demand.ids.filter(
    (id) =>
      force ||
      reveal?.artifactId === id ||
      !artifactPageIdIsReusable(cache, id),
  );
  // When each publication makes every ID due, the first batch must yield
  // to unanswered and older IDs. An active reveal still owns the first slot.
  if (idBatchSize < EPIC_INDEX_MAX_IDS && ids.length > idBatchSize)
    ids.sort(
      (a, b) =>
        Number(reveal?.artifactId === b) - Number(reveal?.artifactId === a) ||
        oldestLookupFirst(cache, a, b),
    );
  return {
    windows,
    ids: ids.slice(0, idBatchSize),
    ...(reveal === undefined ? {} : { reveal }),
  };
}

/** Records only the named IDs that can arrive ahead of this one reply. */
function overflowsRead(
  read: ReadDeletions,
  frame: EpicArtifactIndexNotice,
): boolean {
  if (frame.deletionsOverflowed) return true;
  if (frame.deletedIds.length === 0) return false;
  read.newest = joinArtifactPageRevisions(read.newest, frame.revision);
  for (const id of frame.deletedIds) {
    const previous = read.ids.get(id);
    if (previous === undefined) {
      const bytes = utf8.encode(JSON.stringify(id)).length + 1;
      if (
        read.ids.size === MAX_NOTICE_DELETION_IDS ||
        read.bytes + bytes > EPIC_INDEX_QUESTION_TARGET_BYTES
      )
        return true;
      read.bytes += bytes;
    }
    read.ids.set(id, Math.max(previous ?? 0, frame.revision.published));
  }
  return false;
}

function recordNotice(
  scope: ActiveReadSource,
  frame: EpicArtifactIndexNotice,
): EpicArtifactIndexNotice {
  const read = scope.reading;
  if (!(read === null ? frame.deletionsOverflowed : overflowsRead(read, frame)))
    return frame;
  const revision = joinArtifactPageRevisions(
    read?.newest ?? null,
    frame.revision,
  );
  scope.overflowedAt = joinArtifactPageRevisions(scope.overflowedAt, revision);
  if (read !== null) {
    read.ids.clear();
    read.ranks.clear();
    read.newest = null;
    read.bytes = 0;
  }
  return { ...frame, deletionsOverflowed: true };
}

/** Owns one currently attached source for a task. The caller plans the viewport. */
export function createArtifactPageSession(
  epicId: string,
  cacheLimit: number | undefined,
): ArtifactPageSession {
  const maxCachedRows = cacheLimit ?? MAX_CACHED_ROWS;
  const store = createStore<ArtifactPageState>()(() => ({
    status: "detached",
    scope: null,
    deletions: 0,
    cache: emptyArtifactPageCache(),
    replyTime: null,
    landingReadExhausted: false,
  }));
  let active: ActiveReadSource | null = null;
  let attachmentSerial = 0;
  let demand = NO_DEMAND;
  let sharedDemand = NO_DEMAND;
  const viewports = new Map<symbol, ArtifactPageViewportDemand>();
  const readWindows = new Map<symbol, ArtifactPageWindow>();
  let demandKey = JSON.stringify(NO_DEMAND);
  const bytesByValue = new WeakMap<object, number>();

  function isCurrent(scope: ActiveReadSource): boolean {
    return (
      scope === active && !scope.abort.signal.aborted && scope.source.current()
    );
  }

  function schedule(scope: ActiveReadSource): void {
    if (
      !isCurrent(scope) ||
      scope.scheduled ||
      scope.reading !== null ||
      !scope.pending
    )
      return;
    scope.scheduled = true;
    queueMicrotask(() => {
      scope.scheduled = false;
      void read(scope);
    });
  }

  function cancelRetry(scope: ActiveReadSource): void {
    if (scope.retryTimer === null) return;
    window.clearTimeout(scope.retryTimer);
    scope.retryTimer = null;
  }

  function endAttachment(scope: ActiveReadSource): void {
    cancelRetry(scope);
    scope.abort.abort();
  }

  function request(scope: ActiveReadSource, force: boolean): void {
    cancelRetry(scope);
    scope.pending = true;
    scope.forceRead ||= force;
    schedule(scope);
  }

  function requestAfterNotice(scope: ActiveReadSource): void {
    const size = scope.size;
    if (size?.blocked !== true) {
      request(scope, false);
    } else if (scope.retryTimer === null) {
      scope.retryTimer = window.setTimeout(() => {
        if (!isCurrent(scope)) return;
        size.blocked = false;
        request(scope, false);
        publish(store.getState().cache, undefined, undefined);
      }, INITIAL_READ_RETRY_MS);
    }
  }

  function hasMissingData(cache: ArtifactPageCache): boolean {
    const missing = plannedRead(cache, demand, false, EPIC_INDEX_MAX_IDS);
    return missing.windows.length > 0 || missing.ids.length > 0;
  }

  function publish(
    cache: ArtifactPageCache,
    replyTime: ReplyTime | null | undefined,
    standing:
      | Partial<
          Pick<
            ArtifactPageState,
            "scope" | "deletions" | "landingReadExhausted"
          >
        >
      | undefined,
  ): void {
    let status: ArtifactPageState["status"] = "ready";
    if (active?.size?.blocked === true) status = "unavailable";
    else if (hasMissingData(cache)) status = "loading";
    store.setState({
      ...standing,
      cache,
      replyTime:
        replyTime === undefined ? store.getState().replyTime : replyTime,
      status,
    });
  }

  function nextRead(
    scope: ActiveReadSource,
    cache: ArtifactPageCache,
    force: boolean,
  ): ArtifactPageDemand {
    const size = scope.size;
    const idBatchSize = size?.idBatchSize ?? EPIC_INDEX_MAX_IDS;
    const needed = plannedRead(
      cache,
      demand,
      force && hasMissingData(cache),
      idBatchSize,
    );
    const { reveal, ...ordinary } = needed;
    if (reveal === undefined) return ordinary;
    if (scope.revealWithView || (force && cache.revision !== null))
      return plannedRead(cache, demand, true, idBatchSize);
    if (cache.reveal !== null && ordinary.windows.length > 0) return needed;
    if (
      scope.revealNext ||
      (ordinary.windows.length === 0 &&
        ordinary.ids.every(
          (id) =>
            id === reveal.artifactId || artifactPageIdIsReusable(cache, id),
        ))
    )
      return { windows: [], ids: [reveal.artifactId], reveal };
    return ordinary;
  }

  function prepareRead(scope: ActiveReadSource) {
    const { cache } = store.getState();
    if (scope.size?.blocked === true) return null;
    const planned = nextRead(scope, cache, scope.forceRead);
    if (planned.windows.length === 0 && planned.ids.length === 0) return null;
    return {
      planned,
      noticedRevision: cache.noticedRevision,
      refreshGeneration: cache.refreshGeneration,
      extendsWindow:
        cache.revision !== null &&
        planned.windows.some((window) => {
          const level = cache.levels.get(canonicalIndexLevelKey(window));
          return (
            window.limit > 0 &&
            !level?.pages.some((page) => {
              const end = Math.min(level.total, window.offset + window.limit);
              return (
                page.offset <= window.offset &&
                page.offset + page.rows.length >= end
              );
            })
          );
        }),
    };
  }

  function refreshBeforeLookup(
    scope: ActiveReadSource,
    input: EpicIndexReadRequest,
    revision: ArtifactPageRevision,
    drawnRevision: ArtifactPageRevision | null,
  ): boolean {
    if (
      input.windows.length > 0 ||
      sameArtifactPageRevision(revision, drawnRevision)
    )
      return false;
    if (input.reveal === undefined) return false;
    const batchSize = scope.size?.idBatchSize ?? EPIC_INDEX_MAX_IDS;
    const heldIdsFitTogether =
      batchSize === EPIC_INDEX_MAX_IDS || demand.ids.length <= batchSize;
    if (
      demand.windows.length === 0 &&
      (!heldIdsFitTogether || demand.ids.every((id) => input.ids.includes(id)))
    )
      return false;
    // The view and reveal advance together when they fit in one answer.
    scope.revealWithView = true;
    request(scope, false);
    return true;
  }

  function accept(
    scope: ActiveReadSource,
    input: EpicIndexReadRequest,
    response: EpicIndexReadResponse,
    flight: {
      readonly noticedRevision: ArtifactPageRevision | null;
      readonly refreshGeneration: number;
      readonly deletions: ReadDeletions;
      readonly replyTime: ReplyTime | null;
    },
  ): PageReadOutcome {
    if (
      response.authorityEpoch !== scope.source.authorityEpoch ||
      !epicIndexReadAnswersRequest(input, response)
    )
      return "refused";
    const { cache } = store.getState();
    const revision = response.revision;
    if (
      !coversRevision(revision, cache.revision) ||
      !coversRevision(revision, flight.noticedRevision) ||
      !coversRevision(revision, scope.overflowedAt)
    )
      return "retry";

    if (refreshBeforeLookup(scope, input, revision, cache.revision))
      return "accepted";
    const deleted = new Set<string>();
    for (const [id, published] of flight.deletions.ids)
      if (published > revision.published) deleted.add(id);
    const next = applyArtifactPageRead(cache, response, {
      demand,
      maxCachedRows,
      alreadyCompacted: flight.deletions.ranks,
      deleted,
      started: input,
      // References may change separately from the revision of rows and points.
      idRefreshGeneration: flight.refreshGeneration,
      refreshGeneration: answeredRefreshGeneration(
        cache,
        revision,
        flight.refreshGeneration,
        scope.explicitRefreshGeneration,
      ),
    });
    const change = { cache, next };
    if (next === cache || !keepCoherent(scope, change, input, revision))
      return "accepted";
    return publishRead(scope, change, {
      input,
      response,
      replyTime: flight.replyTime,
    });
  }

  function keepCoherent(
    scope: ActiveReadSource,
    { cache, next }: PageCacheChange,
    input: EpicIndexReadRequest,
    revision: ArtifactPageRevision,
  ): boolean {
    if (sameArtifactPageRevision(revision, cache.revision)) return true;
    if (
      artifactPageReadIsCoherent(cache, next, demand, {
        revision,
        windows: input.windows,
        idBatchSize: scope.size?.idBatchSize ?? EPIC_INDEX_MAX_IDS,
      })
    )
      return true;
    scope.revealNext = false;
    scope.revealWithView = input.reveal !== undefined;
    request(scope, true);
    return false;
  }

  function publishRead(
    scope: ActiveReadSource,
    { cache, next }: PageCacheChange,
    {
      input,
      response,
      replyTime,
    }: {
      readonly input: EpicIndexReadRequest;
      readonly response: EpicIndexReadResponse;
      readonly replyTime: ReplyTime | null;
    },
  ): PageReadOutcome {
    // Once a viewport has drawn, grant its reveal the next read even
    // if another notice has meanwhile made the viewport due for refresh.
    const drawn = { ...next, noticedRevision: null };
    scope.revealNext =
      input.reveal === undefined &&
      demand.reveal !== undefined &&
      demand.windows.every((window) =>
        artifactPageWindowIsReusable(drawn, window),
      );
    scope.revealWithView = false;
    if (windowReadStalled(cache, next, input, response)) {
      // Preserve the partial drawing while the usual retry delay runs.
      // A notice already queued during this read can still ask immediately.
      publish(next, replyTime, undefined);
      return "retry";
    }
    scope.reading = null;
    if (hasMissingData(next)) request(scope, false);
    else schedule(scope);
    publish(next, replyTime, { landingReadExhausted: false });
    return "accepted";
  }

  function handleFailedRead(
    scope: ActiveReadSource,
    dispatchedFor: string,
    outcome: Exclude<PageReadOutcome, "accepted">,
  ): void {
    if (!isCurrent(scope) || !hasMissingData(store.getState().cache)) return;
    if (outcome === "retry") {
      scope.readFailures += 1;
      // A notice can trigger the next read immediately. It does not extend
      // how long automatic placement waits for a failing index.
      if (scope.readFailures === 2)
        store.setState({ landingReadExhausted: true });
    }
    if (dispatchedFor !== demandKey || scope.pending) return;
    if (outcome === "refused") {
      store.setState({ status: "unavailable" });
      return;
    }
    scope.retryTimer = window.setTimeout(() => {
      scope.retryTimer = null;
      if (isCurrent(scope) && hasMissingData(store.getState().cache))
        request(scope, false);
    }, scope.retryDelay);
    scope.retryDelay = Math.min(MAX_READ_RETRY_MS, scope.retryDelay * 2);
    store.setState({ status: "retrying" });
  }

  function readError(
    scope: ActiveReadSource,
    flight: ReadDeletions,
    dispatchedFor: string,
    error: unknown,
  ): PageReadOutcome {
    const size = scope.size;
    if (
      size === null ||
      !isCurrent(scope) ||
      scope.reading !== flight ||
      !(error instanceof HostRpcError) ||
      error.code !== "MESSAGE_TOO_LARGE"
    )
      return lastingHostRefusal(error) === null ? "retry" : "refused";
    const input = flight.request;
    const next = nextRead(scope, store.getState().cache, scope.forceRead);
    if (
      dispatchedFor === demandKey ||
      (JSON.stringify(next.windows) === JSON.stringify(input.windows) &&
        JSON.stringify(next.ids) === JSON.stringify(input.ids) &&
        sameReveal(next.reveal, input.reveal))
    )
      reduceRead(scope, size, input);
    return "accepted";
  }

  async function read(scope: ActiveReadSource): Promise<void> {
    if (!isCurrent(scope) || !scope.pending) return;
    const flight = prepareRead(scope);
    scope.pending = false;
    scope.forceRead = false;
    if (flight === null) return;
    if (flight.planned.reveal !== undefined) scope.revealNext = false;

    const input: EpicIndexReadRequest = {
      epicId,
      authorityEpoch: scope.source.authorityEpoch,
      ...flight.planned,
    };
    const dispatchedFor = demandKey;
    const deletions: ReadDeletions = {
      ids: new Map(),
      ranks: new Map(),
      bytes: 0,
      newest: null,
      request: input,
      abort: new AbortController(),
    };
    const signal = AbortSignal.any([
      scope.abort.signal,
      deletions.abort.signal,
    ]);
    scope.reading = deletions;
    let outcome: PageReadOutcome = "retry";
    const startedAt = performance.now();
    try {
      const response = await scope.source.read(input, signal);
      if (!isCurrent(scope) || scope.reading !== deletions) return;
      if ("kind" in response) {
        // Leave clock and timer slack between the host and this renderer.
        // An early reply needs backoff instead of an immediate repeat.
        if (
          performance.now() - startedAt <
          EPIC_INDEX_READ_PREPARATION_WAIT_MS * 0.9
        )
          return;
        outcome = "accepted";
        store.setState({ landingReadExhausted: true });
        if (hasMissingData(store.getState().cache)) request(scope, false);
        return;
      }
      outcome = accept(scope, input, response, {
        ...flight,
        deletions,
        replyTime: input.windows.some(({ limit }) => limit > 0)
          ? withReplyTime(
              store.getState().replyTime,
              performance.now() - startedAt,
              flight.extendsWindow,
            )
          : store.getState().replyTime,
      });
    } catch (error) {
      outcome = readError(scope, deletions, dispatchedFor, error);
    } finally {
      if (outcome === "accepted") {
        scope.retryDelay = INITIAL_READ_RETRY_MS;
        scope.readFailures = 0;
      }
      if (scope.reading === deletions) {
        scope.reading = null;
        if (outcome !== "accepted")
          handleFailedRead(scope, dispatchedFor, outcome);
        schedule(scope);
      }
    }
  }

  function attach(source: ArtifactPageSource): ArtifactPageAttachment {
    const previous = active;
    const scope: ActiveReadSource = {
      source,
      size:
        source.hostId === POOL_HOST_ID
          ? {
              refusedWindows: null,
              blocked: false,
              idBatchSize: EPIC_INDEX_MAX_IDS,
            }
          : null,
      abort: new AbortController(),
      pending: false,
      forceRead: false,
      scheduled: false,
      reading: null,
      retryTimer: null,
      retryDelay: INITIAL_READ_RETRY_MS,
      readFailures: 0,
      explicitRefreshGeneration: 0,
      revealNext: false,
      revealWithView: false,
      overflowedAt: null,
    };
    active = scope;
    if (previous !== null) endAttachment(previous);
    demand = mergeDemand(false);
    demandKey = JSON.stringify(demand);
    const cache = emptyArtifactPageCache();
    attachmentSerial += 1;
    publish(cache, null, {
      landingReadExhausted: false,
      deletions: store.getState().deletions + 1,
      scope: {
        serial: attachmentSerial,
        authorityEpoch: source.authorityEpoch,
        current: () => isCurrent(scope),
      },
    });
    if (hasMissingData(cache)) request(scope, false);

    return {
      hold() {
        if (active !== scope || scope.abort.signal.aborted) return;
        endAttachment(scope);
        store.setState({ scope: store.getState().scope });
      },
      notice(frame) {
        if (!isCurrent(scope) || frame.authorityEpoch !== source.authorityEpoch)
          return;
        const notice = recordNotice(scope, frame);
        const cache = applyArtifactPageNotice(
          store.getState().cache,
          demand,
          notice,
          notice.deletionsOverflowed ? undefined : scope.reading?.ranks,
        );
        const lookup = scope.reading;
        // The replacement can refresh the visible rows and answer the lookup
        // together. A lookup sent before the notice cannot refresh those rows.
        if (
          lookup !== null &&
          lookup.request.reveal === undefined &&
          lookup.request.windows.length === 0 &&
          cache.revision !== null &&
          demand.windows.some(
            (window) =>
              window.limit > 0 && !artifactPageWindowIsReusable(cache, window),
          )
        ) {
          scope.reading = null;
          lookup.abort.abort();
        }
        requestAfterNotice(scope);
        const state = store.getState();
        const changedDeletion =
          notice.deletionsOverflowed ||
          notice.deletedIds.length > 0 ||
          (notice.restoredIds?.length ?? 0) > 0;
        publish(
          cache,
          undefined,
          changedDeletion ? { deletions: state.deletions + 1 } : undefined,
        );
      },
      close() {
        if (active !== scope) return;
        active = null;
        endAttachment(scope);
        store.setState({
          status: "detached",
          landingReadExhausted: false,
          scope: null,
          cache: emptyArtifactPageCache(),
          replyTime: null,
        });
      },
    };
  }

  function mergeDemand(omitReadAhead: boolean): ArtifactPageDemand {
    if (viewports.size === 0 && readWindows.size === 0) return sharedDemand;
    return mergeArtifactPageDemands(
      [
        ...Array.from(viewports.values(), ({ withoutReadAhead, ...plan }) => ({
          ...plan,
          windows: omitReadAhead
            ? (withoutReadAhead ?? plan.windows)
            : plan.windows,
        })),
        sharedDemand,
      ],
      [...readWindows.values()],
    );
  }

  function reduceRead(
    scope: ActiveReadSource,
    size: CloudReadSize,
    input: EpicIndexReadRequest,
  ): void {
    const previous = demand;
    if (input.windows.length > 0 && size.refusedWindows === null) {
      demand = mergeDemand(true);
      size.refusedWindows = demand.windows;
      const next = nextRead(scope, store.getState().cache, false);
      if (JSON.stringify(next.windows) !== JSON.stringify(input.windows)) {
        replaceDemand(previous);
        return;
      }
    }
    if (input.ids.length > 1)
      size.idBatchSize = Math.floor(input.ids.length / 2);
    else size.blocked = true;
    const noticePending = scope.pending;
    replaceDemand(previous);
    if (size.blocked && noticePending) requestAfterNotice(scope);
  }

  function updateDemand(): void {
    const size = active?.size ?? null;
    let plan: ArtifactPageDemand | null = null;
    if (size !== null && size.refusedWindows !== null) {
      const view = mergeDemand(true);
      if (
        size.refusedWindows.some((refused) =>
          view.windows.some((window) => windowsOverlap(refused, window)),
        )
      )
        plan = view;
      else size.refusedWindows = null;
    }
    plan ??= mergeDemand(false);
    if (JSON.stringify(plan) === demandKey) return;
    if (size !== null) size.blocked = false;
    const previous = demand;
    demand = plan;
    replaceDemand(previous);
  }

  function replaceDemand(previous: ArtifactPageDemand): void {
    const plan = demand;
    demandKey = JSON.stringify(plan);
    if (active === null) return;
    const held = store.getState().cache;
    const drawn = { ...held, noticedRevision: null };
    if (
      !sameReveal(previous.reveal, plan.reveal) ||
      plan.windows.some(
        (window) => !artifactPageWindowIsReusable(drawn, window),
      )
    ) {
      active.revealNext = false;
      active.revealWithView = false;
      const abandoned = active.reading;
      if (abandoned !== null && abandoned.request.reveal !== undefined) {
        active.reading = null;
        abandoned.abort.abort();
      }
    }
    const cache = releaseArtifactPageDemand(
      held,
      previous,
      plan,
      maxCachedRows,
    );
    request(active, false);
    publish(cache, undefined, undefined);
  }

  return {
    store,
    attach,
    setDemand(plan) {
      sharedDemand = plan;
      updateDemand();
    },
    setViewportDemand(owner, plan) {
      if (plan === null) viewports.delete(owner);
      else viewports.set(owner, plan);
      updateDemand();
    },
    setReadDemand(owner, window) {
      if (window === null) readWindows.delete(owner);
      else readWindows.set(owner, window);
      updateDemand();
    },
    refresh() {
      if (active === null) return;
      const { cache } = store.getState();
      const refreshGeneration = cache.refreshGeneration + 1;
      active.explicitRefreshGeneration = refreshGeneration;
      if (active.size !== null) active.size.blocked = false;
      publish({ ...cache, refreshGeneration }, undefined, undefined);
      request(active, false);
    },
    retryMissing() {
      const { status } = store.getState();
      if (
        active === null ||
        active.size?.blocked === true ||
        (status !== "retrying" && status !== "unavailable")
      )
        return;
      request(active, false);
      publish(store.getState().cache, undefined, undefined);
    },
    memory() {
      return measureArtifactPages(store.getState().cache, demand, (value) => {
        const known = bytesByValue.get(value);
        if (known !== undefined) return known;
        const bytes = estimatedHeapBytes(value);
        bytesByValue.set(value, bytes);
        return bytes;
      });
    },
    shedCache(bytes) {
      if (!(bytes > 0)) return 0;
      const { cache } = store.getState();
      const result = shedArtifactPages(cache, demand, maxCachedRows, bytes);
      if (result.cache !== cache) store.setState({ cache: result.cache });
      return result.freedBytes;
    },
  };
}
