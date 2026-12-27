import { useState } from "react";
import { useEpicIndexSubtreeRead } from "@/hooks/epic/use-epic-index-subtree-read";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { countsNestedMarkdown } from "@/lib/artifacts/artifact-export-selection";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useRemovedWhileOpen } from "./use-removed-while-open";

/** Decide whether to offer the archive. Pressing it obtains a new export plan. */
export function useIndexArtifactNestedExportOffer(
  session: ArtifactIndexSession,
  artifactId: string,
  markdown: boolean,
  open: boolean,
): boolean | null {
  const active = useArtifactIndexSession() === session;
  const client = useEpicSessionHostClient();
  const shouldRead = open && markdown;
  const { answer } = useEpicIndexSubtreeRead(
    {
      session: active ? session : null,
      client,
      epicId: session.epicId,
      artifactId: shouldRead ? artifactId : null,
    },
    undefined,
  );
  const [proof, setProof] = useState<{
    readonly session: ArtifactIndexSession;
    readonly artifactId: string;
    readonly nested: boolean;
  } | null>(null);
  const sameRow = proof?.session === session && proof.artifactId === artifactId;
  const current =
    answer === null ? null : countsNestedMarkdown(answer.descendantsByKind);
  const previous = sameRow ? proof.nested : null;
  if (shouldRead && current !== null && current !== previous) {
    setProof({ session, artifactId, nested: current });
  } else if (proof !== null && (!shouldRead || !sameRow)) {
    setProof(null);
  }
  const offered = active ? current : previous;
  return useRemovedWhileOpen(markdown ? offered : false, open);
}
