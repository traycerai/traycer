import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  PENDING_ARTIFACT_RECORD,
  type ArtifactRecord,
  type ArtifactRecordPort,
} from "@/stores/epics/open-epic/artifact-record";

/** What one handle's record port is built from, all read when asked. */
export interface ArtifactRecordSources {
  /**
   * Whether the handle's session reads its artifacts through the index lane
   * (`artifact-index-seam.ts`): `null` while its transport cannot say.
   */
  readonly readsThroughLane: () => boolean | null;
  /** The index session open for the handle now, `null` before it opens. */
  readonly session: () => ArtifactIndexSession | null;
  /** Calls `listener` whenever either of the above may answer differently. */
  readonly subscribe: (listener: () => void) => () => void;
}

interface BoundSession {
  readonly session: ArtifactIndexSession;
  readonly releases: Map<string, () => void>;
  readonly unsubscribe: () => void;
}

/**
 * One handle's artifact records from its index lane's row pins. A handle
 * that does not read through the lane answers `null`, and its store reads
 * the projection. One that does answers `pending` until its index session
 * opens and the pin answers. Held pins follow the handle's index session
 * when it opens or is replaced.
 */
export function createArtifactRecordPort(
  sources: ArtifactRecordSources,
): ArtifactRecordPort {
  const holds = new Map<string, number>();
  const listeners = new Set<() => void>();
  let bound: BoundSession | null = null;
  /** The lane decision `read` last answered by, while watching. */
  let decision: boolean | null = null;
  let stopWatching: (() => void) | null = null;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  function unbind(): void {
    if (bound === null) return;
    bound.unsubscribe();
    for (const release of bound.releases.values()) release();
    bound = null;
  }

  /**
   * Binds the session the handle reads through now; `true` when `read` may
   * answer differently: the session moved, or the lane decision did, which
   * turns `pending` into the projection's answer with no session at all.
   */
  function rebind(): boolean {
    const previous = decision;
    decision = sources.readsThroughLane();
    const next = decision === true ? sources.session() : null;
    if ((bound?.session ?? null) === next) return decision !== previous;
    unbind();
    if (next !== null) {
      bound = {
        session: next,
        releases: new Map(
          [...holds.keys()].map((artifactId) => [
            artifactId,
            next.acquirePin(artifactId, "row"),
          ]),
        ),
        unsubscribe: next.store.subscribe(notify),
      };
    }
    return true;
  }

  /** Watches the handle's session while anything listens or holds. */
  function settleWatching(): void {
    const wanted = listeners.size > 0 || holds.size > 0;
    if (wanted && stopWatching === null) {
      stopWatching = sources.subscribe(() => {
        if (rebind()) notify();
      });
      rebind();
    } else if (!wanted && stopWatching !== null) {
      stopWatching();
      stopWatching = null;
      unbind();
    }
  }

  return {
    read(artifactId) {
      const throughLane = sources.readsThroughLane();
      if (throughLane === false) return null;
      const session = throughLane === null ? null : sources.session();
      if (session === null) return PENDING_ARTIFACT_RECORD;
      return recordOf(session, artifactId);
    },
    hold(artifactId) {
      holds.set(artifactId, (holds.get(artifactId) ?? 0) + 1);
      settleWatching();
      if (bound !== null && !bound.releases.has(artifactId)) {
        bound.releases.set(
          artifactId,
          bound.session.acquirePin(artifactId, "row"),
        );
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const count = (holds.get(artifactId) ?? 1) - 1;
        if (count > 0) {
          holds.set(artifactId, count);
          return;
        }
        holds.delete(artifactId);
        bound?.releases.get(artifactId)?.();
        bound?.releases.delete(artifactId);
        settleWatching();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      settleWatching();
      return () => {
        listeners.delete(listener);
        settleWatching();
      };
    },
  };
}

function recordOf(
  session: ArtifactIndexSession,
  artifactId: string,
): ArtifactRecord {
  const view = readArtifactPin(session, artifactId, "row");
  switch (view.state) {
    case "live":
      return { state: "live", kind: view.row.artifact.kind };
    case "deleted":
      return { state: "deleted" };
    case "unknownId":
      return { state: "unknown" };
    case "pending":
      return PENDING_ARTIFACT_RECORD;
  }
}
