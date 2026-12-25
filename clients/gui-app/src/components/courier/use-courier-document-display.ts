import type { CourierDocumentDisplayInput } from "@/components/courier/courier-documents";
import {
  rowDisplayFields,
  useArtifactRowDisplay,
  type ArtifactRowDisplay,
} from "@/components/chat/segments/use-artifact-row-display";
import { useEpicDeletedArtifact } from "@/lib/epic-selectors";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { drawableIndexArtifact } from "@/stores/epics/artifact-index/pinned-artifact";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * A document of a line or its list as the task shows it now: its live title
 * and opener; one deleted since keeps the title it was deleted with and does
 * not open, as its card did.
 */
export function useCourierDocumentDisplay(
  input: CourierDocumentDisplayInput,
): ArtifactRowDisplay {
  const display = useArtifactRowDisplay(input);
  const tombstone = useEpicDeletedArtifact(input.artifactId);
  if (tombstone === null) return display;
  return {
    ...display,
    title: deletedTitle(tombstone, input) ?? display.title,
    isDeleted: true,
    canOpen: false,
  };
}

/**
 * The title {@link useCourierDocumentDisplay} shows, read once: `task` is
 * `null` outside an open one, `indexSession` where the task is not read
 * through the index lane.
 */
export function courierDocumentTitleIn(
  task: OpenEpicState | null,
  indexSession: ArtifactIndexSession | null,
  input: CourierDocumentDisplayInput,
): string {
  const { artifactId } = input;
  if (task === null) return rowDisplayFields(null, input).title;
  const { artifacts, deletedArtifacts } = task;
  const deleted = Object.hasOwn(deletedArtifacts.byId, artifactId)
    ? deletedTitle(deletedArtifacts.byId[artifactId], input)
    : null;
  if (deleted !== null) return deleted;
  if (indexSession !== null) {
    const pin = readArtifactPin(indexSession, artifactId, "row");
    return rowDisplayFields(drawableIndexArtifact(pin), input).title;
  }
  const live = Object.hasOwn(artifacts.byId, artifactId)
    ? artifacts.byId[artifactId]
    : null;
  return rowDisplayFields(live, input).title;
}

function deletedTitle(
  tombstone: { readonly title: string },
  input: CourierDocumentDisplayInput,
): string | null {
  return nonEmpty(tombstone.title) ?? nonEmpty(input.fallbackTitle);
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.length > 0 ? value : null;
}
