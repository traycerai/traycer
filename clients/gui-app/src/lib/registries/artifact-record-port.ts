import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  indexPinOf,
  type ArtifactPinAnswer,
} from "@/stores/epics/artifact-index/artifact-index-store";
import { readArtifactPin } from "@/stores/epics/artifact-index/artifact-index-pin";
import { artifactIndexPinConfirmsAbsence } from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import {
  drawablePin,
  identityRowsInSession,
  listedArtifactsInSession,
  readLaggingArtifactCopies,
  readDrawableArtifactParents,
  readKnownArtifactParents,
} from "@/stores/epics/artifact-index/artifact-index-record-rows";

import { artifactPageFolderCount } from "@/stores/epics/artifact-index/artifact-page-cache";

export { readPressedArtifact } from "@/stores/epics/artifact-index/artifact-index-record-rows";
export { listedArtifactsOf } from "@/stores/epics/artifact-index/artifact-index-stream-records";

import {
  PENDING_ARTIFACT_RECORD,
  type ArtifactIdentityAnswer,
  type ArtifactRecord,
  type ArtifactRecordPort,
} from "@/stores/epics/open-epic/artifact-record";

import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";

function pinnedIdentity(
  session: ArtifactIndexSession,
  artifactId: string,
  identity: LaneArtifactIdentity | null,
): ArtifactIdentityAnswer {
  if (!session.pinAnswerConfirmed(artifactId)) return null;
  const pin = readArtifactPin(session, artifactId, "row");
  if (
    pin.state === "pending" ||
    (pin.state === "unknownId" &&
      !artifactIndexPinConfirmsAbsence(session, pin.state))
  )
    return null;
  if (pin.state !== "live") return "refuted";
  return identity === null || sameLaneIdentity(identity, pin.row.artifact)
    ? pin.row.artifact
    : "refuted";
}

/** The present pin takes precedence over held levels for the pressed creation. */
export function readArtifactIdentity(
  session: ArtifactIndexSession | null,
  artifactId: string,
  identity: LaneArtifactIdentity | null,
): ArtifactIdentityAnswer {
  if (session === null) return null;
  const pin = pinnedIdentity(session, artifactId, identity);
  if (pin !== null) return pin;
  let sawAnother = false;
  const rows = identityRowsInSession(session, artifactId);
  for (const row of rows) {
    if (row.id !== artifactId) continue;
    if (identity === null || sameLaneIdentity(identity, row)) return row;
    sawAnother = true;
  }
  return sawAnother ? "refuted" : null;
}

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
 * One handle's artifact records, pinned rows and listed rows from its index
 * lane. A handle that does not read through the lane answers `null`, and its
 * store reads the projection. One that does answers `pending` until its index
 * session opens and the pin answers. Held pins follow the handle's index
 * session when it opens or is replaced.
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
  /** Stale negative answers already asked again: each is asked once. */
  const refreshedNegatives = new WeakSet<ArtifactPinAnswer>();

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

  /** The index session the handle reads through now, `null` if none. */
  function laneSession(): ArtifactIndexSession | null {
    return sources.readsThroughLane() === true ? sources.session() : null;
  }

  return {
    read(artifactId) {
      const throughLane = sources.readsThroughLane();
      if (throughLane === false) return null;
      const session = throughLane === null ? null : sources.session();
      if (session === null) return PENDING_ARTIFACT_RECORD;
      return recordOf(session, artifactId);
    },
    pinnedRow(artifactId) {
      const session = laneSession();
      if (session === null) return null;
      const view = readArtifactPin(session, artifactId, "row");
      return view.state === "live" ? view.row : null;
    },
    listedArtifact(artifactId) {
      const session = laneSession();
      if (session === null) return null;
      return listedArtifactsInSession(session, artifactId)[0] ?? null;
    },
    laggingCopies(artifactId) {
      const session = laneSession();
      return session === null
        ? null
        : readLaggingArtifactCopies(session, artifactId);
    },
    knownParents() {
      const session = laneSession();
      return session === null ? new Map() : readKnownArtifactParents(session);
    },
    drawableParents() {
      const session = laneSession();
      return session === null
        ? new Map()
        : readDrawableArtifactParents(session);
    },
    folderCountAt(parentId, path, publication) {
      const pages = laneSession()?.pages?.store.getState();
      return pages?.scope?.current() === true
        ? artifactPageFolderCount(pages.cache, parentId, path, publication)
        : null;
    },
    drawnPin(artifactId) {
      const session = laneSession();
      return session === null ? null : drawablePin(session, artifactId);
    },
    identityAnswer: (artifactId, identity) =>
      readArtifactIdentity(laneSession(), artifactId, identity),
    listedUnder(artifactId, parentId, identity) {
      const session = laneSession();
      return (
        session !== null &&
        listedArtifactsInSession(session, artifactId).some(
          (artifact) =>
            artifact.parentId === parentId &&
            artifact.kind === identity.kind &&
            artifact.createdAt === identity.createdAt,
        )
      );
    },
    authorityEpoch: () =>
      laneSession()?.store.getState().authorityEpoch ?? null,
    indexConfirmed: () =>
      laneSession()?.store.getState().indexConfirmed ?? false,
    answerConfirmed: (artifactId) =>
      laneSession()?.pinAnswerConfirmed(artifactId) ?? false,
    refreshNegative(artifactId) {
      const session = laneSession();
      if (session === null) return;
      const state = session.store.getState();
      const answer = indexPinOf(state, artifactId)?.answer ?? null;
      if (
        answer === null ||
        answer.state === "live" ||
        answer.state === "held" ||
        !state.indexConfirmed ||
        refreshedNegatives.has(answer) ||
        session.pinAnswerConfirmed(artifactId)
      )
        return;
      refreshedNegatives.add(answer);
      session.reanswerPin(artifactId);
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
      return artifactIndexPinConfirmsAbsence(session, view.state)
        ? { state: "unknown" }
        : PENDING_ARTIFACT_RECORD;
    case "pending":
      return PENDING_ARTIFACT_RECORD;
  }
}
