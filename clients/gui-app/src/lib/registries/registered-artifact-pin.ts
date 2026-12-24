import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

/**
 * Holds a row pin on an artifact for work that outlives every tile showing
 * it, on whichever index session the task has now, moved to the next one when
 * the task's session changes. `onChange` is called whenever the pin's answer
 * may have changed. Nothing is held while the task has no index session.
 * Returns the release.
 */
export function holdRegisteredArtifactPin(
  epicId: string,
  artifactId: string,
  onChange: () => void,
): () => void {
  const controller = getEpicSessionController();
  let session: ArtifactIndexSession | null = null;
  let releasePin: (() => void) | null = null;
  let unsubscribePin: (() => void) | null = null;
  const bind = (next: ArtifactIndexSession | null): void => {
    unsubscribePin?.();
    releasePin?.();
    session = next;
    releasePin = next?.acquirePin(artifactId, "row") ?? null;
    unsubscribePin = next?.store.subscribe(onChange) ?? null;
  };
  bind(controller.readArtifactIndexSession(epicId));
  const unsubscribeController = controller.subscribe(() => {
    const next = controller.readArtifactIndexSession(epicId);
    if (next === session) return;
    bind(next);
    onChange();
  });
  return () => {
    unsubscribeController();
    bind(null);
  };
}
