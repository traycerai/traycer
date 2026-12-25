import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  draftsSubscribeChangesV10,
  type DraftsChangeMark,
} from "@traycer/protocol/host/drafts/for-host";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

interface Position {
  readonly scopeId: string | null;
  readonly seq: number;
}

/**
 * This window's one `drafts.subscribeChanges` stream: it says when another
 * window or device changed one of the person's cloud drafts, so that the
 * drafts are listed again. It is open while a session of this window keeps
 * its drafts in the cloud.
 */
export class CloudDraftChanges {
  private client: IHostStreamClient<HostStreamRpcRegistry> | null = null;
  private viewerUserId: string | null = null;
  private stream: IStreamSession | null = null;
  private readonly followers = new Set<() => void>();
  private readonly observers = new Set<() => void>();
  /** What was announced or is this window's own; null while nothing tells. */
  private covered: Position | null = null;
  /** The last one the stream named. */
  private heard: Position | null = null;
  /** Where this window's own writes left the drafts, beyond `covered`. */
  private readonly ownMarks = new Map<number, string>();
  private ownWrites = 0;
  private viewerEpoch = 0;

  /** The client that reaches the pool as `viewerUserId`; null while none does. */
  setStreamClient(
    client: IHostStreamClient<HostStreamRpcRegistry> | null,
    viewerUserId: string | null,
  ): void {
    if (client === this.client && viewerUserId === this.viewerUserId) return;
    if (viewerUserId !== this.viewerUserId) {
      this.viewerEpoch += 1;
      this.ownWrites = 0;
    }
    this.client = client;
    this.viewerUserId = viewerUserId;
    this.close();
    this.reopen();
  }

  /** Whether a change is announced, so that nothing has to ask for it. */
  hasSignal(): boolean {
    return this.covered !== null;
  }

  /** The person's drafts scope, once the stream has named it. */
  scopeId(): string | null {
    return this.covered?.scopeId ?? null;
  }

  /** Calls `list` at every change, and keeps the stream open for it. */
  follow(list: () => void): () => void {
    this.followers.add(list);
    this.reopen();
    return () => {
      this.followers.delete(list);
      if (this.followers.size === 0) this.close();
    };
  }

  /** Calls `read` at every change that a stream opened by another caller names. */
  observe(read: () => void): () => void {
    this.observers.add(read);
    return () => {
      this.observers.delete(read);
    };
  }

  /** Opens the stream again if the pool ended it for good. */
  reopen(): void {
    if (
      this.client === null ||
      this.stream !== null ||
      this.followers.size === 0
    )
      return;
    const stream = this.client.subscribe("drafts.subscribeChanges", {});
    this.stream = stream;
    stream.onServerFrame((envelope) => {
      const frame =
        draftsSubscribeChangesV10.serverFrameSchema.safeParse(envelope);
      if (!frame.success || this.stream !== stream) return;
      this.heard = { scopeId: frame.data.scopeId, seq: frame.data.seq };
      this.settle();
    });
    stream.onStatusChange((status) => {
      if (this.stream !== stream || status === "open") return;
      // What changes from here on is not heard, so the next frame is news.
      this.forget();
      if (status === "closed") this.stream = null;
    });
  }

  /** Runs one of this window's own writes. What it moved is no news here. */
  async ownWrite<Answer>(
    write: () => Promise<Answer>,
    markOf: (answer: Answer) => DraftsChangeMark | null,
  ): Promise<Answer> {
    const epoch = this.viewerEpoch;
    this.ownWrites += 1;
    try {
      const answer = await write();
      if (this.viewerEpoch === epoch) {
        const mark = markOf(answer);
        if (
          mark !== null &&
          (this.covered === null ||
            mark.scopeId !== this.covered.scopeId ||
            mark.seq > this.covered.seq)
        ) {
          this.ownMarks.set(mark.seq, mark.scopeId);
        }
      }
      return answer;
    } finally {
      if (this.viewerEpoch === epoch) {
        this.ownWrites -= 1;
        this.settle();
      }
    }
  }

  private settle(): void {
    const { covered, heard } = this;
    if (heard === null) return;
    if (covered !== null && covered.scopeId === heard.scopeId) {
      if (heard.seq <= covered.seq) return;
      const others = heard.seq - covered.seq - this.ownBetween(covered, heard);
      // One of the writes in flight may be what moved it. Its answer tells.
      if (others > 0 && others <= this.ownWrites) return;
      this.cover(heard);
      if (others <= 0) return;
    } else this.cover(heard);
    for (const listener of [...this.followers, ...this.observers]) listener();
  }

  private ownBetween(covered: Position, heard: Position): number {
    let own = 0;
    for (const [seq, scopeId] of this.ownMarks) {
      if (scopeId === heard.scopeId && seq > covered.seq && seq <= heard.seq)
        own += 1;
    }
    return own;
  }

  private cover(position: Position): void {
    this.covered = position;
    for (const [seq, scopeId] of this.ownMarks) {
      if (scopeId !== position.scopeId || seq <= position.seq)
        this.ownMarks.delete(seq);
    }
  }

  private forget(): void {
    this.covered = null;
    this.heard = null;
    this.ownMarks.clear();
  }

  private close(): void {
    const { stream } = this;
    this.stream = null;
    this.forget();
    stream?.close();
  }
}

export const cloudDraftChanges = new CloudDraftChanges();
