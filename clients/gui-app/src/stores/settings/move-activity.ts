import type { ClaimedComputer } from "@traycer-clients/shared/auth/claimed-computers";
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
  claimReleased: z.boolean().optional(),
});

export type MoveActivity = z.infer<typeof activitySchema>;
// Only this window's presentation is time dependent. Neither the stored
// acceptance nor its read-only observer has a silence deadline.
export type DisplayedMove = MoveActivity & { readonly silent: boolean };
export const useMoveActivities = create<ReadonlyMap<string, DisplayedMove>>(
  () => new Map(),
);

// A team departure also appears in the claim history. Keep just the last
// generation this viewer moved out of each team on this computer so a
// subsequent, unrelated claim can still name its claimant on the cover.
function departureKey(userId: string, environmentId: string, hostId: string) {
  return scopedPersistKey(
    "moved-from",
    ...[userId, environmentId, hostId].map(encodeURIComponent),
  );
}

function departureMatches(
  entry: MoveActivity,
  environmentId: string,
  hostId: string,
  generation: number,
) {
  return (
    entry.direction.startsWith("team_to_") &&
    entry.sourceEnvironmentId === environmentId &&
    entry.hostId === hostId &&
    entry.commitGeneration - 1 === generation
  );
}

function rememberDeparture(entry: MoveActivity) {
  if (
    !entry.direction.startsWith("team_to_") ||
    entry.sourceEnvironmentId === null
  )
    return;
  try {
    window.localStorage.setItem(
      departureKey(entry.userId, entry.sourceEnvironmentId, entry.hostId),
      String(entry.commitGeneration - 1),
    );
  } catch {
    // A storage-restricted window still has the active move.
  }
}

function prefix(userId: string): string {
  return scopedPersistKey("moving", encodeURIComponent(userId), "");
}

function read(key: string): MoveActivity | null {
  // Only a press can create the base key. Polls write a separate value so
  // even a writer interrupted between read and write cannot undo retirement.
  const original = window.localStorage.getItem(key);
  if (original === null) return null;
  const value = window.localStorage.getItem(key + ":progress") ?? original;
  try {
    const parsed = activitySchema.safeParse(JSON.parse(value));
    if (
      !parsed.success ||
      key !== prefix(parsed.data.userId) + parsed.data.attemptId
    )
      return null;
    // An earlier shared write cannot undo a dispatch or verdict already
    // observed here, even if only the original press remains in storage.
    const local = useMoveActivities.getState().get(parsed.data.attemptId);
    if (!local?.acceptanceId) return parsed.data;
    return mergeEvidence(parsed.data, {
      acceptanceId: local.acceptanceId,
      committed: local.committed,
      lastAnswer: local.lastAnswer,
      stopped: local.stopped,
      commitGeneration: local.commitGeneration,
    });
  } catch {
    return null;
  }
}

function publish(attemptId: string, value: MoveActivity | null): void {
  const entries = new Map(useMoveActivities.getState());
  if (value === null) {
    entries.delete(attemptId);
    originating.delete(attemptId);
    memoryOnly.delete(attemptId);
  } else {
    const previous = entries.get(attemptId);
    const silent = Date.now() >= value.lastAnswer + SILENCE_MS;
    if (previous?.silent === silent && sameEvidence(previous, value)) return;
    entries.set(attemptId, { ...value, silent });
  }
  useMoveActivities.setState(entries, true);
}

const originating = new Set<string>();
const memoryOnly = new Set<string>();

let listening = false;
function observeRetirement(): void {
  if (listening) return;
  listening = true;
  useAuthStore.subscribe((next, previous) => {
    const viewer = previous.contextMetadata?.userId;
    if (!viewer || next.contextMetadata?.userId === viewer) return;
    for (const entry of useMoveActivities.getState().values()) {
      if (entry.userId !== viewer) continue;
      if (
        next.status === "signed-out" ||
        (entry.acceptanceId === null && originating.has(entry.attemptId))
      )
        updateMove(entry.attemptId, null);
      else publish(entry.attemptId, null);
    }
  });
}

export function beginMove(entry: MoveActivity): void {
  observeRetirement();
  for (const prior of useMoveActivities.getState().values()) {
    if (
      prior.attemptId !== entry.attemptId &&
      prior.userId === entry.userId &&
      prior.hostId === entry.hostId
    )
      updateMove(prior.attemptId, null);
  }
  originating.add(entry.attemptId);
  try {
    window.localStorage.setItem(
      prefix(entry.userId) + entry.attemptId,
      JSON.stringify(entry),
    );
  } catch {
    memoryOnly.add(entry.attemptId);
  }
  publish(entry.attemptId, entry);
}

/** Only the press creates a record. Late polls cannot recreate a retired attempt. */
type MoveUpdate = Partial<
  Pick<
    MoveActivity,
    "lastAnswer" | "committed" | "acceptanceId" | "stopped" | "commitGeneration"
  >
