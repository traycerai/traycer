import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import {
  worktreeDeleteBatchTargetSchemaV15,
  worktreeDeleteBatchByPathServerFrameSchemaV15,
  type WorktreeDeleteBatchByPathOpenRequestV15,
  type WorktreeDeleteBatchByPathServerFrameV15,
  type WorktreeDeleteBatchOutputChannel,
  type WorktreeDeleteBatchPhase,
  type WorktreeDeleteDeclinedKind,
  type WorktreeDeletionSource,
  type WorktreeInsideRefusal,
} from "@traycer/protocol/host/worktree-delete-batch-stream";
import type { z } from "zod";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "./i-stream-session";
import { signalsBackoff } from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

/**
 * Typed handlers for one `worktree.deleteBatchByPath@1.0` command. Frames flow
 * server → client only (apart from the transport heartbeat), so there is no
 * upstream application API on the wrapper.
 */
export interface WorktreeDeleteBatchStreamCallbacks {
  readonly onTargetStarted: (
    worktreePath: string,
    hasTeardown: boolean,
  ) => void;
  readonly onTargetPhase: (
    worktreePath: string,
    phase: WorktreeDeleteBatchPhase,
  ) => void;
  readonly onTargetOutput: (
    worktreePath: string,
    channel: WorktreeDeleteBatchOutputChannel,
    chunk: string,
  ) => void;
  /**
   * Terminal for one target; `deleted` is its outcome. `declined` says why a
   * `deleted: false` target was left in place, and is `undefined` for a
   * deletion and for a host older than `@1.3`. `errorTail` is optional failure
   * detail from `@1.4`, absent for a successful deletion or an older host.
   */
  readonly onTargetComplete: (
    worktreePath: string,
    deleted: boolean,
    declined: WorktreeDeleteDeclinedKind | undefined,
    errorTail: string | undefined,
  ) => void;
  /** Terminal for one target; the host declined or the removal threw. */
  readonly onTargetFailed: (
    worktreePath: string,
    reason: string,
    details: {
      readonly holders: readonly WorktreeBusyHolder[] | undefined;
      readonly code: "WORKTREE_BUSY" | "WORKTREE_INSIDE" | undefined;
      /** All worktrees inside this one, including those already approved for deletion. */
      readonly inside: WorktreeInsideRefusal | undefined;
      readonly errorTail: string | undefined;
    },
  ) => void;
  /** Terminal for the COMMAND, after every target settled. */
  readonly onCommandComplete: (counts: {
    readonly requestedCount: number;
    readonly deletedCount: number;
    readonly failedCount: number;
  }) => void;
  /** The host rejected the command before any target ran. */
  readonly onCommandFailed: (reason: string) => void;
  /** Connection-status changes. */
  readonly onConnectionStatus: (
    change: WorktreeDeleteBatchConnectionStatus,
  ) => void;
  /**
   * The transport put this command's session on a delayed redial or
   * re-attach: it entered backoff. A `reconnecting` it follows at once with
   * its next dial does not. `startSent` as on `onConnectionStatus`.
   */
  readonly onBackoffEntered: (startSent: boolean) => void;
}

/** One connection-status transition of a deletion command's stream. */
export interface WorktreeDeleteBatchConnectionStatus {
  readonly status: StreamConnectionStatus;
  /** Non-null only on the `closed` transition. */
  readonly reason: StreamCloseReason | null;
  readonly retryCause: FatalErrorDetails | null;
  readonly continuity: StreamContinuity;
  /**
   * Whether the command's start request has been sent
   * ({@link IStreamSession.hasSentOpenRequest}): before it, a drop started
   * nothing; after it, the command may be running or finished.
   */
  readonly startSent: boolean;
}

export interface WorktreeDeleteBatchStreamClientOptions {
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  /** Client-minted UUID; identifies this command for single-flight reuse. */
  readonly commandId: string;
  readonly source: WorktreeDeletionSource;
  readonly epicId?: string;
  readonly targets: ReadonlyArray<BatchTargetInput>;
  readonly callbacks: WorktreeDeleteBatchStreamCallbacks;
}

