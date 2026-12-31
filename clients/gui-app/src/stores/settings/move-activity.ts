import { useLayoutEffect, useState, useEffect } from "react";
import { z } from "zod";
import { create } from "zustand";
import { moveDirectionSchema } from "@traycer/protocol/environment/move-plan";
import { scopedPersistKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
const SILENCE_MS = 60_000;
const activitySchema = z.object({
  attemptId: z.uuid(),
  userId: z.string().min(1),
  hostId: z.string().min(1),
  hostName: z.string(),
  direction: moveDirectionSchema,
  sourceEnvironmentId: z.string().nullable(),
  targetEnvironmentId: z.string().nullable(),
  destinationLabel: z.string().optional(),
  destinationKind: z.enum(["local", "team", "personal"]),
  commitGeneration: z.number().int().positive(),
  acceptanceId: z.string().nullable(),
  lastAnswer: z.number().int().nonnegative(),
  committed: z.boolean(),
  stopped: z.boolean(),
});

export type MoveActivity = z.infer<typeof activitySchema>;
export type DisplayedMove = MoveActivity & {
  readonly silent: boolean;
  readonly writer: boolean;
};
export const useMoveActivities = create<ReadonlyMap<string, DisplayedMove>>(
  () => new Map(),
);

function prefix(userId: string) {
  return scopedPersistKey("moving", encodeURIComponent(userId), "");
}

function keyOf(move: MoveActivity) {
  return prefix(move.userId) + encodeURIComponent(move.hostId);
}

function read(key: string, removed: string | null) {
  try {
    const live = window.localStorage.getItem(key);
    const value = live ?? removed;
    if (!value) return null;
    const move = activitySchema.parse(JSON.parse(value));
    if (keyOf(move) !== key) return null;
    if (!live && !move.committed) return null;
    return {
      move,
      retired: !live || (move.committed && move.acceptanceId === null),
    };
  } catch {
    return null;
  }
}

// One record per viewer and computer. Only the pressing window writes it.
// A sibling may finish before the next progress event from that window.
const finished = new Map<string, string>();

function publish(move: MoveActivity, writer: boolean) {
  const entries = new Map(useMoveActivities.getState());
  for (const prior of entries.values()) {
    if (prior.userId === move.userId && prior.hostId === move.hostId)
      entries.delete(prior.attemptId);
  }
  entries.set(move.attemptId, {
    ...move,
    writer,
    silent: Date.now() >= moveSilenceDeadline(move),
  });
  useMoveActivities.setState(entries, true);
}

function write(key: string, move: MoveActivity | null) {
  try {
    if (move)
      window.localStorage.setItem(
        key,
        JSON.stringify(activitySchema.parse(move)),
      );
    else window.localStorage.removeItem(key);
  } catch {
    // The pressing window can finish from memory without shared storage.
  }
}

function retire(move: DisplayedMove) {
  const key = keyOf(move);
  if (move.writer) {
    if (read(key, null)?.move.attemptId === move.attemptId) write(key, null);
  } else if (move.acceptanceId || move.committed) {
    finished.set(key, move.attemptId);
  }
  const entries = new Map(useMoveActivities.getState());
  entries.delete(move.attemptId);
  useMoveActivities.setState(entries, true);
}

useAuthStore.subscribe((next, previous) => {
  const viewer = previous.contextMetadata?.userId;
  if (!viewer || next.contextMetadata?.userId === viewer) return;
  for (const move of useMoveActivities.getState().values()) {
    if (move.userId !== viewer) continue;
    // An accepted move can still be restored when the person switches back.
    if (move.acceptanceId && next.status !== "signed-out")
      retire({ ...move, writer: false });
    else retire(move);
  }
  finished.clear();
});

export function beginMove(move: MoveActivity): void {
  write(keyOf(move), move);
  publish(move, true);
}

type MoveUpdate = Partial<
  Pick<
    MoveActivity,
    "lastAnswer" | "committed" | "acceptanceId" | "stopped" | "commitGeneration"
  >
>;

export function updateMove(attemptId: string, change: MoveUpdate | null): void {
  const current = useMoveActivities.getState().get(attemptId);
  if (!current) return;
  if (!change) return retire(current);
  if (change.lastAnswer !== undefined && change.lastAnswer < current.lastAnswer)
    return;
  const next = { ...current, ...change };
  if (
    next.lastAnswer === current.lastAnswer &&
    next.committed === current.committed &&
    next.acceptanceId === current.acceptanceId &&
    next.stopped === current.stopped &&
    next.commitGeneration === current.commitGeneration
  )
    return;
  const key = keyOf(current);
  if (current.writer && read(key, null)?.move.attemptId === attemptId)
    write(key, next);
  publish(next, current.writer);
}

export function useMovingHost(hostId: string | null): string | null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId);
  return useMoveActivities((entries) => movingAttempt(entries, userId, hostId));
}

export function isHostMoving(hostId: string): boolean {
  return (
    movingAttempt(
      useMoveActivities.getState(),
      useAuthStore.getState().contextMetadata?.userId,
      hostId,
    ) !== null
  );
}

