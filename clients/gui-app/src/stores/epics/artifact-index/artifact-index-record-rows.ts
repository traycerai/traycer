import type {
  EpicIndexArtifact,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "./artifact-index-session";
import {
  artifactPageRowSightings,
  artifactCopyPublication,
  confirmedPageArtifacts,
  drawablePageArtifacts,
  coversRevision,
  type ArtifactPageRowSighting,
} from "./artifact-page-cache";
import { readArtifactPin } from "./artifact-index-pin";
import {
  confirmedLevelArtifacts,
  currentIndexPinAnswer,
  indexPinOf,
} from "./artifact-index-store";
import {
  listedArtifactsOf,
  readHeldStreamArtifact,
  isHeldStreamLeaf,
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

/** Current placement evidence, augmented by the ancestor chains of held pins. */
export function readKnownArtifactParents(
  session: ArtifactIndexSession,
): Map<string, string | null> {
  const state = session.store.getState();
  const pages = session.pages?.store.getState();
  let rows: Iterable<EpicIndexArtifact> = [];
  if (pages === undefined) rows = confirmedLevelArtifacts(state);
  else if (pages.scope?.current() === true)
    rows = confirmedPageArtifacts(pages.cache);
  const parents = new Map<string, string | null>();
  for (const row of rows) parents.set(row.id, row.parentId);
  for (const pin of Object.values(state.pins)) {
    const answer = currentIndexPinAnswer(state, pin);
    if (answer?.state !== "live") continue;
    let parent: string | null = null;
    for (const step of answer.row.ancestors) {
      if (step.step !== "artifact") continue;
      parents.set(step.id, parent);
      parent = step.id;
    }
    parents.set(answer.row.artifact.id, answer.row.artifact.parentId);
  }
  return parents;
}

/** Placement from the newest copy still drawable, including while reads are due. */
export function readDrawableArtifactParents(
  session: ArtifactIndexSession,
): ReadonlyMap<string, string | null> {
  const pages = session.pages?.store.getState();
  if (pages === undefined) return readKnownArtifactParents(session);
  const latest = new Map<string, EpicIndexArtifact>();
  for (const artifact of drawablePageArtifacts(pages.cache)) {
    const previous = latest.get(artifact.id);
    if (
      previous === undefined ||
      (artifactCopyPublication(artifact) ?? 0) >=
        (artifactCopyPublication(previous) ?? 0)
    )
      latest.set(artifact.id, artifact);
  }
  return new Map([...latest].map(([id, artifact]) => [id, artifact.parentId]));
}

/** A leaf still drawn during a hold needs no nested export offer. */
export function isHeldArtifactLeaf(
  session: ArtifactIndexSession,
  artifactId: string,
): boolean {
  const state = session.store.getState();
  const pin = indexPinOf(state, artifactId);
  const row = pin?.answer?.state === "live" ? pin.answer : pin?.previous;
  if (row?.state === "live") return row.row.childCount === 0;

  const pages = session.pages?.store.getState();
  if (pages === undefined) return isHeldStreamLeaf(state, artifactId);
  const sightings = artifactPageRowSightings(pages.cache, artifactId);
  return (
    sightings.length > 0 &&
    sightings.every(({ childCount }) => childCount === 0)
  );
}