type BatchTargetInput = z.input<typeof worktreeDeleteBatchTargetSchemaV15>;

function consentMinorOf(targets: ReadonlyArray<BatchTargetInput>): 0 | 1 | 5 {
  if (targets.some((target) => (target.allowInside ?? []).length > 0)) return 5;
  return targets.some((target) => target.stopOwners === true) ? 1 : 0;
}

/**
 * Typed wrapper over `WsStreamClient` for `worktree.deleteBatchByPath@1.0`.
 *
 * Subscribing opens ONE host-owned deletion command over every target. Closing
 * this session does not stop the work: the host keeps deleting and still
 * writes the completion notification.
 * Closing means "stop telling me", which is what makes it safe to close a
 * Settings tab mid-bulk-delete.
 *
 * ## Why this wrapper owns a session SWAP
 *
 * `WsStreamClient` re-sends a session's original open request on every
 * reconnect, forever. For a destructive command that is not something the host
 * can fully defend against on its own: its single-flight map is process-local
 * and evicted a minute after completion, so a long outage or a host restart
 * would let an automatic re-subscribe execute the same command twice.
 *
 * So this wrapper never lets a `start` be the thing that gets replayed. It
 * subscribes once in `start` mode, and the moment that session drops AFTER
 * sending its start request ({@link IStreamSession.hasSentOpenRequest}), it
 * closes it and opens a fresh session in `observe` mode for the same
 * `commandId`. Every subsequent reconnect - however many, however long after -
 * re-sends `observe`, which can attach to a live command but can never create
 * one.
 *
 * A drop BEFORE the start was sent is left alone: nothing was started, and the
 * transport's own retry of `start` is both safe and the behaviour the user
 * wants (a host that was briefly unreachable still runs the delete they asked
 * for).
 */
export class WorktreeDeleteBatchStreamClient {
  private session: IStreamSession;
  private readonly callbacks: WorktreeDeleteBatchStreamCallbacks;
  private readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  private readonly commandId: string;
  /** The oldest minor that carries every consent in the start request. */
  private readonly consentMinor: 0 | 1 | 5;
  private mode: "start" | "observe";
  /** Suppresses the `closed` callback from a swap's own deliberate close. */
  private swapping: boolean;
  private closed: boolean;

  constructor(options: WorktreeDeleteBatchStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.wsStreamClient = options.wsStreamClient;
    this.commandId = options.commandId;
    this.consentMinor = consentMinorOf(options.targets);
    this.mode = "start";
    this.swapping = false;
    this.closed = false;

    this.session = this.openSession({
      mode: "start",
      commandId: options.commandId,
      source: options.source,
      ...(options.epicId === undefined ? {} : { epicId: options.epicId }),
      targets: options.targets.map((target) => ({
        worktreePath: target.worktreePath,
        scripts: target.scripts,
        stopOwners: target.stopOwners ?? false,
        allowInside: target.allowInside ?? [],
      })),
    });
  }

