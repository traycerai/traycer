import type {
  IStreamSession,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { fromByteArray } from "react-native-quick-base64";
import type { SharedCommand } from "./types";

interface Entry {
  readonly session: IStreamSession;
  /** The page has not taken the last paced frame yet. */
  busy: boolean;
  /** Sends the newest paced frame since. An older one is not worth drawing. */
  held: (() => void) | null;
}

export interface RelaySource<Request> {
  readonly open: (request: Request) => IStreamSession;
  /** Frames that are whole pictures, so a late one can be skipped. */
  readonly paces: (frame: StreamFrameEnvelope) => boolean;
}

/** Holds a page's streams to the computer, which the page cannot open. */
export class StreamRelay<Request> {
  private readonly streams = new Map<number, Entry>();

  constructor(
    private readonly source: RelaySource<Request>,
    /** `bytes` is the frame's own as base64. */
    private readonly send: (
      command: SharedCommand,
      bytes: string | null,
    ) => void,
  ) {}

  open(stream: number, request: Request): void {
    const session = this.source.open(request);
    const entry: Entry = { session, busy: false, held: null };
    this.streams.set(stream, entry);
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (this.streams.get(stream) !== entry) return;
      this.flush(entry);
      this.send(
        {
          type: "streamStatus",
          stream,
          status,
          reason,
          retryCause,
          continuity,
          version: session.getNegotiatedSchemaVersion(),
        },
        null,
      );
    });
    session.onServerFrame((frame, bytes) => {
      if (this.streams.get(stream) !== entry) return;
      const paced = this.source.paces(frame);
      const deliver = () =>
        this.send(
          { type: "streamFrame", stream, frame, paced },
          bytes === null ? null : fromByteArray(bytes),
        );
      if (paced && entry.busy) {
        entry.held = deliver;
        return;
      }
      if (paced) entry.busy = true;
      else this.flush(entry);
      deliver();
    });
  }

  private flush(entry: Entry): void {
    const { held } = entry;
    entry.held = null;
    held?.();
  }

  taken(stream: number): void {
    const entry = this.streams.get(stream);
    if (entry === undefined) return;
    entry.busy = entry.held !== null;
    this.flush(entry);
  }

  frame(stream: number, frame: StreamFrameEnvelope): void {
    this.streams.get(stream)?.session.sendClientFrame(frame, null);
  }

  close(stream: number): void {
    const entry = this.streams.get(stream);
    this.streams.delete(stream);
    entry?.session.close();
  }

  closeAll(): void {
    for (const stream of this.streams.keys()) this.close(stream);
  }
}
