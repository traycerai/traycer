import {
  epicIndexReadAnswersRequest,
  type EpicArtifactsChanged,
  type EpicIndexReadRequest,
  type EpicIndexReadResponse,
} from "@traycer/protocol/host/epic/index-read";
import { EPIC_INDEX_QUESTION_TARGET_BYTES } from "@traycer/protocol/host/epic/index-shapes";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  applyArtifactPageNotice,
  applyArtifactPageRead,
  artifactPageIdIsReusable,
  artifactPageReadIsCoherent,
  artifactPageRevealIsReusable,
  artifactPageWindowIsReusable,
  coversRevision,
  emptyArtifactPageCache,
  joinArtifactPageRevisions,
  releaseArtifactPageDemand,
  sameArtifactPageRevision,
  shedArtifactPages,
  type ArtifactPageCache,
  type ArtifactPageDemand,
  type ArtifactPageRevision,
} from "./artifact-page-cache";

const MAX_CACHED_ROWS = 12_800;
/** The computer's notice count limit, EPIC_INDEX_SQLITE_BUILD_UNIT_ROWS. */
const MAX_NOTICE_DELETION_IDS = 256;
const NO_DEMAND: ArtifactPageDemand = { windows: [], ids: [] };
const utf8 = new TextEncoder();

export interface ArtifactPageState {
  readonly status: "detached" | "loading" | "ready" | "unavailable";
  readonly cache: ArtifactPageCache;
}

export interface ArtifactPageSource {
  readonly authorityEpoch: string;
  readonly current: () => boolean;
  readonly read: (
    request: EpicIndexReadRequest,
    signal: AbortSignal,
  ) => Promise<EpicIndexReadResponse>;
}

interface ArtifactPageAttachment {
  notice(frame: EpicArtifactsChanged): void;
  close(): void;
}

interface ReadDeletions {
  readonly ids: Map<string, number>;
  bytes: number;
  newest: ArtifactPageRevision | null;
}

interface ActiveReadSource {
  readonly source: ArtifactPageSource;
  readonly abort: AbortController;
  pending: boolean;
  forceRead: boolean;
  scheduled: boolean;
  reading: ReadDeletions | null;
  overflowedAt: ArtifactPageRevision | null;
}

export interface ArtifactPageSession {
  readonly store: Pick<
    StoreApi<ArtifactPageState>,
    "getState" | "getInitialState" | "subscribe"
  >;
  attach(source: ArtifactPageSource): ArtifactPageAttachment;
  setDemand(plan: ArtifactPageDemand): void;
  refresh(): void;
  shedCache(bytes: number): number;
}

function plannedRead(
  cache: ArtifactPageCache,
  demand: ArtifactPageDemand,
  force: boolean,
): ArtifactPageDemand {
  if (force) return demand;
  const reveal = artifactPageRevealIsReusable(cache)
    ? undefined
    : demand.reveal;
  return {
    windows: demand.windows.filter(
      (window) => !artifactPageWindowIsReusable(cache, window),
    ),
    ids: demand.ids.filter(
      (id) => reveal?.artifactId === id || !artifactPageIdIsReusable(cache, id),
    ),
    ...(reveal === undefined ? {} : { reveal }),
  };
}

