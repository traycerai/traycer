import type {
  ChatLoadRangeRequest,
  ChatLocateRowResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { chatBoundAtRestV10 } from "@traycer/protocol/host/chat/bound-at-rest";
import type {
  OpenViewBinding,
  OpenViewCut,
} from "@traycer/protocol/host/open-view";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { TranscriptRowLocator } from "@traycer/protocol/persistence/chat-transcript/locate-row";
import {
  PoolChatHandshakeChanged,
  type ChatStreamCallbacks,
} from "./chat-stream-client";
import type { IStreamClient } from "./i-stream-client";
import type { IStreamSession, StreamFrameEnvelope } from "./i-stream-session";
import type { OpenViewClient } from "./open-view-client";

interface BoundOptions {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  readonly opening: Pick<
    OpenViewClient,
    "binding" | "permits" | "hasPainted" | "confirmApplied" | "close"
  >;
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly subscriberId: string;
  readonly callbacks: Pick<
    ChatStreamCallbacks,
    | "onWindowedSnapshot"
    | "onSkeletonChunk"
    | "onAccumulatedChanges"
    | "onRange"
    | "onConnectionStatus"
    | "requiredPoolStreamHandshake"
    | "refusedPoolStreamHandshake"
    | "onPoolStreamHandshake"
  >;
  readonly isApplied: (cut: OpenViewCut) => boolean;
}

/** One published reader. A lost connection requires a fresh reservation. */
export class ChatBoundAtRestClient {
  private readonly session: IStreamSession;
  private readonly binding: OpenViewBinding;
  private closed = false;
  private revision: string | null = null;
  private accumulated = false;
  private skeletonEnd = 0;
  private skeletonComplete = false;
  private epoch = -1;
  private rowCount = 0;
  private locateId = 0;
  private readonly pending = new Map<
    string,
    (answer: ChatLocateRowResponse | "advanced") => void
  >();

  constructor(private readonly options: BoundOptions) {
    const { client, opening, callbacks, epicId, chatId, ownerUserId } = options;
    const binding = opening.binding;
    const ready = client.getReadyPoolStreamHandshake?.();
    if (
      !binding ||
      !client.subscribeAtVersion ||
      (callbacks.requiredPoolStreamHandshake !== undefined &&
        ready !== callbacks.requiredPoolStreamHandshake) ||
      (callbacks.refusedPoolStreamHandshake !== undefined &&
        ready === callbacks.refusedPoolStreamHandshake)
    ) {
      throw new PoolChatHandshakeChanged();
    }
    this.binding = binding;
    this.session = client.subscribeAtVersion(
      chatBoundAtRestV10.method,
      chatBoundAtRestV10.schemaVersion,
      { epicId, chatId, ownerUserId, opening: binding },
    );
    // A transport can replay a status or a frame during registration. Let
    // the caller bind its reducer to this subscriber before that replay.
    let constructing = true;
    const dispatch = (callback: () => void) => {
      if (constructing) queueMicrotask(callback);
      else callback();
    };
    this.session.onServerFrame((envelope, bytes) =>
      dispatch(() => {
        if (this.closed) return;
        if (bytes !== null || !this.current()) {
          this.close();
          return;
        }
        this.receive(envelope);
      }),
    );
    this.session.onStatusChange((status, reason, retry, continuity) =>
      dispatch(() => {
        if (this.closed) return;
        const handshake = this.session.getPoolStreamHandshake?.();
        if (handshake) callbacks.onPoolStreamHandshake?.(handshake);
        if (status === "reconnecting" || status === "closed") this.close();
        callbacks.onConnectionStatus(status, reason, retry, continuity);
      }),
    );
    constructing = false;
  }

  private current(): boolean {
    const { opening } = this.options;
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      !this.closed &&
      version?.major === 1 &&
      version.minor === 0 &&
      opening.binding?.attemptId === this.binding.attemptId &&
      opening.binding.viewId === this.binding.viewId &&
      opening.permits()
    );
  }

  private receive(envelope: StreamFrameEnvelope): void {
    const parsed = chatBoundAtRestV10.serverFrameSchema.safeParse(envelope);
    if (!parsed.success) return this.close();
    const frame = parsed.data;
    const { callbacks, opening, epicId, chatId, ownerUserId } = this.options;
    if (
      "epicId" in frame &&
      (frame.epicId !== epicId || frame.chatId !== chatId)
    )
      return this.close();
    switch (frame.kind) {
      case "pong":
        return;
      case "snapshot": {
        const { snapshot } = frame;
        const advanced =
          this.revision !== null && this.revision !== frame.revision;
        if (
          snapshot.access.ownerUserId !== ownerUserId ||
          snapshot.chat.userId !== ownerUserId ||
          snapshot.chat.id !== chatId ||
          !snapshot.tail.rowIds ||
          snapshot.tail.fromOrdinal + snapshot.tail.rowIds.length !==
            snapshot.rowCount ||
          snapshot.tail.incompleteRowIds?.length ||
          (advanced &&
            !(
              opening.hasPainted() &&
              snapshot.transcriptEpoch === this.epoch &&
              snapshot.rowCount >= this.rowCount &&
              snapshot.indexRevision === null
            ))
        )
          return this.close();
        this.revision = frame.revision;
        this.epoch = snapshot.transcriptEpoch;
        this.rowCount = snapshot.rowCount;
        this.skeletonEnd = 0;
        this.skeletonComplete = false;
        this.accumulated = false;
        this.retireLocates(advanced);
        callbacks.onWindowedSnapshot(frame);
        return;
      }
      case "accumulatedChanges":
        if (
          frame.chunk.epoch !== this.epoch ||
          this.accumulated ||
          frame.chunk.fromIndex !== 0 ||
          !frame.chunk.isFinal ||
          frame.chunk.summaries.length !== 0
        )
          return this.close();
        callbacks.onAccumulatedChanges(frame);
        this.accumulated = true;
        return;
      case "skeletonChunk":
        if (
          !this.accumulated ||
          frame.chunk.epoch !== this.epoch ||
          frame.chunk.fromOrdinal !== this.skeletonEnd ||
          this.skeletonComplete
        )
          return this.close();
        this.skeletonEnd += frame.chunk.entries.length;
        if (
          this.skeletonEnd > this.rowCount ||
          (frame.chunk.isFinal && this.skeletonEnd !== this.rowCount)
        )
          return this.close();
        callbacks.onSkeletonChunk(frame);
        this.skeletonComplete = frame.chunk.isFinal;
        return;
      case "range":
        if (frame.range.epoch === this.epoch) callbacks.onRange(frame);
        return;
      case "located":
        this.pending.get(frame.requestId)?.(
          frame.answer.found &&
            (frame.answer.epoch !== this.epoch ||
              frame.answer.ordinal >= this.rowCount)
            ? { found: false }
            : frame.answer,
        );
        return;
      case "openViewConfirmed":
        if (
          frame.binding.viewId === this.binding.viewId &&
          frame.binding.attemptId === this.binding.attemptId &&
          frame.readId === null &&
          frame.subscriberId === this.options.subscriberId &&
          this.skeletonComplete &&
          this.revision === frame.cut.revision &&
          frame.cut.empty === (this.rowCount === 0) &&
          (frame.cut.empty
            ? frame.cut.anchorOrdinal === undefined
            : frame.cut.anchorOrdinal !== undefined &&
              frame.cut.anchorOrdinal < this.rowCount) &&
          this.current()
        )
          opening.confirmApplied(frame, () => {
            this.options.isApplied(frame.cut);
          });
        return;
    }
  }

  private send(frame: StreamFrameEnvelope): void {
    if (this.current())
      this.session.sendClientFrame(
        guardHostDispatch(
          frame,
          () =>
            this.current() &&
            (frame.kind !== "locate" ||
              (typeof frame.requestId === "string" &&
                this.pending.has(frame.requestId))),
        ),
        null,
      );
  }

  requestTranscriptRange(request: ChatLoadRangeRequest): void {
    if (request.epoch !== this.epoch) return;
    this.send({ kind: "loadRange", hasBinaryPayload: false, request });
  }

  requestResnapshot(): void {
    this.skeletonComplete = false;
    this.retireLocates(false);
    this.send({ kind: "resnapshot", hasBinaryPayload: false });
  }

  locate(target: TranscriptRowLocator): Promise<ChatLocateRowResponse> {
    if (!this.current() || this.revision === null)
      return Promise.resolve({ found: false });
    return new Promise((resolve) => {
      let requestId: string;
      const timer = setTimeout(
        () => this.pending.get(requestId)?.({ found: false }),
        30_000,
      );
      // A live successor retires the old request. Ask once under the new
      // snapshot with a distinct id, within the original jump's deadline.
      const ask = (canRetry: boolean): void => {
        requestId = String(++this.locateId);
        this.pending.set(requestId, (answer) => {
          this.pending.delete(requestId);
          if (answer === "advanced" && canRetry) return ask(false);
          clearTimeout(timer);
          resolve(answer === "advanced" ? { found: false } : answer);
        });
        this.send({
          kind: "locate",
          hasBinaryPayload: false,
          requestId,
          target,
        });
      };
      ask(true);
    });
  }

  private retireLocates(advanced: boolean): void {
    for (const id of [...this.pending.keys()])
      this.pending.get(id)?.(advanced ? "advanced" : { found: false });
  }

  // A published view never dispatches or buffers an action.
  sendAction(): void {}
  sameTurnSteeringProtocolSupported(): boolean {
    return false;
  }
  draftBlobBridgeSupported(): boolean {
    return false;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.retireLocates(false);
    this.session.close();
    this.options.opening.close();
  }
}
