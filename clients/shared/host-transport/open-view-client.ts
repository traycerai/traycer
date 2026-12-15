import type { TimerHandle } from "@traycer/protocol/host-transport/timers";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import {
  epicOpenViewV10,
  openViewConfirmationSchema,
  openViewServerFrameSchema,
  type OpenViewBinding,
  type OpenViewClientFrame,
  type OpenViewConfirmation,
  type OpenViewCut,
  type OpenViewRead,
  type OpenViewRequest,
  type OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { IStreamClient } from "./i-stream-client";
import {
  isIncompatibleCloseForMethod,
  type IStreamSession,
  type StreamCloseReason,
} from "./i-stream-session";

export type OpenViewEvent = Exclude<
  OpenViewServerFrame,
  { kind: "closed" | "prepared" }
>;
type Reason = Extract<OpenViewServerFrame, { kind: "closed" }>["reason"];
type Reservation = Extract<OpenViewEvent, { kind: "reserved" }>;
type Grant = Extract<OpenViewEvent, { kind: "granted" }>;

interface Options {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  readonly request: OpenViewRequest;
  readonly onEvent: (event: OpenViewEvent) => void;
  readonly onClose: (
    reason: Reason,
    hostUpdate: FatalErrorDetails | null,
  ) => void;
}

/** A transport reconnect is a new decision. Never replay an old binding. */
export class OpenViewClient {
  private session: IStreamSession | null = null;
  private reservation: Reservation | null = null;
  private grant: Grant | null = null;
  private closed = false;
  private requested = performance.now();
  private proofRequested = false;
  private deadline = 0;
  private sequence = 0;
  private window = 0;
  private offer: string | null = null;
  private pendingRead: OpenViewRead | null = null;
  private staged = false;
  private confirmation: OpenViewConfirmation | null = null;
  private pendingResync: Extract<OpenViewEvent, { kind: "resync" }> | null =
    null;
  private paintedId: string | null = null;
  private ready = false;
  private writable = false;
  private expiry: TimerHandle | undefined;
  private renewal: TimerHandle | undefined;

  constructor(private readonly options: Options) {
    const { client, request } = options;
    if (!client.subscribeAtVersion) {
      queueMicrotask(() => this.end("unsupported", null));
      return;
    }
    try {
      const session = client.subscribeAtVersion(
        epicOpenViewV10.method,
        epicOpenViewV10.schemaVersion,
        request,
      );
      this.session = session;
      // An already refused or local session can synchronously replay callbacks
      // during registration, before the pane holds this client.
      let constructing = true;
      const deliver = (callback: () => void) => {
        if (constructing) queueMicrotask(callback);
        else callback();
      };
      session.onServerFrame((frame, bytes) =>
        deliver(() => {
          if (this.closed) return;
          const result = openViewServerFrameSchema.safeParse(frame);
          const version = session.getNegotiatedSchemaVersion();
          if (
            bytes !== null ||
            !result.success ||
            version?.major !== 1 ||
            version.minor !== 0
          )
            return this.close();
          this.receive(result.data);
        }),
      );
      session.onStatusChange((status, reason) => {
        if (status !== "closed" && status !== "reconnecting") return;
        deliver(() => this.disconnected(reason, epicOpenViewV10.method));
      });
      constructing = false;
    } catch {
      queueMicrotask(() => this.close());
    }
  }

  get binding(): OpenViewBinding | null {
    return this.reservation?.binding ?? null;
  }
  get openingWindow(): number {
    return this.window;
  }
  permits(): boolean {
    return (
      !this.closed && this.grant !== null && performance.now() < this.deadline
    );
  }
  hasPainted(): boolean {
    return this.paintedId !== null && this.permits();
  }
  hasCurrentConfirmation(cut: OpenViewCut): boolean {
    const current = this.confirmation?.cut;
    return (
      this.permits() &&
      current !== undefined &&
      current.revision === cut.revision &&
      current.anchor === cut.anchor &&
      current.window === cut.window &&
      current.empty === cut.empty &&
      current.anchorOrdinal === cut.anchorOrdinal
    );
  }
  isReady(): boolean {
    return this.ready && this.permits();
  }
  canAct(): boolean {
    return this.writable && this.isReady();
  }

  private matches(binding: OpenViewBinding): boolean {
    return (
      this.binding?.attemptId === binding.attemptId &&
      this.binding.viewId === binding.viewId
    );
  }
  private send(frame: OpenViewClientFrame): void {
    if (!this.permits()) return this.close();
    this.session?.sendClientFrame(
      guardHostDispatch(frame, () => this.permits()),
      null,
    );
  }
  private receive(frame: OpenViewServerFrame): void {
    if (frame.kind === "closed") return this.end(frame.reason, null);
    if (frame.kind === "reserved") {
      if (
        this.reservation ||
        (frame.preview === 1 && this.options.request.preview !== 1)
      )
        return this.close();
      this.reservation = frame;
    } else {
      if (!this.matches(frame.binding)) return this.close();
      if (frame.kind === "prepared") {
        const { resource } = this.options.request;
        if (
          this.grant ||
          this.proofRequested ||
          resource.kind !== "chat" ||
          resource.publicId === null
        )
          return this.close();
        this.proofRequested = true;
        // Ordinary public-id preparation can outlast a whole grant term.
        // Start a conservative round trip only once the source proves birth.
        this.requested = performance.now();
        const check: OpenViewClientFrame = {
          kind: "check",
          hasBinaryPayload: false,
          binding: frame.binding,
        };
        this.session?.sendClientFrame(
          guardHostDispatch(check, () => !this.closed && !this.grant),
          null,
        );
        return;
      }
      if (frame.kind === "granted") {
        const { home, environmentId, hostId, resource } = this.options.request;
        const split = home.kind === "local" && home.hostId !== hostId;
        if (
          (home.kind !== "resolve" &&
            (home.kind !== frame.home.kind ||
              (home.kind === "local" &&
                frame.home.kind === "local" &&
                (home.generation !== frame.home.generation ||
                  home.hostId !== frame.home.hostId)))) ||
          (!split &&
            home.kind !== "resolve" &&
            !(home.kind === "cloud" && environmentId === null) &&
            environmentId !== frame.environmentId) ||
          (frame.canDraft && resource.kind !== "chat")
        )
          return this.close();
        if (
          this.grant &&
          (!this.permits() ||
            this.grant.sequence >= frame.sequence ||
            this.grant.canDraft !== frame.canDraft ||
            this.grant.environmentId !== frame.environmentId ||
            JSON.stringify(this.grant.home) !== JSON.stringify(frame.home))
        )
          return this.close();
        const deadline = this.requested + frame.remainingMs;
        const left = deadline - performance.now();
        if (frame.sequence !== this.sequence || left <= 0) return this.close();
        this.deadline = deadline;
        this.grant = frame;
        clearTimeout(this.expiry);
        this.expiry = setTimeout(() => this.close(), left);
        this.renewal = setTimeout(() => {
          this.requested = performance.now();
          this.send({
            kind: "renew",
            binding: frame.binding,
            sequence: ++this.sequence,
            hasBinaryPayload: false,
          });
        }, left / 2);
        // A synchronous source may dispatch data from the admitted callback.
        this.options.onEvent(frame);
        if (!this.closed && frame.sequence === 0)
          this.send({
            kind: "admitted",
            binding: frame.binding,
            sequence: 0,
            hasBinaryPayload: false,
          });
        return;
      } else {
        if (!this.permits()) return this.close();
        switch (frame.kind) {
          case "offer": {
            const resource = this.options.request.resource.kind;
            const expected =
              resource === "browser" || resource === "simulator"
                ? "lastView"
                : resource === "published"
                  ? "chat"
                  : resource;
            if (frame.page.content.kind !== expected) return this.close();
            if (
              this.reservation?.preview !== 1 ||
              this.confirmation ||
              this.offer ||
              frame.page.cut.window !== this.window
            )
              return;
            this.offer = frame.offerId;
            break;
          }
          case "absent":
            if (this.ready || frame.window !== this.window) return;
            break;
          case "read":
            if (
              this.confirmation ||
              this.pendingRead ||
              frame.read.readId !== this.reservation?.readId ||
              frame.read.cut.window > this.window ||
              frame.material.kind !== this.options.request.resource.kind
            )
              return;
            this.pendingRead = frame.read;
            break;
          case "confirmed": {
            const cut = this.pendingRead?.cut;
            const actual = frame.confirmation.cut;
            if (
              !cut ||
              !this.staged ||
              frame.confirmation.readId !== this.pendingRead?.readId ||
              actual.revision !== cut.revision ||
              actual.empty !== cut.empty ||
              actual.anchor !== cut.anchor ||
              actual.anchorOrdinal !== cut.anchorOrdinal
            )
              return;
            this.accept(frame.confirmation, undefined);
            return;
          }
          case "ready":
            if (
              !this.confirmation ||
              frame.confirmationId !== this.paintedId ||
              this.ready
            )
              return;
            this.ready = true;
            this.writable = frame.canWrite;
            this.pendingRead = null;
            break;
          case "resync":
            this.pendingResync = frame;
            if (this.confirmation) return this.answerResync(this.confirmation);
            if (frame.confirmationId !== undefined) return;
            this.pendingRead = null;
            this.staged = false;
            break;
        }
      }
    }
    if (!this.closed) this.options.onEvent(frame);
  }

  /** Called by the ordinary stream after applying its ordered material. */
  confirm(frame: OpenViewConfirmation): void {
    this.confirmApplied(frame, undefined);
  }

  confirmApplied(
    frame: OpenViewConfirmation,
    onApplied: ((frame: OpenViewConfirmation) => void) | undefined,
  ): void {
    const result = openViewConfirmationSchema.safeParse(frame);
    if (result.success && result.data.readId === null)
      this.accept(result.data, onApplied);
  }
  private accept(
    frame: OpenViewConfirmation,
    onApplied: ((frame: OpenViewConfirmation) => void) | undefined,
  ): void {
    if (
      !this.permits() ||
      this.offer ||
      this.confirmation ||
      !this.matches(frame.binding) ||
      frame.subscriberId !== this.reservation?.subscriberId ||
      frame.readId !== this.reservation.readId ||
      frame.cut.window !== this.window
    )
      return;
    this.confirmation = frame;
    onApplied?.(frame);
    if (this.closed || this.confirmation !== frame) return;
    this.options.onEvent({
      kind: "confirmed",
      binding: frame.binding,
      hasBinaryPayload: false,
      confirmation: frame,
    });
    // The control request can overtake the ordinary stream's barrier.
    if (this.confirmation === frame) this.answerResync(frame);
  }
  private answerResync(confirmation: OpenViewConfirmation): void {
    const request = this.pendingResync;
    this.pendingResync = null;
    if (
      !request ||
      this.ready ||
      (request.confirmationId !== undefined &&
        request.confirmationId !== confirmation.confirmationId)
    )
      return;
    if (this.paintedId === confirmation.confirmationId)
      return this.sendPainted(confirmation);
    this.send({
      kind: "received",
      binding: confirmation.binding,
      hasBinaryPayload: false,
      confirmation,
    });
  }
  receipt(offerId: string, installed: boolean): void {
    if (!this.binding || this.offer !== offerId) return;
    this.offer = null;
    this.send({
      kind: "receipt",
      binding: this.binding,
      hasBinaryPayload: false,
      offerId,
      installed,
    });
  }
  page(cursor: string): void {
    if (!this.binding || this.offer || this.paintedId) return;
    this.confirmation = null;
    // A material request still needs the next accepted window's receipt.
    if (this.pendingResync?.confirmationId !== undefined)
      this.pendingResync = null;
    this.send({
      kind: "page",
      binding: this.binding,
      hasBinaryPayload: false,
      cursor,
      window: ++this.window,
    });
  }
  anchor(anchor: string): void {
    if (!this.binding || this.offer || this.paintedId) return;
    this.confirmation = null;
    if (this.pendingResync?.confirmationId !== undefined)
      this.pendingResync = null;
    this.send({
      kind: "anchor",
      binding: this.binding,
      hasBinaryPayload: false,
      anchor,
      window: ++this.window,
    });
  }
  installed(read: OpenViewRead): void {
    if (
      !this.binding ||
      read !== this.pendingRead ||
      this.staged ||
      this.confirmation
    )
      return;
    this.staged = true;
    this.send({
      kind: "installed",
      binding: this.binding,
      hasBinaryPayload: false,
      read: { ...read, cut: { ...read.cut, window: this.window } },
    });
  }
  painted(confirmation: OpenViewConfirmation): void {
    if (!this.binding || confirmation !== this.confirmation || this.paintedId)
      return;
    this.pendingResync = null;
    this.paintedId = confirmation.confirmationId;
    this.sendPainted(confirmation);
  }

  private sendPainted(confirmation: OpenViewConfirmation): void {
    this.send({
      kind: "painted",
      binding: confirmation.binding,
      hasBinaryPayload: false,
      confirmation,
    });
  }
  disconnected(reason: StreamCloseReason | null, method: string): void {
    const details = reason?.kind === "fatalError" ? reason.details : null;
    const code = details?.code;
    // A public-ID open can hit the store format check before its first
    // grant. Teardown disposes the ordinary chat store synchronously.
    if (
      details?.code === HOST_OLDER_THAN_DATA_FATAL_CODE &&
      details.retryable !== true &&
      (method === "chat.subscribe" || method === epicOpenViewV10.method) &&
      this.reservation &&
      this.options.request.resource.kind === "chat" &&
      this.options.request.hostId !== null &&
      (!this.grant || this.permits())
    )
      return this.end("unavailable", details);
    this.end(
      code === "OPEN_VIEW_withdrawn"
        ? "withdrawn"
        : code === "OPEN_VIEW_terminalEnded"
          ? "terminalEnded"
          : code === "OPEN_VIEW_unsupported" ||
              code === "STREAM_METHOD_NOT_FOUND" ||
              code === "STREAM_CONTRACT_NOT_FOUND" ||
              isIncompatibleCloseForMethod(reason, method)
            ? "unsupported"
            : "unavailable",
      null,
    );
  }
  close(): void {
    this.end("unavailable", null);
  }
  private end(reason: Reason, hostUpdate: FatalErrorDetails | null): void {
    if (this.closed) return;
    if (
      reason === "terminalEnded" &&
      (!this.permits() || this.options.request.resource.kind !== "terminal")
    )
      reason = "unavailable";
    this.closed = true;
    clearTimeout(this.expiry);
    clearTimeout(this.renewal);
    this.reservation = null;
    this.grant = null;
    this.pendingRead = null;
    this.confirmation = null;
    this.pendingResync = null;
    this.session?.close();
    this.options.onClose(reason, hostUpdate);
  }
}
