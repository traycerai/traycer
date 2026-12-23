import type { CourierDocumentDisplayInput } from "@/components/courier/courier-documents";
import {
  useArtifactRowDisplay,
  type ArtifactRowDisplay,
} from "@/components/chat/segments/use-artifact-row-display";
import { useEpicDeletedArtifact } from "@/lib/epic-selectors";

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
    title:
      nonEmpty(tombstone.title) ??
      nonEmpty(input.fallbackTitle) ??
      display.title,
    isDeleted: true,
    canOpen: false,
  };
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.length > 0 ? value : null;
}
