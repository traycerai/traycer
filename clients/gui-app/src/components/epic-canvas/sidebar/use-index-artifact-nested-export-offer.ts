import { useState } from "react";
import { useStore } from "zustand";
import { useEpicIndexConfirmation } from "@/hooks/epic/use-epic-index-question";
import {
  indexPinOf,
  type ArtifactIndexState,
} from "@/stores/epics/artifact-index/artifact-index-store";
import { useEpicIndexSubtreeRead } from "@/hooks/epic/use-epic-index-subtree-read";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { countsNestedMarkdown } from "@/lib/artifacts/artifact-export-selection";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useRemovedWhileOpen } from "./use-removed-while-open";

/** A drawn leaf is enough to keep nested exports out during a hold. */
function heldLeaf(state: ArtifactIndexState, artifactId: string): boolean {
  const pin = indexPinOf(state, artifactId);
  const row = pin?.answer?.state === "live" ? pin.answer : pin?.previous;
  if (row?.state === "live") return row.row.childCount === 0;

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

/** Keep the last stated answer only for this opening and artifact. */
function useHeldNestedAnswer(
  session: ArtifactIndexSession,
  artifactId: string,
  shouldRead: boolean,
  current: boolean | null,
): boolean | null {
  const epoch = useStore(session.store, (state) => state.authorityEpoch);
  const [proof, setProof] = useState<{
    readonly session: ArtifactIndexSession;
    readonly artifactId: string;
    readonly epoch: string | null;
    readonly nested: boolean;
  } | null>(null);
  const sameRow =
    proof?.session === session &&
    proof.artifactId === artifactId &&
    proof.epoch === epoch;
  const previous = sameRow ? proof.nested : null;
  if (shouldRead && current !== null && current !== previous) {
    setProof({ session, artifactId, epoch, nested: current });
  } else if (proof !== null && (!shouldRead || !sameRow)) {
    setProof(null);
  }
  return previous;
}

/** Decide whether to offer the archive. Pressing it obtains a new export plan. */
export function useIndexArtifactNestedExportOffer(
  session: ArtifactIndexSession,
  artifactId: string,
  markdown: boolean,
  open: boolean,
): boolean | null {
  const active = useArtifactIndexSession();
  const serving = active === session ? session : null;
  const client = useEpicSessionHostClient();
  const shouldRead = open && markdown;
  const confirmation = useEpicIndexConfirmation(serving);
  const reconnecting = confirmation === null;
  const leaf = useStore(
    session.store,
    (state) => shouldRead && reconnecting && heldLeaf(state, artifactId),
  );
  const { answer } = useEpicIndexSubtreeRead(
    {
      session: serving,
      client,
      epicId: session.epicId,
      artifactId: shouldRead ? artifactId : null,
    },
    undefined,
  );
  const current =
    answer === null ? null : countsNestedMarkdown(answer.descendantsByKind);
  const previous = useHeldNestedAnswer(
    session,
    artifactId,
    shouldRead,
    current,
  );
  const offered = reconnecting ? (previous ?? !leaf) : current;
  return useRemovedWhileOpen(markdown ? offered : false, open);
}
