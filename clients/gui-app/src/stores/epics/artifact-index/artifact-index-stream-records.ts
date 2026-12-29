import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import {
  isHeldRangeCurrent,
  type ArtifactIndexState,
} from "./artifact-index-store";

/** Every row current ranges of held levels list for the artifact. */
export function listedArtifactsOf(
  state: ArtifactIndexState,
  artifactId: string,
): EpicIndexArtifact[] {
  const listed: EpicIndexArtifact[] = [];
  for (const level of Object.values(state.levels)) {
    for (const range of level.ranges) {
      if (!isHeldRangeCurrent(level, range)) continue;
      for (const row of range.rows) {
        if (row.row === "artifact" && row.artifact.id === artifactId) {
          listed.push(row.artifact);
        }
      }
    }
  }
  return listed;
}

export function readHeldStreamArtifact(
  state: ArtifactIndexState,
  artifactId: string,
): EpicIndexArtifact | null {
  const current = listedArtifactsOf(state, artifactId).at(0);
  if (current !== undefined) return current;
  for (const level of Object.values(state.levels)) {
    for (const { rows } of level.ranges) {
      for (const row of rows) {
        if (row.row === "artifact" && row.artifact.id === artifactId)
          return row.artifact;
      }
    }
  }
  return null;
}

export function isHeldStreamLeaf(
  state: ArtifactIndexState,
  artifactId: string,
): boolean {
  let found = false;
  for (const level of Object.values(state.levels)) {
    for (const range of level.ranges) {
      for (const row of range.rows) {
        if (row.row !== "artifact" || row.artifact.id !== artifactId) continue;
        if (row.childCount > 0) return false;
        found = true;
      }
    }
  }
  return found;
}
