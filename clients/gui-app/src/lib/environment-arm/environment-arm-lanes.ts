import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";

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

/**
 * What the pool has last said of an arm: `pending` before its first answer,
 * `delivering` once a frame of the stream that is open has brought everything
 * up to the head the pool read, `down` from when the stream drops, or closes for
 * any other reason than a refusal, until it delivers again, and `refused` when
 * the viewer may not read the arm.
 */
export type EnvironmentArmAnswer =
  | "pending"
  | "delivering"
  | "down"
  | "refused";

/**
 * One environment arm stream - one environment's rows in one task - as a
 * lane: what to open, how to read its frames, and how a frame moves the
 * state.
 */
export interface EnvironmentArmLaneSpec<State, Frame> {
  /** Identifies the lane: method, pool, viewer, environment and task. */
  readonly key: string;
  readonly poolHostId: string;
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  /** What the arm holds before its first frame. */
  readonly initial: State;
  /** Initial subscription interrupted before any answer. Recovery continues. */
  readonly interrupted?: State;
  /** What it holds once it has ended (see `endsTheArm`). */
  readonly ended: State;
  /**
   * What an ended arm holds once `reopen` gives it a fresh stream, until that
   * stream's first frame: the stream reads from `readState` again, so a state
   * that claims more than `ended` holds would outlive the end it described.
   */
  readonly reopenedFromEnd: State;
  /**
   * Opens the stream. A stream that resumes reads where from `readState` on
   * every (re)subscribe, so a transport redial continues from what was
   * applied.
   */
  readonly open: (
    client: IHostStreamClient<HostStreamRpcRegistry>,
    readState: () => State,
  ) => IStreamSession;
  /** `null` for a frame the contract does not declare. */
  readonly parse: (
    envelope: StreamFrameEnvelope,
    session: IStreamSession,
  ) => EnvironmentArmFrame<Frame> | null;
  readonly reduce: (state: State, frame: Frame) => State;
  /** Whether `frame` brings everything the pool had as it was read. */
  readonly reachesHead: (frame: Frame) => boolean;
}

interface Lane<State> {
  refs: number;
  state: State;
  answer: EnvironmentArmAnswer;
  readonly dispose: () => void;
  /** Replaces the arm's stream with a fresh one; the old one's closes stop counting. */
  readonly replaceSession: () => void;
}

/**
 * The closes that END an arm rather than interrupt it: the viewer left the
 * environment, the task is not attached to it, or the pool cannot serve the
 * method. The arm then holds nothing - the member's own rows stand alone -
 * and is not reopened until a consumer acquires it again, something that
 * changes the answer reopens it (`reopen`), or the pool host that could not
 * serve it reports another version.
 */
function endsTheArm(reason: StreamCloseReason | null): boolean {
  if (reason === null || reason.kind !== "fatalError") return false;
  return isRefusal(reason) || !isReopenableHostStreamClose(reason);
}

function isRefusal(reason: StreamCloseReason | null): boolean {
  return reason?.kind === "fatalError" && reason.details.code === "FORBIDDEN";
}

function openLane<State, Frame>(
  spec: EnvironmentArmLaneSpec<State, Frame>,
  firstAnswer: "pending" | "down",
  notify: () => void,
): Lane<State> {
  const connection = acquireHostConnection(spec.poolHostId);
  let disposed = false;
  let session: IStreamSession | null = null;
  // Frames built under an older authorization than one already seen on the
  // SAME server stream are stale: a re-authorization raises the generation
  // while frames read under the previous one may still be queued. The pool
  // numbers each stream from 0, so every (re)subscribe - a redial of this
  // session or a reopened one - starts the comparison over.
  let newestGeneration = -1;
  // The stream a scheduled reopen replaces. One that fires after that stream
  // was already replaced (`replaceSession`) would close a healthy one.
  let reopenFor: IStreamSession | null = null;
  const reopen = connection.reconnect.openReopenLane(
    () => {
      if (session === null || session !== reopenFor) return;
      lane.replaceSession();
    },
    (reason) => !endsTheArm(reason),
  );
  const lane: Lane<State> = {
    refs: 0,
    state: spec.initial,
    answer: firstAnswer,
    dispose: () => {
      disposed = true;
      reopen.dispose();
      session?.close();
      session = null;
      connection.release();
    },
    replaceSession: () => {
      if (disposed) return;
      // Cleared before the close, so neither this close nor a refusal the old
      // stream was already carrying can end or reschedule the lane.
      const previous = session;
      session = null;
      previous?.close();
      publish(
        lane.state === spec.ended ? spec.reopenedFromEnd : lane.state,
        lane.answer === "refused" ? "pending" : lane.answer,
      );
      openSession();
    },
  };
  const publish = (state: State, answer: EnvironmentArmAnswer): void => {
    if (state === lane.state && answer === lane.answer) return;
    lane.state = state;
    lane.answer = answer;
    notify();
  };
  function openSession(): void {
    if (disposed) return;
    const current = spec.open(spec.client, () => lane.state);
    session = current;
    newestGeneration = -1;
    current.onServerFrame((envelope, binaryPayload) => {
      if (session !== current) return;
      const parsed =
        binaryPayload === null ? spec.parse(envelope, current) : null;
      if (parsed === null) {
        current.requestReconnect();
        return;
      }
      if (parsed.kind === "pong") return;
      if (parsed.generation < newestGeneration) return;
      newestGeneration = parsed.generation;
      reopen.resetBackoff();
      publish(
        spec.reduce(lane.state, parsed.frame),
        spec.reachesHead(parsed.frame) ? "delivering" : lane.answer,
      );
    });
    current.onStatusChange((status, reason, _retryCause, continuity) => {
      if (session !== current) return;
      if (status === "open") {
        if (continuity !== "continued") newestGeneration = -1;
        return;
      }
      const isInterrupted =
        status === "reconnecting" ||
        (status === "closed" && !endsTheArm(reason));
      const held =
        isInterrupted && lane.state === spec.initial
          ? (spec.interrupted ?? lane.state)
          : lane.state;
      // One that is held is still the pool's, and resumes as it was.
      if (status === "reconnecting") {
        publish(held, continuity === "held" ? lane.answer : "down");
      }
      if (status !== "closed") return;
      reopenFor = current;
      reopen.scheduleAfterClose(reason);
      publish(
        endsTheArm(reason) ? spec.ended : held,
        isRefusal(reason) ? "refused" : "down",
      );
    });
  }
  openSession();
  return lane;
}

