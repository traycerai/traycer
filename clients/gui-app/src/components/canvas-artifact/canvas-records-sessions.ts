import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import { RecordsCanvasLayoutStore } from "./records-canvas-layout-store";

/**
 * One canvas store with the task's current peer behind it. It outlives the view
 * that opened it for as long as the peer has edits of its to answer, so leaving
 * a canvas or losing its peer loses none of them.
 */
interface CanvasRecordsSession {
  readonly epicId: string;
  readonly artifactId: string;
  readonly store: RecordsCanvasLayoutStore;
  readonly end: () => void;
  shown: boolean;
}

const sessions = new Set<CanvasRecordsSession>();

/** The peer now serving the task, with the task session's transport to it. */
function currentPeer(
  epicId: string,
): Parameters<RecordsCanvasLayoutStore["setPeer"]>[0] {
  const handle = getOpenEpicRegistry().peek(epicId);
  if (handle === null) return null;
  const client = handleStreamClients.get(handle);
  const hostId = getEpicSessionHandleHostId(handle);
  return client === undefined || hostId === null ? null : { client, hostId };
}

/** Show a canvas, taking over one whose edits are still on their way. */
export function openCanvasRecordsSession(
  epicId: string,
  artifactId: string,
): { readonly store: RecordsCanvasLayoutStore; readonly release: () => void } {
  let session = [...sessions].find(
    (candidate) =>
      !candidate.shown &&
      candidate.epicId === epicId &&
      candidate.artifactId === artifactId,
  );
  if (session === undefined) session = startSession(epicId, artifactId);
  else session.store.reopenIfClosed();
  const opened = session;
  opened.shown = true;
  return {
    store: opened.store,
    release: () => {
      opened.shown = false;
      opened.store.leave();
      endWhenDone(opened);
    },
  };
}

function startSession(
  epicId: string,
  artifactId: string,
): CanvasRecordsSession {
  const registry = getOpenEpicRegistry();
  const store = new RecordsCanvasLayoutStore(epicId, artifactId);
  let task = registry.peek(epicId);
  // The list of the task's artifacts tells when this canvas is deleted.
  const watch = () => task?.store.subscribe(() => endWhenDone(session));
  let stopWatching = watch();
  const follow = (): void => {
    const current = registry.peek(epicId);
    if (current !== task) {
      stopWatching?.();
      task = current;
      stopWatching = watch();
    }
    store.setPeer(currentPeer(epicId));
  };
  const stopFollowing = registry.subscribe(follow);
  const stopHolding = registry.holdCanvasEdits(epicId, store);
  const session: CanvasRecordsSession = {
    epicId,
    artifactId,
    store,
    shown: true,
    end: () => {
      sessions.delete(session);
      stopFollowing();
      stopWatching?.();
      stopHolding();
      store.dispose();
    },
  };
  sessions.add(session);
  store.subscribe(() => endWhenDone(session));
  follow();
  return session;
}

function endWhenDone(session: CanvasRecordsSession): void {
  if (session.shown) return;
  if (isCanvasDeleted(session)) session.store.discardUnsentEdits();
  if (!session.store.hasUnsentEdits()) session.end();
}

/**
 * Edits of a deleted canvas have no target left. A canvas the task's list only
 * lacks may be one its current peer does not know yet.
 */
function isCanvasDeleted({
  epicId,
  artifactId,
}: CanvasRecordsSession): boolean {
  const task = getOpenEpicRegistry().peek(epicId)?.store.getState();
  return (
    task !== undefined &&
    !Object.hasOwn(task.artifacts.byId, artifactId) &&
    Object.hasOwn(task.deletedArtifacts.byId, artifactId)
  );
}
