import type {
  IStreamSession,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer/protocol/host-transport/stream-session";
import type {
  CanvasSubscribeOpenRequestV11,
  CanvasSubscribeServerFrameV10,
  CanvasSubscribeServerFrameV11,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

export interface CanvasTestSession {
  readonly method: string;
  readonly params: CanvasSubscribeOpenRequestV11;
  readonly sent: StreamFrameEnvelope[];
  readonly emit: (
    frame: CanvasSubscribeServerFrameV10 | CanvasSubscribeServerFrameV11,
  ) => void;
  readonly transition: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
    reason: StreamCloseReason | null,
  ) => void;
  closed: boolean;
  frameHandler: Parameters<IStreamSession["onServerFrame"]>[0] | null;
  statusHandler: StatusChangeHandler | null;
}

/** A peer that negotiated `canvas.subscribe` 1.`minor`. */
export function createCanvasStreamClient(minor: number): {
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
    subscribeWithParamsProvider: (method, params): IStreamSession => {
      const session: CanvasTestSession = {
        method,
        params: params(),
        sent: [],
        frameHandler: null,
        statusHandler: null,
        emit: (frame) => {
          session.frameHandler?.(frame, null);
        },
        transition: (status, continuity, reason) => {
          session.statusHandler?.(status, reason, null, continuity);
        },
        closed: false,
      };
      sessions.push(session);
      return {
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
        getNegotiatedSchemaVersion: () => ({ major: 1, minor }),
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
): Extract<CanvasSubscribeServerFrameV11, { kind: "snapshot" }> {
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
    position: 10,
    restoreEpoch: "store",
    answeredEditSeq: 0,
    savedEditSeq: 0,
    byteLength: 128,
    tooLarge: false,
    readOnly,
  };
}
