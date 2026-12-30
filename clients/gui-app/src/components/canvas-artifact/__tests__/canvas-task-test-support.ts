import type {
  CanvasEditsOwner,
  OpenEpicSessionRegistry,
} from "@/stores/epics/open-epic/session-registry";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

interface CanvasTaskPeer {
  readonly hostId: string;
  readonly client: CanvasStreamClient;
}

const follow = new Set<() => void>();
const taskListeners = new Set<() => void>();
const opened = new Set<CanvasEditsOwner>();

/** The open task behind a canvas: who serves it, and which artifacts it has. */
export const canvasTask = {
  peer: null as CanvasTaskPeer | null,
  artifacts: {} as Record<string, object>,
  deletedArtifacts: {} as Record<string, object>,
  /** Where canvases hold their unsent edits. Null for a test that does not ask. */
  registry: null as OpenEpicSessionRegistry | null,
  /** Unsent edits outlive a closed canvas, so a test also has to lose them. */
  reset(): void {
    for (const canvas of opened) canvas.discardUnsentEdits();
    opened.clear();
    canvasTask.artifacts = { canvas: {}, "art-1": {} };
    canvasTask.deletedArtifacts = {};
    canvasTask.registry = null;
    canvasTask.serve(null);
  },
  /** Someone deletes the canvas, and the task's list of artifacts says so. */
  deleteCanvas(): void {
    delete canvasTask.artifacts.canvas;
    canvasTask.deletedArtifacts = { canvas: {} };
    canvasTask.changeTask();
  },
  changeTask(): void {
    for (const listener of [...taskListeners]) listener();
  },
  serve(peer: CanvasTaskPeer | null): void {
    canvasTask.peer = peer;
    for (const listener of [...follow]) listener();
  },
};

const handle = {
  store: {
    subscribe: (listener: () => void) => {
      taskListeners.add(listener);
      return () => taskListeners.delete(listener);
    },
    getState: () => ({
      artifacts: { byId: canvasTask.artifacts },
      deletedArtifacts: { byId: canvasTask.deletedArtifacts },
    }),
  },
};

/** What a test's `vi.mock` of the epic session registry takes over. */
export const canvasTaskRegistry = {
  getOpenEpicRegistry: () => ({
    peek: () => handle,
    nextByteEvictionGraceDeadlineMs: () =>
      canvasTask.registry?.nextByteEvictionGraceDeadlineMs() ?? null,
    liveHandles: () => canvasTask.registry?.liveHandles() ?? [],
    subscribe: (listener: () => void) => {
      follow.add(listener);
      const unsubscribe = canvasTask.registry?.subscribe(listener);
      return () => {
        follow.delete(listener);
        unsubscribe?.();
      };
    },
    holdCanvasEdits: (epicId: string, canvas: CanvasEditsOwner) => {
      opened.add(canvas);
      return (
        canvasTask.registry?.holdCanvasEdits(epicId, canvas) ??
        (() => undefined)
      );
    },
  }),
  epicHasUnsyncedEdits: (epicId: string) =>
    canvasTask.registry?.hasUnsyncedEdits(epicId) ?? false,
  handleStreamClients: { get: () => canvasTask.peer?.client },
  getEpicSessionHandleHostId: () => canvasTask.peer?.hostId ?? null,
};
