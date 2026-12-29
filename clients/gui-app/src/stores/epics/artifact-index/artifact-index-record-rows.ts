import type {
  EpicIndexArtifact,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "./artifact-index-session";
import {
  artifactPageRowSightings,
  coversRevision,
  type ArtifactPageRowSighting,
} from "./artifact-page-cache";
import { readArtifactPin } from "./artifact-index-pin";
import { confirmedLevelArtifacts, indexPinOf } from "./artifact-index-store";
import {
  listedArtifactsOf,
  readHeldStreamArtifact,
} from "./artifact-index-stream-records";

export function drawablePin(
  session: ArtifactIndexSession,
  artifactId: string,
): EpicIndexPinnedRow | null {
  if (session.pages?.store.getState().scope?.current() !== true) return null;
  const view = readArtifactPin(session, artifactId, "row");
  if (view.state === "live") return view.row;
  if (view.state === "deleted") return null;
  const previous = indexPinOf(session.store.getState(), artifactId)?.previous;
  return previous?.state === "live" ? previous.row : null;
}

/** The incarnation a press saw in a current pin or a row still drawn. */
export function readPressedArtifact(
  session: ArtifactIndexSession,
  artifactId: string,
): EpicIndexArtifact | null {
  const pin = readArtifactPin(session, artifactId, "row");
  if (pin.state === "live" && session.pinAnswerConfirmed(artifactId))
    return pin.row.artifact;

  if (session.pages !== undefined)
    return artifactOnHeldPage(session, artifactId);
  return readHeldStreamArtifact(session.store.getState(), artifactId);
}

function artifactOnHeldPage(
  session: ArtifactIndexSession,
  artifactId: string,
): EpicIndexArtifact | null {
  const pages = session.pages?.store.getState();
  if (pages?.scope?.current() !== true) return null;
  let latest: ArtifactPageRowSighting | null = null;
  for (const sighting of artifactPageRowSightings(pages.cache, artifactId)) {
    if (latest === null || coversRevision(sighting.revision, latest.revision))
      latest = sighting;
  }
  return latest?.artifact ?? null;
}

export function listedArtifactsInSession(
  session: ArtifactIndexSession,
  artifactId: string,
): EpicIndexArtifact[] {
  if (session.pages !== undefined) {
    const { cache, scope } = session.pages.store.getState();
    return scope?.current() === true
      ? artifactPageRowSightings(cache, artifactId)
          .filter((row) => row.current)
          .map((row) => row.artifact)
      : [];
  }
  return listedArtifactsOf(session.store.getState(), artifactId);
}

export function identityRowsInSession(
  session: ArtifactIndexSession,
  artifactId: string,
): Iterable<EpicIndexArtifact> {
  return session.pages === undefined
    ? confirmedLevelArtifacts(session.store.getState())
    : listedArtifactsInSession(session, artifactId);
}

/** Older observations can still be drawing while an accepted write is echoed. */
export function readLaggingArtifactCopies(
  session: ArtifactIndexSession,
  artifactId: string,
): readonly EpicIndexArtifact[] | null {
  const pages = session.pages?.store.getState();
  if (pages?.scope?.current() !== true) return null;
  const copies = artifactPageRowSightings(pages.cache, artifactId)
    .filter((row) => !row.current)
    .map(({ artifact }) => artifact);
  if (
    !session.pinAnswerConfirmed(artifactId) ||
    readArtifactPin(session, artifactId, "row").state === "unknownId"
  ) {
    const pin = drawablePin(session, artifactId);
    if (pin !== null) copies.push(pin.artifact);
  }
  return copies;
}
