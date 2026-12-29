import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "@traycer/protocol/host-transport/stream-session";
import type { CanvasSubscribeOpenRequestV11 } from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type {
  CanvasRemoteCursor,
  CanvasRemoteDrag,
} from "../canvas-layout-store";
import {
  RecordsCanvasLayoutStore,
  type CanvasStreamClient,
} from "../records-canvas-layout-store";

export type SentFrame = {
  readonly kind: string;
  readonly [key: string]: unknown;
};

export class FakeOpen {
  readonly sent: SentFrame[] = [];
  closed = false;
  restoreEpoch = "store";
  private onFrame: ServerFrameHandler = () => {};
  private onStatus: StatusChangeHandler = () => {};

  constructor(
    private readonly minor: number,
    readonly params: () => CanvasSubscribeOpenRequestV11,
  ) {}

  readonly session: IStreamSession = {
    sendClientFrame: (frame) => {
      this.sent.push(frame);
    },
    onServerFrame: (handler) => {
      this.onFrame = handler;
    },
    onStatusChange: (handler) => {
      this.onStatus = handler;
    },
    requestReconnect: () => {},
    hasSentOpenRequest: () => true,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: this.minor }),
    close: () => {
      this.closed = true;
    },
  };

  status(...change: Parameters<StatusChangeHandler>): void {
    this.onStatus(...change);
  }

  /** The peer ends the stream as retryable, and the transport dials it again. */
  recordsUnavailable(): void {
    this.onStatus(
      "reconnecting",
      null,
      {
        code: "CANVAS_RECORDS_UNAVAILABLE",
        reason: "The canvas cannot be read now",
        retryable: true,
        incompatibleMethods: [],
        upgradeGuidance: null,
      },
      null,
    );
  }

  snapshot(
    layout: CanvasLayoutSnapshot,
    position: number,
    answeredEditSeq: number,
  ): void {
    this.serve(layout, position, {
      answeredEditSeq,
      savedEditSeq: answeredEditSeq,
      readOnly: false,
    });
  }

  /** A computer that is offline: it has saved edits it cannot answer yet. */
  savedSnapshot(
    layout: CanvasLayoutSnapshot,
    position: number,
    savedEditSeq: number,
  ): void {
    this.serve(layout, position, {
      answeredEditSeq: 0,
      savedEditSeq,
      readOnly: false,
    });
  }

  /** What the peer sends a person who may only look. */
  readOnlySnapshot(layout: CanvasLayoutSnapshot, position: number): void {
    this.serve(layout, position, {
      answeredEditSeq: 0,
      savedEditSeq: 0,
      readOnly: true,
    });
  }

  private serve(
    layout: CanvasLayoutSnapshot,
    position: number,
    {
      answeredEditSeq,
      savedEditSeq,
      readOnly,
    }: {
      readonly answeredEditSeq: number;
      readonly savedEditSeq: number;
      readonly readOnly: boolean;
    },
  ): void {
    this.onFrame(
      {
        kind: "snapshot",
        hasBinaryPayload: false,
        artifactId: "canvas",
        snapshot: layout,
        canUndo: true,
        canRedo: false,
        revision: 1,
        byteLength: 10,
        tooLarge: false,
        readOnly,
        ...(this.minor === 0
          ? {}
          : {
              position,
              answeredEditSeq,
              savedEditSeq,
              restoreEpoch: this.restoreEpoch,
            }),
      },
      null,
    );
  }

  /** Every cursor other views have on this canvas, each from a view of its own. */
  cursors(
    cursors: readonly Pick<CanvasRemoteCursor, "page" | "x" | "y" | "user">[],
  ): void {
    this.onFrame(
      {
        kind: "presence",
        hasBinaryPayload: false,
        artifactId: "canvas",
        cursors: cursors.map((cursor, view) => ({
          ...cursor,
          hostId: "other",
          local: false,
          sessionId: `other-${String(view)}`,
          updatedAtMs: 1,
        })),
        drags: [],
      },
      null,
    );
  }

  /** The only drag another person has on this canvas. */
  drag(drag: Pick<CanvasRemoteDrag, "page" | "items" | "user">): void {
    this.onFrame(
      {
        kind: "presence",
        hasBinaryPayload: false,
        artifactId: "canvas",
        cursors: [],
        drags: [
          {
            ...drag,
            hostId: "other",
            local: false,
            sessionId: "other",
            updatedAtMs: 1,
          },
        ],
      },
      null,
    );
  }

  refuse(editSeq: number): void {
    this.onFrame(
      {
        kind: "writeRefused",
        hasBinaryPayload: false,
        artifactId: "canvas",
        reason: "tooLarge",
        commandKind: "updateNote",
        auto: false,
        message: "Too large",
        editSeq,
      },
      null,
    );
  }

  edits(): SentFrame[] {
    return this.sent.filter((frame) => !frame.kind.startsWith("presence."));
  }
}

export class FakePeer implements CanvasStreamClient {
  readonly opens: FakeOpen[] = [];
  readonly client: CanvasStreamClient = this;
  constructor(
    private readonly minor: number,
    readonly hostId: string,
  ) {}
  subscribeWithParamsProvider(
    _method: "canvas.subscribe",
    params: () => CanvasSubscribeOpenRequestV11,
  ): IStreamSession {
    const open = new FakeOpen(this.minor, params);
    this.opens.push(open);
    return open.session;
  }
  get last(): FakeOpen {
    const open = this.opens.at(-1);
    if (open === undefined) throw new Error("The peer was never opened");
    return open;
  }
}

export function layout(
  notes: CanvasLayoutSnapshot["notes"],
  boards: CanvasLayoutSnapshot["boards"],
): CanvasLayoutSnapshot {
  return {
    v: 1,
    title: "",
    pages: [],
    boards,
    notes,
    order: Object.keys(boards),
    extra: {},
  };
}
export const NOTE = { n: { type: "sticky" as const, x: 0, y: 0, text: "old" } };
export const BOARD = { "a.html": { x: 0, y: 0, w: 100, h: 100, pos: "V" } };

/** A store's ids, and the canvas its peer sends it first. */
export interface CanvasOpening {
  readonly epicId: string;
  readonly artifactId: string;
  readonly first: CanvasLayoutSnapshot;
  readonly position: number;
}

export const NOTE_AND_BOARD: CanvasOpening = {
  epicId: "task",
  artifactId: "canvas",
  first: layout(NOTE, BOARD),
  position: 10,
};

export function openOn(
  peer: FakePeer,
  opening: CanvasOpening,
): RecordsCanvasLayoutStore {
  const store = new RecordsCanvasLayoutStore(
    opening.epicId,
    opening.artifactId,
  );
  store.setPeer(peer);
  peer.last.snapshot(opening.first, opening.position, 0);
  return store;
}
