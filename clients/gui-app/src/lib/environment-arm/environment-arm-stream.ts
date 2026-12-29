import type {
  IStreamSession,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";

/**
 * One parsed environment-arm frame: the authorization `generation` it was
 * built under, and what it says.
 */
export type EnvironmentArmFrame<Frame> =
  | {
      readonly kind: "frame";
      readonly generation: number;
      readonly frame: Frame;
    }
  | { readonly kind: "pong" };

export interface EnvironmentArmStreamSpec<Frame, End> {
  readonly poolHostId: string;
  /** Asked for every stream, so each goes on from what is applied by then. */
  readonly open: () => IStreamSession;
  /** `null` for a frame the contract does not declare. */
  readonly parse: (
    envelope: StreamFrameEnvelope,
    session: IStreamSession,
  ) => EnvironmentArmFrame<Frame> | null;
  /**
   * What a close comes to that no other stream is to follow, `null` for one
   * that is to be followed. The reason is `null` where none could be opened.
   */
  readonly endOf: (reason: StreamCloseReason | null) => End | null;
  readonly onFrame: (frame: Frame) => void;
  /**
   * The stream is out, and it or another goes on. `isHeld` where the host holds
   * it through the outage.
   */
  readonly onInterrupted: (isHeld: boolean) => void;
  readonly onConnected?: () => void;
  readonly onEnded: (end: End, reason: StreamCloseReason | null) => void;
}

export interface EnvironmentArmStream {
  /**
   * Opens a fresh stream, in place of the one there is. The old one's closes no
   * longer count.
   */
  readonly open: () => void;
  /** Leaves it closed until `open`. */
  readonly close: () => void;
  readonly dispose: () => void;
}

/**
 * The stream of one environment arm, opened anew after each close that does not
 * end it. It holds nothing of what the frames say.
 */
export function createEnvironmentArmStream<Frame, End>(
  spec: EnvironmentArmStreamSpec<Frame, End>,
): EnvironmentArmStream {
  interface Attempt {
    session: IStreamSession | null;
    ended: boolean;
  }
  const connection = acquireHostConnection(spec.poolHostId);
  let disposed = false;
  let current: Attempt | null = null;
  // The stream a scheduled reopen replaces. One that fires after that stream
  // was already replaced would close a healthy one.
  let reopenFor: Attempt | null = null;
  const reopen = connection.reconnect.openReopenLane(
    () => {
      if (current !== null && current === reopenFor) open();
    },
    (reason) => spec.endOf(reason) === null,
  );

  function close(): void {
    // Cleared before the close, so neither this close nor a refusal the old
    // stream was already carrying can end or reschedule the arm.
    const previous = current;
    current = null;
    previous?.session?.close();
  }

  function open(): void {
    if (disposed) return;
    close();
    const attempt: Attempt = { session: null, ended: false };
    current = attempt;
    let session: IStreamSession;
    try {
      session = spec.open();
    } catch {
      if (current === attempt) closed(attempt, null);
      return;
    }
    // Opening can tell whoever holds the arm, who may let it go or replace it.
    if (current !== attempt) {
      session.close();
      return;
    }
    attempt.session = session;
    follow(attempt, session);
  }

  function follow(attempt: Attempt, session: IStreamSession): void {
    // Frames built under an older authorization than one already seen on the
    // SAME server stream are stale: a re-authorization raises the generation
    // while frames read under the previous one may still be queued. The pool
    // numbers each stream from 0, so every (re)subscribe - a redial of this
    // session or a reopened one - starts the comparison over.
    let newestGeneration = -1;
    session.onServerFrame((envelope, binaryPayload) => {
      if (current !== attempt || attempt.ended) return;
      const parsed =
        binaryPayload === null ? spec.parse(envelope, session) : null;
      if (parsed === null) {
        session.requestReconnect();
        return;
      }
      if (parsed.kind === "pong") return;
      if (parsed.generation < newestGeneration) return;
      newestGeneration = parsed.generation;
      reopen.resetBackoff();
      spec.onFrame(parsed.frame);
    });
    session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (current !== attempt || attempt.ended) return;
      if (status === "open") {
        if (continuity !== "continued") newestGeneration = -1;
        spec.onConnected?.();
      } else if (status === "closed") {
        closed(attempt, reason);
      } else if (status === "reconnecting") {
        spec.onInterrupted(continuity === "held");
      }
    });
  }

  function closed(attempt: Attempt, reason: StreamCloseReason | null): void {
    attempt.ended = true;
    reopenFor = attempt;
    reopen.scheduleAfterClose(reason);
    const end = spec.endOf(reason);
    if (end === null) spec.onInterrupted(false);
    else spec.onEnded(end, reason);
  }

  return {
    open,
    close,
    dispose: () => {
      disposed = true;
      reopen.dispose();
      close();
      connection.release();
    },
  };
}