/** Records only the named IDs that can arrive ahead of this one reply. */
function overflowsRead(
  read: ReadDeletions,
  frame: EpicArtifactsChanged,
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
  frame: EpicArtifactsChanged,
): EpicArtifactsChanged {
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
    cache: emptyArtifactPageCache(),
  }));
  let active: ActiveReadSource | null = null;
  let demand = NO_DEMAND;
  let demandKey = JSON.stringify(NO_DEMAND);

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

  function request(scope: ActiveReadSource, force: boolean): void {
    scope.pending = true;
    scope.forceRead ||= force;
    schedule(scope);
  }

  function hasMissingData(cache: ArtifactPageCache): boolean {
    const missing = plannedRead(cache, demand, false);
    return missing.windows.length > 0 || missing.ids.length > 0;
  }

  function publish(cache: ArtifactPageCache): void {
    store.setState({
      cache,
      status: hasMissingData(cache) ? "loading" : "ready",
    });
  }

  function prepareRead(force: boolean) {
    const { cache } = store.getState();
    const planned = plannedRead(cache, demand, force && hasMissingData(cache));
    if (planned.windows.length === 0 && planned.ids.length === 0) return null;
    return {
      planned,
      noticedRevision: cache.noticedRevision,
      refreshGeneration: cache.refreshGeneration,
    };
  }

  function accept(
    scope: ActiveReadSource,
    input: EpicIndexReadRequest,
    response: EpicIndexReadResponse,
    flight: {
      readonly noticedRevision: ArtifactPageRevision | null;
      readonly refreshGeneration: number;
      readonly deletions: ReadDeletions;
    },
  ): boolean {
    if (
      response.authorityEpoch !== scope.source.authorityEpoch ||
      !epicIndexReadAnswersRequest(input, response)
    )
      return false;
    const { cache } = store.getState();
    const revision = response.revision;
    if (
      !coversRevision(revision, cache.revision) ||
      !coversRevision(revision, flight.noticedRevision) ||
      !coversRevision(revision, scope.overflowedAt)
    )
      return false;

    const deleted = new Set<string>();
    for (const [id, published] of flight.deletions.ids)
      if (published > revision.published) deleted.add(id);
    const next = applyArtifactPageRead(cache, response, {
      demand,
      maxCachedRows,
      deleted,
      started: input,
      refreshGeneration: flight.refreshGeneration,
    });
    if (next === cache) return true;
    if (
      !sameArtifactPageRevision(revision, cache.revision) &&
      !artifactPageReadIsCoherent(cache, next, demand, revision)
    ) {
      request(scope, true);
      return true;
    }
    publish(next);
    if (hasMissingData(next)) request(scope, false);
    return true;
  }

  function refuseRead(scope: ActiveReadSource, dispatchedFor: string): void {
    if (
      isCurrent(scope) &&
      dispatchedFor === demandKey &&
      !scope.pending &&
      hasMissingData(store.getState().cache)
    )
      store.setState({ status: "unavailable" });
  }

  async function read(scope: ActiveReadSource): Promise<void> {
    if (!isCurrent(scope) || !scope.pending) return;
    const flight = prepareRead(scope.forceRead);
    scope.pending = false;
    scope.forceRead = false;
    if (flight === null) return;

    const input: EpicIndexReadRequest = {
      epicId,
      authorityEpoch: scope.source.authorityEpoch,
      ...flight.planned,
    };
    const dispatchedFor = demandKey;
    const deletions: ReadDeletions = { ids: new Map(), bytes: 0, newest: null };
    scope.reading = deletions;
    let accepted = false;
    try {
      const response = await scope.source.read(input, scope.abort.signal);
      if (isCurrent(scope))
        accepted = accept(scope, input, response, { ...flight, deletions });
    } catch {
      // A failed RPC has the same standing as a refused reply.
    } finally {
      scope.reading = null;
      if (!accepted) refuseRead(scope, dispatchedFor);
      schedule(scope);
    }
  }

  function attach(source: ArtifactPageSource): ArtifactPageAttachment {
    const previous = active;
    const scope: ActiveReadSource = {
      source,
      abort: new AbortController(),
      pending: false,
      forceRead: false,
      scheduled: false,
      reading: null,
      overflowedAt: null,
    };
    active = scope;
    previous?.abort.abort();
    publish(emptyArtifactPageCache());
    request(scope, false);

    return {
      notice(frame) {
        if (!isCurrent(scope) || frame.authorityEpoch !== source.authorityEpoch)
          return;
        const notice = recordNotice(scope, frame);
        publish(
          applyArtifactPageNotice(store.getState().cache, demand, notice),
        );
        request(scope, false);
      },
      close() {
        if (active !== scope) return;
        active = null;
        scope.abort.abort();
        store.setState({ status: "detached", cache: emptyArtifactPageCache() });
      },
    };
  }

  return {
    store,
    attach,
    setDemand(plan) {
      const key = JSON.stringify(plan);
      if (key === demandKey) return;
      const previous = demand;
      demand = plan;
      demandKey = key;
      if (active === null) return;
      publish(
        releaseArtifactPageDemand(
          store.getState().cache,
          previous,
          plan,
          maxCachedRows,
        ),
      );
      request(active, false);
    },
    refresh() {
      if (active === null) return;
      const { cache } = store.getState();
      publish({ ...cache, refreshGeneration: cache.refreshGeneration + 1 });
      request(active, false);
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