export interface EnvironmentArmLanes<State, Frame> {
  /**
   * Holds the lane `spec` names while the returned release is outstanding,
   * opening it on the first holder and closing it after the last, so every
   * surface that shows one environment's rows in one task shares one stream.
   */
  readonly acquire: (spec: EnvironmentArmLaneSpec<State, Frame>) => () => void;
  /**
   * Opens the lane `key` names on a fresh stream when someone holds it, ended
   * or not. What changes an arm's answer - the task attached to the
   * environment - moves nothing its holders key on, and a refusal the pool
   * decided before that change may still be on its way; the old stream's
   * closes no longer count once it is replaced.
   */
  readonly reopen: (key: string) => void;
  /** The lane's state, or `initial` while no one holds it. */
  readonly read: (key: string, initial: State) => State;
  /** What the pool has last said of the lane, `pending` while no one holds it. */
  readonly readAnswer: (key: string) => EnvironmentArmAnswer;
  /**
   * Hears every change of the lane `key` names, including its opening and
   * closing, so a reader may subscribe before the lane exists.
   */
  readonly subscribe: (key: string, listener: () => void) => () => void;
}

/** Whether `lane` reads as no lane does. */
function isUntouched<State, Frame>(
  lane: Lane<State>,
  spec: EnvironmentArmLaneSpec<State, Frame>,
): boolean {
  return lane.state === spec.initial && lane.answer === "pending";
}

/** One kind of arm's lanes: chats, plain terminals or graph events. */
export function createEnvironmentArmLanes<State, Frame>(): EnvironmentArmLanes<
  State,
  Frame
> {
  const lanes = new Map<string, Lane<State>>();
  const listenersByKey = new Map<string, Set<() => void>>();
  // A pool that was down as a lane was let go of is so until it answers: the
  // next stream, on a client rebuilt after a close, is no news of it.
  const downKeys = new Set<string>();
  const notify = (key: string): void => {
    for (const listener of [...(listenersByKey.get(key) ?? [])]) listener();
  };
  return {
    acquire: (spec) => {
      let lane = lanes.get(spec.key);
      if (lane === undefined) {
        lane = openLane(
          spec,
          downKeys.delete(spec.key) ? "down" : "pending",
          () => notify(spec.key),
        );
        lanes.set(spec.key, lane);
        // A stream can end while it opens (a close replayed synchronously),
        // publishing before `read` can see the lane: told again once it can.
        if (!isUntouched(lane, spec)) notify(spec.key);
      }
      lane.refs += 1;
      const held = lane;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held.refs -= 1;
        if (held.refs > 0) return;
        if (lanes.get(spec.key) === held) lanes.delete(spec.key);
        if (held.answer === "down") downKeys.add(spec.key);
        held.dispose();
        if (!isUntouched(held, spec)) notify(spec.key);
      };
    },
    reopen: (key) => {
      lanes.get(key)?.replaceSession();
    },
    read: (key, initial) => lanes.get(key)?.state ?? initial,
    readAnswer: (key) => lanes.get(key)?.answer ?? "pending",
    subscribe: (key, listener) => {
      const listeners = listenersByKey.get(key) ?? new Set<() => void>();
      listeners.add(listener);
      listenersByKey.set(key, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && listenersByKey.get(key) === listeners) {
          listenersByKey.delete(key);
        }
      };
    },
  };
}
