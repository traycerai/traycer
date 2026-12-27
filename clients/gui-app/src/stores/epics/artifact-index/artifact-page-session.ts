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
  return {
    windows: demand.windows.filter(
      (window) => !artifactPageWindowIsReusable(cache, window),
    ),
    ids: demand.ids.filter(
      (id) =>
        demand.reveal?.artifactId === id ||
        !artifactPageIdIsReusable(cache, id),
    ),
    ...(demand.reveal === undefined ? {} : { reveal: demand.reveal }),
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

  function accept(
    scope: ActiveReadSource,
    response: EpicIndexReadResponse,
    flight: {
      readonly input: EpicIndexReadRequest;
      readonly before: ArtifactPageCache;
      readonly partial: boolean;
      readonly deletions: ReadDeletions;
    },
  ): void {
    const { input, before, partial, deletions } = flight;
    if (
      response.authorityEpoch !== scope.source.authorityEpoch ||
      !epicIndexReadAnswersRequest(input, response)
    ) {
      store.setState({ status: "unavailable" });
      return;
    }
    const { cache } = store.getState();
    const revision = response.revision;
    if (
      !coversRevision(revision, cache.revision) ||
      !coversRevision(revision, before.noticedRevision) ||
      !coversRevision(revision, scope.overflowedAt)
    )
      return;
    // An extension can share the held rows only while they describe the
    // same snapshot. A newer partial reply needs one full visible read.
    if (partial && !sameArtifactPageRevision(revision, cache.revision)) {
      request(scope, true);
      return;
    }
    const deleted = new Set<string>();
    for (const [id, published] of deletions.ids)
      if (published > revision.published) deleted.add(id);
    store.setState({
      status: "ready",
      cache: applyArtifactPageRead(cache, response, {
        demand,
        maxCachedRows,
        deleted,
        started: input,
      }),
    });
  }

  async function read(scope: ActiveReadSource): Promise<void> {
    if (!isCurrent(scope) || !scope.pending) return;
    const before = store.getState().cache;
    const planned = plannedRead(before, demand, scope.forceRead);
    scope.pending = false;
    scope.forceRead = false;
    if (planned.windows.length === 0 && planned.ids.length === 0) return;

    const input: EpicIndexReadRequest = {
      epicId,
      authorityEpoch: scope.source.authorityEpoch,
      ...planned,
    };
    const partial =
      planned.windows.length < demand.windows.length ||
      planned.ids.length < demand.ids.length;
    const dispatchedFor = demandKey;
    const previousOverflow = scope.overflowedAt;
    const deletions: ReadDeletions = { ids: new Map(), bytes: 0, newest: null };
    scope.reading = deletions;
    try {
      const response = await scope.source.read(input, scope.abort.signal);
      if (isCurrent(scope) && dispatchedFor === demandKey)
        accept(scope, response, { input, before, partial, deletions });
    } catch {
      if (
        isCurrent(scope) &&
        dispatchedFor === demandKey &&
        previousOverflow === scope.overflowedAt
      )
        store.setState({ status: "unavailable" });
    } finally {
      scope.reading = null;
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
    store.setState({ status: "loading", cache: emptyArtifactPageCache() });
    request(scope, true);

    return {
      notice(frame) {
        if (!isCurrent(scope) || frame.authorityEpoch !== source.authorityEpoch)
          return;
        const notice = recordNotice(scope, frame);
        store.setState(({ cache }) => ({
          cache: applyArtifactPageNotice(cache, demand, notice),
        }));
        request(scope, true);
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
      store.setState(({ cache }) => ({
        cache: releaseArtifactPageDemand(cache, previous, plan, maxCachedRows),
      }));
      if (active !== null) request(active, false);
    },
    refresh() {
      if (active !== null) request(active, true);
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
