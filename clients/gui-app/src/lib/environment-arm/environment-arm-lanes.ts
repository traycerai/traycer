import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  createEnvironmentArmStream,
  type EnvironmentArmFrame,
} from "@/lib/environment-arm/environment-arm-stream";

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
   * What an ended arm holds once `reopen` gives it a fresh stream, and any arm
   * once it restarts, until that stream's first frame: the stream reads from
   * `readState` again, so a state that claims more than `ended` holds would
   * outlive the end it described.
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
  /**
   * What is left of the state once its stream is gone, until the next one's
   * first frame. A stream the host holds through an outage is not gone.
   */
  readonly dropped?: (state: State) => State;
  /** The arm has ended: its stream was closed for `reason`. */
  readonly onEnded?: (reason: StreamCloseReason | null) => void;
  /** Follows what else ends or restarts the arm, for as long as it is held. */
  readonly watch?: (lane: EnvironmentArmLaneControl) => () => void;
}

export interface EnvironmentArmLaneControl {
  /** Ends the arm as a close of its stream would. */
  readonly end: () => void;
  /** Gives up what the arm holds, and opens a fresh stream. */
  readonly restart: () => void;
}

interface Lane<State> extends EnvironmentArmLaneControl {
  refs: number;
  state: State;
  readonly reopen: () => void;
  readonly dispose: () => void;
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
  return (
    reason.details.code === "FORBIDDEN" || !isReopenableHostStreamClose(reason)
  );
}

function openLane<State, Frame>(
  spec: EnvironmentArmLaneSpec<State, Frame>,
  notify: () => void,
): Lane<State> {
  const publish = (state: State): void => {
    if (state === lane.state) return;
    lane.state = state;
    notify();
  };
  const drop = (): void => {
    if (spec.dropped !== undefined) publish(spec.dropped(lane.state));
  };
  let isReplaced = false;
  const stream = createEnvironmentArmStream<Frame, "ended">({
    poolHostId: spec.poolHostId,
    open: () => {
      if (isReplaced) {
        if (lane.state === spec.ended) publish(spec.reopenedFromEnd);
        else drop();
      }
      isReplaced = true;
      return spec.open(spec.client, () => lane.state);
    },
    parse: spec.parse,
    endOf: (reason) => (endsTheArm(reason) ? "ended" : null),
    onFrame: (frame) => publish(spec.reduce(lane.state, frame)),
    onInterrupted: (isHeld) => {
      if (!isHeld) drop();
      if (lane.state === spec.initial && spec.interrupted !== undefined) {
        publish(spec.interrupted);
      }
    },
    onEnded: (_end, reason) => {
      publish(spec.ended);
      spec.onEnded?.(reason);
    },
  });
  const lane: Lane<State> = {
    refs: 0,
    state: spec.initial,
    end: () => {
      stream.close();
      publish(spec.ended);
    },
    reopen: stream.open,
    restart: () => {
      stream.close();
      publish(spec.reopenedFromEnd);
      stream.open();
    },
    dispose: () => {
      unwatch?.();
      stream.dispose();
    },
  };
  const unwatch = spec.watch?.(lane);
  stream.open();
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
  /**
   * Hears every change of the lane `key` names, including its opening and
   * closing, so a reader may subscribe before the lane exists.
   */
  readonly subscribe: (key: string, listener: () => void) => () => void;
}

/** One kind of arm's lanes: chats, plain terminals or graph events. */
export function createEnvironmentArmLanes<State, Frame>(): EnvironmentArmLanes<
  State,
  Frame
> {
  const lanes = new Map<string, Lane<State>>();
  const listenersByKey = new Map<string, Set<() => void>>();
  const notify = (key: string): void => {
    for (const listener of [...(listenersByKey.get(key) ?? [])]) listener();
  };
  return {
    acquire: (spec) => {
      let lane = lanes.get(spec.key);
      if (lane === undefined) {
        lane = openLane(spec, () => notify(spec.key));
        lanes.set(spec.key, lane);
        // A stream can end while it opens (a close replayed synchronously),
        // publishing before `read` can see the lane: told again once it can.
        if (lane.state !== spec.initial) notify(spec.key);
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
        held.dispose();
        if (held.state !== spec.initial) notify(spec.key);
      };
    },
    reopen: (key) => {
      lanes.get(key)?.reopen();
    },
    read: (key, initial) => lanes.get(key)?.state ?? initial,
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
