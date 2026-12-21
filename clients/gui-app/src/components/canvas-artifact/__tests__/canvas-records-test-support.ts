import type {
  IStreamSession,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import type {
  CanvasSubscribeOpenRequestV10,
  CanvasSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

export interface CanvasTestSession {
  readonly method: string;
  readonly params: CanvasSubscribeOpenRequestV10;
  readonly sent: StreamFrameEnvelope[];
  readonly emit: (frame: CanvasSubscribeServerFrameV10) => void;
  readonly transition: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
    reason: StreamCloseReason | null,
  ) => void;
  readonly setHostAttached: (attached: boolean) => void;
  readonly attachmentListenerCount: () => number;
  hostAttached: boolean;
  closed: boolean;
  frameHandler: Parameters<IStreamSession["onServerFrame"]>[0] | null;
  statusHandler: StatusChangeHandler | null;
}

export function createCanvasStreamClient(): {
  readonly client: CanvasStreamClient;
  readonly sessions: CanvasTestSession[];
  readonly replayStatus: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
    reason: StreamCloseReason | null,
  ) => void;
} {
  const sessions: CanvasTestSession[] = [];
  let replay: {
    readonly status: StreamConnectionStatus;
    readonly continuity: StreamContinuity;
    readonly reason: StreamCloseReason | null;
  } | null = null;
  const client: CanvasStreamClient = {
    subscribe: (method, params): IStreamSession => {
      const attachmentListeners = new Set<() => void>();
      const session: CanvasTestSession = {
        method,
        params,
        sent: [],
        frameHandler: null,
        statusHandler: null,
        hostAttached: true,
        emit: (frame) => {
          session.frameHandler?.(frame, null);
        },
        transition: (status, continuity, reason) => {
          session.statusHandler?.(status, reason, null, continuity);
        },
        setHostAttached: (attached) => {
          if (session.hostAttached === attached) return;
          session.hostAttached = attached;
          for (const listener of attachmentListeners) listener();
        },
        attachmentListenerCount: () => attachmentListeners.size,
        closed: false,
      };
      sessions.push(session);
      return {
        hostAttachment: {
          isHostAttached: () => session.hostAttached,
          subscribeAttachmentChange: (listener) => {
            attachmentListeners.add(listener);
            return () => {
              attachmentListeners.delete(listener);
            };
          },
        },
        sendClientFrame: (frame) => {
          session.sent.push(frame);
        },
        onServerFrame: (handler) => {
          session.frameHandler = handler;
        },
        onStatusChange: (handler) => {
          session.statusHandler = handler;
          if (replay !== null)
            handler(replay.status, replay.reason, null, replay.continuity);
        },
        requestReconnect: () => undefined,
        hasSentOpenRequest: () => true,
        getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
        close: () => {
          session.closed = true;
        },
      };
    },
  };
  return {
    client,
    sessions,
    replayStatus: (status, continuity, reason) => {
      replay = { status, continuity, reason };
    },
  };
}

export function canvasSnapshot(
  title: string,
  readOnly: boolean,
): CanvasSubscribeServerFrameV10 {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    artifactId: "art-1",
    snapshot: {
      v: 1,
      title,
      pages: [{ id: "p1", name: "Flow", pos: "a0" }],
      boards: {
        "boards/overview.html": {
          x: 20,
          y: 30,
          w: 400,
          h: 300,
          pos: "a0",
          page: "p1",
        },
      },
      order: ["boards/overview.html"],
      notes: {
        n1: {
          type: "sticky",
          x: 40,
          y: 50,
          w: 180,
          h: 100,
          text: "Keep the first step simple",
          page: "p1",
        },
      },
      extra: {},
    },
    canUndo: false,
    canRedo: false,
    revision: 1,
    byteLength: 128,
    tooLarge: false,
    readOnly,
  };
}
