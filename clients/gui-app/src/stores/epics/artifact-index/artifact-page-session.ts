import {
  epicIndexReadAnswersRequest,
  type EpicArtifactsChanged,
  type EpicIndexReadRequest,
  type EpicIndexReadResponse,
} from "@traycer/protocol/host/epic/index-read";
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
  type ArtifactPageCache,
  type ArtifactPageDemand,
  type ArtifactPageRevision,
} from "./artifact-page-cache";

const MAX_CACHED_ROWS = 12_800;
const NO_DEMAND: ArtifactPageDemand = { windows: [], ids: [] };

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

export interface ArtifactPageAttachment {
  notice(frame: EpicArtifactsChanged): void;
  close(): void;
}

interface ActiveReadSource {
  readonly source: ArtifactPageSource;
  readonly abort: AbortController;
  pending: boolean;
  forceRead: boolean;
  scheduled: boolean;
  reading: boolean;
  deletionFence: ArtifactPageRevision | null;
  overflow: number;
}

export interface ArtifactPageSession {
  readonly store: Pick<
    StoreApi<ArtifactPageState>,
    "getState" | "getInitialState" | "subscribe"
  >;
  attach(source: ArtifactPageSource): ArtifactPageAttachment;
  setDemand(plan: ArtifactPageDemand): void;
  refresh(): void;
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
    if (!isCurrent(scope) || scope.scheduled || scope.reading || !scope.pending)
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
    const overflow = scope.overflow;
    scope.reading = true;
    try {
      const response = await scope.source.read(input, scope.abort.signal);
      if (!isCurrent(scope) || overflow !== scope.overflow) return;
      const snapshot = store.getState();
      if (
        response.authorityEpoch !== scope.source.authorityEpoch ||
        !epicIndexReadAnswersRequest(input, response)
      ) {
        store.setState({ status: "unavailable" });
        return;
      }
      if (
        !coversRevision(response.revision, snapshot.cache.revision) ||
        !coversRevision(response.revision, scope.deletionFence) ||
        !coversRevision(response.revision, before.noticedRevision)
      )
        return;
      store.setState({
        status: "ready",
        cache: applyArtifactPageRead(snapshot.cache, response, {
          started: planned,
          demand,
          maxCachedRows,
        }),
      });
    } catch {
      if (isCurrent(scope) && overflow === scope.overflow)
        store.setState({ status: "unavailable" });
    } finally {
      scope.reading = false;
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
      reading: false,
      deletionFence: null,
      overflow: 0,
    };
    active = scope;
    previous?.abort.abort();
    store.setState({ status: "loading", cache: emptyArtifactPageCache() });
    request(scope, true);

    return {
      notice(frame) {
        if (!isCurrent(scope) || frame.authorityEpoch !== source.authorityEpoch)
          return;
        if (frame.deletionsOverflowed || frame.deletedIds.length > 0)
          scope.deletionFence = joinArtifactPageRevisions(
            scope.deletionFence,
            frame.revision,
          );
        if (frame.deletionsOverflowed) scope.overflow += 1;
        store.setState(({ cache }) => ({
          cache: applyArtifactPageNotice(cache, demand, frame),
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
  };
}
