import { useSyncExternalStore } from "react";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import type {
  ArtifactIndexSession,
  ArtifactPinOutcome,
} from "@/stores/epics/artifact-index/artifact-index-session";
import { isHeldRangeCurrent } from "@/stores/epics/artifact-index/artifact-index-store";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { useEpicIndexConfirmation } from "./use-epic-index-question";

/** The rows the index stated when Delete was pressed. A row it had not is absent. */
export type KnownDeleteRows = ReadonlyMap<string, EpicIndexArtifact>;

/** The live row `artifactId`'s pin answers in the present confirmation. */
export function confirmedPinRow(
  session: ArtifactIndexSession,
  artifactId: string,
): EpicIndexArtifact | null {
  if (!session.pinAnswerConfirmed(artifactId)) return null;
  const pin = readArtifactPin(session, artifactId, "row");
  return pin.state === "live" ? pin.row.artifact : null;
}

export function knownDeleteRows(
  session: ArtifactIndexSession,
  artifactIds: readonly string[],
): KnownDeleteRows {
  const wanted = new Set(artifactIds);
  const known = new Map<string, EpicIndexArtifact>();
  for (const artifactId of wanted) {
    const row = confirmedPinRow(session, artifactId);
    if (row !== null) known.set(artifactId, row);
  }
  if (known.size === wanted.size) return known;
  for (const level of Object.values(session.store.getState().levels)) {
    for (const range of level.ranges) {
      if (!isHeldRangeCurrent(level, range)) continue;
      for (const row of range.rows) {
        if (row.row !== "artifact") continue;
        const { id } = row.artifact;
        if (wanted.has(id) && !known.has(id)) known.set(id, row.artifact);
      }
    }
  }
  return known;
}

/**
 * Whether a pin's answer withdraws the delete: the artifact is gone, moved, or
 * another creation than the `known` row. With no known row, a live answer
 * withdraws nothing.
 */
export function answerRefusesDelete(
  answer: Exclude<ArtifactPinOutcome, { readonly state: "cancelled" }>,
  known: EpicIndexArtifact | null,
): boolean {
  if (answer.state !== "live") return true;
  const { artifact } = answer.row;
  return (
    known !== null &&
    (!sameLaneIdentity(known, artifact) || known.parentId !== artifact.parentId)
  );
}

/**
 * {@link answerRefusesDelete} for the pin as it stands. A pin with no answer
 * in the present confirmation says nothing, so no delete waits for one.
 */
export function pinRefusesDelete(
  session: ArtifactIndexSession,
  artifactId: string,
  known: EpicIndexArtifact | null,
): boolean {
  if (!session.pinAnswerConfirmed(artifactId)) return false;
  const pin = readArtifactPin(session, artifactId, "row");
  return pin.state !== "pending" && answerRefusesDelete(pin, known);
}

/** The `artifactIds` whose pin refuses the delete now. It pins nothing. */
export function useRefusedDeletes(
  session: ArtifactIndexSession,
  artifactIds: readonly string[],
  known: KnownDeleteRows,
): readonly string[] {
  const pins = useSyncExternalStore(
    session.store.subscribe,
    () => session.store.getState().pins,
  );
  const standing = useEpicIndexConfirmation(session) !== null;
  if (!standing) return [];
  return artifactIds.filter(
    (artifactId) =>
      Object.hasOwn(pins, artifactId) &&
      pinRefusesDelete(session, artifactId, known.get(artifactId) ?? null),
  );
}