function movingAttempt(
  entries: ReadonlyMap<string, DisplayedMove>,
  userId: string | undefined,
  hostId: string | null,
) {
  for (const entry of entries.values()) {
    if (
      entry.userId === userId &&
      entry.hostId === hostId &&
      !entry.stopped &&
      !entry.silent
    )
      return entry.attemptId;
  }
  return null;
}

type SurfaceAnswer = "open" | object | null;
interface MovingSurface {
  readonly move: DisplayedMove;
  readonly previous: SurfaceAnswer;
}

function waitingForAnswer(
  activity: DisplayedMove | undefined,
  last: MovingSurface | null,
  viewer: { hostId: string | null; userId: string | undefined },
  answer: SurfaceAnswer,
): DisplayedMove | null {
  const { hostId, userId } = viewer;
  if (
    (activity && !activity.silent) ||
    !last ||
    !last.move.committed ||
    last.move.hostId !== hostId ||
    last.move.userId !== userId
  )
    return null;
  // An error already on screen when the move began is not a new refusal.
  if (answer === "open" || (answer !== null && answer !== last.previous))
    return null;
  return activity ?? last.move;
}

/** Only the surface waiting for its own reply stays paused after placement. */
export function useReturningMove(
  hostId: string | null,
  answer: SurfaceAnswer,
): DisplayedMove | null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId);
  const active = useMovingHost(hostId);
  const [last, setLast] = useState<MovingSurface | null>(null);
  const activity = useMoveActivities((entries) =>
    entries.get(active ?? last?.move.attemptId ?? ""),
  );
  const waiting = waitingForAnswer(activity, last, { hostId, userId }, answer);
  // The deadline changes the recovery actions, never the write permission.
  // Keep the original answer identity until this stream actually responds.
  const deadline =
    waiting && !waiting.silent ? moveSilenceDeadline(waiting) : null;
  useEffect(() => {
    if (deadline === null) return;
    const timer = setTimeout(
      () =>
        setLast((current) =>
          current && moveSilenceDeadline(current.move) === deadline
            ? { ...current, move: { ...current.move, silent: true } }
            : current,
        ),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  if (active && activity) {
    if (last?.move !== activity)
      setLast({
        move: activity,
        previous: last?.move.attemptId === active ? last.previous : answer,
      });
    return activity;
  }
  if (waiting) {
    if (last && waiting !== last.move) setLast({ ...last, move: waiting });
    return waiting;
  }
  if (last) setLast(null);
  return null;
}

export function useMoveActivityBridge(userId: string | null): void {
  useLayoutEffect(() => {
    if (userId === null) return;
    const start = prefix(userId);
    const observe = (key: string, removed: string | null) => {
      const record = read(key, removed);
      const entries = useMoveActivities.getState();
      if (!record) {
        // Once dispatched, only this window's own verdict ends the wait.
        for (const entry of entries.values()) {
          if (keyOf(entry) === key && !entry.acceptanceId) retire(entry);
        }
        return;
      }
      const { move, retired } = record;
      if (finished.get(key) === move.attemptId) return;
      const local = entries.get(move.attemptId);
      if (local?.writer) return;
      if (
        !move.acceptanceId &&
        !move.committed &&
        moveSilenceDeadline(move) <= Date.now()
      )
        return;
      // Each window follows the acceptance itself. A shared commit can
      // start its placement read, but cannot replace a local answer.
      if (local?.acceptanceId) {
        if (!retired && move.committed)
          updateMove(move.attemptId, {
            committed: true,
            commitGeneration: move.commitGeneration,
          });
        return;
      }
      // A suspended window can miss the entire dispatch. Deliver the
      // committed removal once, without first replaying a silence timeout.
      if (retired) {
        publish({ ...move, lastAnswer: Date.now() }, false);
        updateMove(move.attemptId, null);
      } else publish(move, false);
    };
    const sync = (event: StorageEvent) => {
      if (event.key?.startsWith(start))
        observe(event.key, event.newValue === null ? event.oldValue : null);
    };
    window.addEventListener("storage", sync);
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key?.startsWith(start)) observe(key, null);
      }
    } catch {
      // Shared storage may be blocked.
    }
    return () => window.removeEventListener("storage", sync);
  }, [userId]);

  const deadline = useMoveActivities(nextDeadline);
  useLayoutEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const check = () => {
      const now = Date.now();
      for (const entry of useMoveActivities.getState().values()) {
        if (entry.silent || moveSilenceDeadline(entry) > now) continue;
        if (entry.acceptanceId) publish(entry, entry.writer);
        else retire(entry);
      }
    };
    const timer = window.setTimeout(check, Math.max(0, deadline - Date.now()));
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [deadline]);
}

export function moveSilenceDeadline(entry: MoveActivity): number {
  return entry.lastAnswer + SILENCE_MS;
}

function nextDeadline(entries: ReadonlyMap<string, DisplayedMove>): number {
  let deadline = Infinity;
  for (const entry of entries.values())
    if (!entry.silent)
      deadline = Math.min(deadline, moveSilenceDeadline(entry));
  return deadline;
}