>;
export function updateMove(attemptId: string, change: MoveUpdate | null): void {
  updateCurrentMove(attemptId, change, null);
}
function updateCurrentMove(
  attemptId: string,
  change: MoveUpdate | null,
  expiredAt: number | null,
): void {
  let entry: MoveActivity | undefined = useMoveActivities
    .getState()
    .get(attemptId);
  if (!entry) return;
  const key = prefix(entry.userId) + attemptId;
  if (!memoryOnly.has(attemptId)) {
    try {
      const current = read(key);
      if (!current && !keepLocalObserver(attemptId)) {
        publish(attemptId, null);
        return;
      }
      entry = current ?? entry;
    } catch {
      memoryOnly.add(attemptId);
    }
  }
  if (expiredAt !== null && entry.lastAnswer + SILENCE_MS > expiredAt) {
    publish(attemptId, entry);
    return;
  }
  // Before dispatch nobody can reconcile an abandoned press. After
  // dispatch, expire silence and release notices but keep the acceptance
  // available to the pending watcher for a later authenticated answer.
  let next: MoveActivity | null = null;
  if (expiredAt !== null && entry.acceptanceId !== null) {
    next = { ...entry, claimReleased: !entry.committed || entry.claimReleased };
  } else if (change !== null) {
    next = mergeEvidence(entry, change);
  }
  // Another window can write the same verdict before our storage event.
  // Compare against storage for writes and against the local map for observers.
  if (entry !== next) persistChange(key, attemptId, next);
  publish(attemptId, next);
}

function mergeEvidence(entry: MoveActivity, change: MoveUpdate): MoveActivity {
  const next = {
    ...entry,
    ...change,
    lastAnswer: Math.max(entry.lastAnswer, change.lastAnswer ?? 0),
    stopped:
      change.lastAnswer !== undefined && change.lastAnswer < entry.lastAnswer
        ? entry.stopped
        : (change.stopped ?? entry.stopped),
    committed: entry.committed || change.committed === true,
    commitGeneration: Math.max(
      entry.commitGeneration,
      change.commitGeneration ?? 0,
    ),
  };
  if (next.committed && !entry.committed && !entry.claimReleased) {
    rememberDeparture(next);
  }
  return sameEvidence(entry, next) ? entry : next;
}

function sameEvidence(entry: MoveActivity, next: MoveActivity): boolean {
  return (
    next.claimReleased === entry.claimReleased &&
    next.lastAnswer === entry.lastAnswer &&
    next.stopped === entry.stopped &&
    next.commitGeneration === entry.commitGeneration &&
    next.committed === entry.committed &&
    next.acceptanceId === entry.acceptanceId
  );
}

function persistChange(
  key: string,
  attemptId: string,
  next: MoveActivity | null,
): void {
  if (memoryOnly.has(attemptId)) return;
  try {
    if (!next) {
      window.localStorage.removeItem(key);
      window.localStorage.removeItem(key + ":progress");
    } else {
      window.localStorage.setItem(
        key + ":progress",
        JSON.stringify(activitySchema.parse(next)),
      );
      if (!window.localStorage.getItem(key)) {
        window.localStorage.removeItem(key + ":progress");
        memoryOnly.add(attemptId);
      }
    }
  } catch {
    memoryOnly.add(attemptId);
  }
}

// A sibling may confirm first. Its deletion is neither a lost connection
// nor this window's proof of placement. Let every observing window finish
// against its own fenced reads without recreating the shared record.
function keepLocalObserver(attemptId: string): boolean {
  const entry = useMoveActivities.getState().get(attemptId);
  if (!entry?.acceptanceId) return false;
  memoryOnly.add(attemptId);
  return true;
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
    observeRetirement();
    const start = prefix(userId);
    const sync = (event: StorageEvent) => {
      if (!event.key?.startsWith(start)) return;
      const key = event.key.replace(/:progress$/, "");
      const id = key.slice(start.length);
      const current = read(key);
      if (current === null && keepLocalObserver(id)) return;
      publish(id, current);
    };
    window.addEventListener("storage", sync);
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (!key?.startsWith(start) || key.endsWith(":progress")) continue;
        const entry = read(key);
        if (entry) publish(entry.attemptId, entry);
      }
    } catch {
      // Storage may be blocked. The pressing window still follows its own move.
    }
    return () => window.removeEventListener("storage", sync);
  }, [userId]);

  const deadline = useMoveActivities(nextDeadline);
  useLayoutEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const check = () => {
      const now = Date.now();
      for (const entry of useMoveActivities.getState().values()) {
        if (moveSilenceDeadline(entry) <= now)
          updateCurrentMove(entry.attemptId, null, now);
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

export function moveSilenceDeadline(entry: DisplayedMove): number {
  // An already expired record restored from storage still has to release
  // its provisional notice, or be dropped if it never reached dispatch.
  if (
    entry.silent &&
    entry.acceptanceId &&
    (entry.committed || entry.claimReleased)
  )
    return Infinity;
  return entry.lastAnswer + SILENCE_MS;
}

function nextDeadline(entries: ReadonlyMap<string, DisplayedMove>): number {
  let deadline = Infinity;
  for (const entry of entries.values())
    deadline = Math.min(deadline, moveSilenceDeadline(entry));
  return deadline;
}

export function claimDisposition(
  userId: string,
  environmentId: string,
  claim: ClaimedComputer,
): "own" | "defer" | "tell" {
  if (claim.endedGeneration === undefined) return "tell";
  try {
    const generation = window.localStorage.getItem(
      departureKey(userId, environmentId, claim.hostId),
    );
    if (generation === String(claim.endedGeneration)) return "own";
  } catch {
    // Use the live record while storage is unavailable.
  }
  for (const entry of useMoveActivities.getState().values()) {
    if (
      !entry.claimReleased &&
      !entry.silent &&
      entry.userId === userId &&
      departureMatches(
        entry,
        environmentId,
        claim.hostId,
        claim.endedGeneration,
      )
    )
      return entry.committed ? "own" : "defer";
  }
  return "tell";
}