  /** Tears down the underlying session. Idempotent. Detaches; never cancels. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.session.close();
  }

  private openSession(
    params: WorktreeDeleteBatchByPathOpenRequestV15,
  ): IStreamSession {
    let session: IStreamSession;
    if (params.mode === "start" && this.consentMinor > 0) {
      if (this.wsStreamClient.subscribeAtVersion === undefined) {
        throw new Error("This stream transport cannot pin a schema version");
      }
      // This is the FLOOR consent needs, not the declared version: the
      // transport declares the newest minor both sides share, so later frame
      // keys still reach this session.
      session = this.wsStreamClient.subscribeAtVersion(
        "worktree.deleteBatchByPath",
        { major: 1, minor: this.consentMinor },
        params,
      );
    } else {
      session = this.wsStreamClient.subscribe(
        "worktree.deleteBatchByPath",
        params,
      );
    }
    session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    // The session is passed in, not read from `this.session`: a transport
    // may replay a status while this handler is installed, before the caller
    // has assigned it.
    session.onStatusChange((status, reason, retryCause, continuity) => {
      this.handleStatusChange(session, status, reason, retryCause, continuity);
    });
    // A transport that does not report backoff never does; its sessions end
    // with `closed`.
    if (signalsBackoff(session))
      session.onBackoffEntered(() => {
        if (this.closed || this.session !== session) return;
        this.callbacks.onBackoffEntered(
          this.mode === "observe" || session.hasSentOpenRequest(),
        );
      });
    return session;
  }

  /**
   * Replaces the `start` session with an `observe` one for the same command.
   *
   * Runs inside the `reconnecting` transition, which every transport emits
   * BEFORE it re-sends - so closing here cancels the pending re-subscribe
   * rather than racing it, and the `start` request can never go out a second
   * time.
   */
  private swapToObserve(): void {
    this.mode = "observe";
    this.swapping = true;
    this.session.close();
    this.swapping = false;
    this.session = this.openSession({
      mode: "observe",
      commandId: this.commandId,
    });
  }

  private handleStatusChange(
    session: IStreamSession,
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    retryCause: FatalErrorDetails | null,
    continuity: StreamContinuity,
  ): void {
    if (this.closed) {
      return;
    }
    // Our own swap close, echoed back through the session we just closed.
    if (this.swapping) {
      return;
    }
    // An `observe` session exists only once the start was sent.
    const startSent = this.mode === "observe" || session.hasSentOpenRequest();
    if (status === "open") {
      this.callbacks.onConnectionStatus({
        status,
        reason,
        retryCause,
        continuity,
        startSent,
      });
      return;
    }
    if (
      status === "reconnecting" &&
      continuity !== "held" &&
      this.mode === "start" &&
      startSent
    ) {
      // Reported below as the reconnect it still is: the run stays live and
      // waits for the observe session to land.
      this.swapToObserve();
    }
    this.callbacks.onConnectionStatus({
      status,
      reason,
      retryCause,
      continuity,
      startSent,
    });
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {
    // Parse with the newest frame shape so a `chatTier` on a `target.failed`
    // holder, a `declined` on a `target.complete`, the worktrees inside a
    // refused target, and an error tail on either failed-target frame reach
    // the caller; an older host omits the keys.
    const parsed =
      worktreeDeleteBatchByPathServerFrameSchemaV15.safeParse(envelope);
    if (!parsed.success) {
      return;
    }
    const frame: WorktreeDeleteBatchByPathServerFrameV15 = parsed.data;
    switch (frame.kind) {
      case "target.started": {
        this.callbacks.onTargetStarted(frame.worktreePath, frame.hasTeardown);
        return;
      }
      case "target.phase": {
        this.callbacks.onTargetPhase(frame.worktreePath, frame.phase);
        return;
      }
      case "target.output": {
        this.callbacks.onTargetOutput(
          frame.worktreePath,
          frame.channel,
          frame.chunk,
        );
        return;
      }
      case "target.complete": {
        this.callbacks.onTargetComplete(
          frame.worktreePath,
          frame.deleted,
          frame.declined,
          frame.deleted ? undefined : frame.errorTail,
        );
        return;
      }
      case "target.failed": {
        this.callbacks.onTargetFailed(frame.worktreePath, frame.reason, {
          holders: frame.holders,
          code: frame.code,
          inside: frame.inside,
          errorTail: frame.errorTail,
        });
        return;
      }
      case "command.complete": {
        this.callbacks.onCommandComplete({
          requestedCount: frame.requestedCount,
          deletedCount: frame.deletedCount,
          failedCount: frame.failedCount,
        });
        return;
      }
      case "command.failed": {
        this.callbacks.onCommandFailed(frame.reason);
        return;
      }
      case "pong": {
        // WsStreamClient handles pong internally for heartbeat bookkeeping.
        return;
      }
    }
  }
}
