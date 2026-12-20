import { useEffect, useEffectEvent, useRef } from "react";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  moveNudgeHosts,
  moveNudgeSignature,
} from "@/lib/task-move/task-move-nudge";

/** A computer is asked at most this often; the move's own poll is the clock. */
export const NUDGE_AGAIN_MS = 5_000;

/**
 * Asks the move's computers to catch up, so none waits for its own timer:
 * every computer of the move at once when the move is first read and on every
 * change of its state or of an item's state; while it prepares or rolls back,
 * the computers that still owe a step again every `NUDGE_AGAIN_MS` on the
 * move's own poll; every computer once when it first reads `committed` and
 * once when it first reads `done` or `cancelled`; and every computer each time
 * its hidden dialog is shown again. A computer is never asked twice within
 * `NUDGE_AGAIN_MS`: what a limit held back goes out on a later poll.
 */
export function useMoveNudges(props: {
  readonly move: TaskMove | null;
  readonly readAt: number;
  readonly agentHosts: ReadonlyMap<string, string>;
  readonly hidden: boolean;
  readonly nudge: (hostIds: ReadonlyArray<string>) => void;
}): void {
  const { move, readAt, agentHosts, hidden, nudge } = props;
  const lastAt = useRef(new Map<string, number>());
  const wanted = useRef(new Set<string>());
  const seen = useRef<string | null>(null);
  const endsSeen = useRef<string | null>(null);

  const send = useEffectEvent(
    (hostIds: Iterable<string>, now: number): void => {
      const due = [...hostIds].filter(
        (hostId) =>
          now - (lastAt.current.get(hostId) ?? -Infinity) >= NUDGE_AGAIN_MS,
      );
      if (due.length === 0) return;
      for (const hostId of due) {
        lastAt.current.set(hostId, now);
        wanted.current.delete(hostId);
      }
      nudge(due);
    },
  );

  const catchUp = useEffectEvent((now: number) => {
    if (move === null) {
      seen.current = null;
      endsSeen.current = null;
      lastAt.current.clear();
      wanted.current.clear();
      return;
    }
    const { all, owing } = moveNudgeHosts(move, agentHosts);
    const signature = moveNudgeSignature(move);
    if (seen.current !== signature) {
      seen.current = signature;
      for (const hostId of all) wanted.current.add(hostId);
    }
    const endKey = `${move.moveId}:${move.state}`;
    if (
      (move.state === "committed" ||
        move.state === "done" ||
        move.state === "cancelled") &&
      endsSeen.current !== endKey
    ) {
      endsSeen.current = endKey;
      for (const hostId of all) wanted.current.add(hostId);
    }
    if (move.state === "preparing" || move.state === "rolling_back") {
      for (const hostId of owing) wanted.current.add(hostId);
    }
    const current = new Set(all);
    for (const hostId of wanted.current) {
      if (!current.has(hostId)) wanted.current.delete(hostId);
    }
    send(wanted.current, now);
  });
  useEffect(() => {
    catchUp(Date.now());
  }, [move, readAt, agentHosts]);

  const wasHidden = useRef(hidden);
  const shown = useEffectEvent(() => {
    if (move === null) return;
    for (const hostId of moveNudgeHosts(move, agentHosts).all) {
      wanted.current.add(hostId);
    }
    send(wanted.current, Date.now());
  });
  useEffect(() => {
    if (wasHidden.current && !hidden) shown();
    wasHidden.current = hidden;
  }, [hidden]);
}
