import { create } from "zustand";
import { v4 as uuidv4 } from "uuid";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";

export interface TaskCheck {
  readonly id: string;
  readonly userId: string;
  readonly viewer: number;
  readonly taskId: string;
  readonly status: "checking" | "retry" | "denied";
  readonly confirmed: boolean;
  readonly drafts: readonly string[];
}
interface Losses {
  readonly entries: ReadonlyMap<string, TaskCheck>;
}
export const useScopedTaskLoss = create<Losses>(() => ({ entries: new Map() }));
const fences = new Map<string, number>();
let tracking = false;

function put(taskId: string, next: TaskCheck | null) {
  const entries = new Map(useScopedTaskLoss.getState().entries);
  if (next) entries.set(taskId, next);
  else entries.delete(taskId);
  fences.set(taskId, taskFence(taskId) + 1);
  useScopedTaskLoss.setState({ entries });
}

export function taskFence(taskId: string) {
  return fences.get(taskId) ?? 0;
}
export function taskBlocked(taskId: string) {
  return useScopedTaskLoss.getState().entries.has(taskId);
}

function trackViewer() {
  if (!tracking) {
    tracking = true;
    subscribeViewerGeneration(() => {
      fences.clear();
      boundHomes.clear();
      useScopedTaskLoss.setState({ entries: new Map() });
    });
  }
}
export function beginTaskCheck(userId: string, taskId: string): TaskCheck {
  trackViewer();
  const prior = useScopedTaskLoss.getState().entries.get(taskId);
  const check: TaskCheck = {
    id: uuidv4(),
    userId,
    viewer: currentViewerGeneration(),
    taskId,
    status: "checking",
    confirmed: prior?.userId === userId && prior.confirmed,
    drafts: prior?.userId === userId ? prior.drafts : [],
  };
  if (useAuthStore.getState().contextMetadata?.userId === userId)
    put(taskId, check);
  return check;
}

export function taskCheckCurrent(check: TaskCheck) {
  return (
    useScopedTaskLoss.getState().entries.get(check.taskId) === check &&
    currentViewerGeneration() === check.viewer &&
    useAuthStore.getState().contextMetadata?.userId === check.userId
  );
}

export function confirmTaskLoss(
  check: TaskCheck,
  drafts: readonly string[],
): boolean {
  if (!taskCheckCurrent(check) || check.status !== "checking") return false;
  put(check.taskId, {
    ...check,
    status: "denied",
    confirmed: true,
    drafts: check.drafts.length ? check.drafts : drafts,
  });
  return true;
}
export function deferTaskCheck(check: TaskCheck) {
  if (taskCheckCurrent(check))
    put(check.taskId, {
      ...check,
      status: check.confirmed ? "denied" : "retry",
    });
}

export function allowTask(check: TaskCheck): boolean {
  if (!taskCheckCurrent(check)) return false;
  put(check.taskId, null);
  return true;
}

const listeners = new Set<(entry: TaskCheck) => void>();
export function requestTaskCheck(entry: TaskCheck) {
  if (taskCheckCurrent(entry)) for (const retry of listeners) retry(entry);
}
export function listenForTaskRetry(retry: (entry: TaskCheck) => void) {
  listeners.add(retry);
  return () => {
    listeners.delete(retry);
  };
}

// Direct Personal shares can have a task grant without a directory entry.
// Only a placement actually joined by this viewer can constrain their turn.
const boundHomes = new Map<string, { userId: string; homeId: string }>();
export function bindTaskHome(userId: string, taskId: string, homeId: string) {
  trackViewer();
  boundHomes.set(taskId, { userId, homeId });
}
export function forgetTaskHome(taskId: string) {
  boundHomes.delete(taskId);
}
export function knownTaskHome(taskId: string, userId: string) {
  const row = boundHomes.get(taskId);
  return row?.userId === userId ? row.homeId : null;
}
export function taskTurnBlocked(taskId: string) {
  if (taskBlocked(taskId)) return true;
  const bound = boundHomes.get(taskId);
  if (!bound) return false;
  const { status, contextMetadata } = useAuthStore.getState();
  if (
    status !== "signed-in" ||
    contextMetadata?.userId !== bound.userId ||
    contextMetadata.directoryIncomplete ||
    contextMetadata.directory?.nextCursor !== null
  )
    return true;
  const entry = contextMetadata.directory.authorized.find(
    (row) => row.environmentId === bound.homeId,
  );
  return (
    !entry?.capabilities.includes("read") ||
    !entry.capabilities.includes("createWork")
  );
}
