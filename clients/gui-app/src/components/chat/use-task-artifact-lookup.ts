import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useRegisteredArtifactIndexSession } from "@/hooks/epic/use-registered-artifact-index-session";
import type {
  ArtifactIndexSession,
  ArtifactPinOutcome,
} from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexState } from "@/stores/epics/artifact-index/artifact-index-store";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  useArtifactPinOn,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { isOpenableEpicNodeKind } from "@/stores/epics/canvas/types";

type FoundArtifact = Pick<EpicIndexArtifact, "id" | "kind" | "title">;

/** An artifact of the open task that opens, or why it does not. */
export type TaskArtifactAnswer =
  | {
      readonly kind: "live";
      readonly artifact: FoundArtifact;
      /** The computer the task is read from. */
      readonly hostId: string;
    }
  | {
      readonly kind: "gone" | "not-ready" | "not-allowed";
      readonly notice: string;
    };

const GONE: TaskArtifactAnswer = {
  kind: "gone",
  notice: "This artifact is no longer in the task",
};
const NOT_READY: TaskArtifactAnswer = {
  kind: "not-ready",
  notice: "This artifact can't be opened yet",
};
const NOT_HERE: TaskArtifactAnswer = {
  kind: "not-allowed",
  notice: "This artifact can't be opened here",
};

/**
 * Looks an artifact of the open task up at the click. Where the task is read
 * through the index lane, the caller holds the artifact's pin while it is on
 * screen, and the look goes by its answer.
 */
export function useTaskArtifactLookup(
  taskId: string,
  artifactId: string,
): () => TaskArtifactAnswer {
  const indexSession = useRegisteredArtifactIndexSession(taskId);
  const pinned = useArtifactPinOn(indexSession, artifactId, "row");
  return () =>
    indexSession === null
      ? wholeListTaskArtifact(taskId, artifactId)
      : indexedTaskArtifact(taskId, pinned);
}

/** The answer of a task read as a whole list, which is at hand. */
export function wholeListTaskArtifact(
  taskId: string,
  artifactId: string,
): TaskArtifactAnswer {
  const state = getOpenEpicRegistry().peek(taskId)?.store.getState();
  if (state === undefined) return GONE;
  const answer = wholeListArtifactAnswer(state, artifactId);
  if (answer === "deleted") return GONE;
  if (answer === "unanswered") return NOT_READY;
  return foundTaskArtifact(taskId, state.artifacts.byId[artifactId]);
}

/** The longest a press waits for the index lane's answer. */
const PRESS_WAIT_MS = 10_000;

/**
 * Asks the index lane for an artifact that nothing on screen holds, until
 * `signal` aborts. A lane that reconnects answers then; a closed one never does.
 */
export async function askForTaskArtifact(
  session: ArtifactIndexSession,
  taskId: string,
  artifactId: string,
  signal: AbortSignal,
): Promise<TaskArtifactAnswer> {
  const wait = new AbortController();
  const stop = (): void => wait.abort();
  const stopIfClosed = ({ connection }: ArtifactIndexState): void => {
    if (connection === "closed") stop();
  };
  signal.addEventListener("abort", stop);
  const limit = window.setTimeout(stop, PRESS_WAIT_MS);
  const unsubscribe = session.store.subscribe(stopIfClosed);
  stopIfClosed(session.store.getState());
  try {
    return indexedTaskArtifact(
      taskId,
      await session.awaitPinAnswer(artifactId, "row", wait.signal),
    );
  } finally {
    window.clearTimeout(limit);
    unsubscribe();
    signal.removeEventListener("abort", stop);
  }
}

function indexedTaskArtifact(
  taskId: string,
  answer: ArtifactPinView | ArtifactPinOutcome | null,
): TaskArtifactAnswer {
  if (
    answer === null ||
    answer.state === "pending" ||
    answer.state === "cancelled"
  )
    return NOT_READY;
  return answer.state === "live"
    ? foundTaskArtifact(taskId, answer.row.artifact)
    : GONE;
}

function foundTaskArtifact(
  taskId: string,
  artifact: FoundArtifact,
): TaskArtifactAnswer {
  const handle = getOpenEpicRegistry().peek(taskId);
  if (handle === null) return GONE;
  return isOpenableEpicNodeKind(artifact.kind)
    ? { kind: "live", artifact, hostId: handle.hostId }
    : NOT_HERE;
}
