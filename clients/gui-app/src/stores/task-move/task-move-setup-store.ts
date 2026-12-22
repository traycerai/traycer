import { CONNECTOR_PROVIDER_IDS } from "@traycer/protocol/environment/connector-bindings";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { z } from "zod";
import { create } from "zustand";
import type { CapturedMoveSetupSnapshot } from "@/lib/task-move/task-move-dependencies";

const STORAGE_KEY = "traycer.task-move-setup.v2";
const LEGACY_STORAGE_KEY = "traycer.task-move-setup.v1";
const MAX_STORED_RECORDS = 100;

interface PersistedPausedThread {
  readonly chatId: string;
  readonly provider: TaskMove["pausedThreads"][number]["provider"];
  readonly scopeLabel: string | null;
}

/**
 * Persisted post-move setup state keyed by `(userId, taskId, moveId)`.
 * Stores only safe dependency names and hashed endpoint fingerprints (never
 * secret values, credentials, or raw custom MCP URL paths) so the post-move
 * setup strip survives `Hide`, task reopen, and reload until dismissed or
 * every item clears live against destination settings.
 */
export interface TaskMoveSetupRecord {
  readonly userId: string;
  readonly taskId: string;
  readonly moveId: string;
  readonly destinationKind: "team" | "personal";
  readonly destinationEnvironmentId: string;
  readonly destinationLabel: string;
  readonly targetHostId: string | null;
  readonly targetHostLabel: string;
  readonly targetIsSandbox: boolean;
  readonly snapshot: CapturedMoveSetupSnapshot;
  readonly pausedThreads: ReadonlyArray<PersistedPausedThread>;
  readonly landed: boolean;
  readonly dismissed: boolean;
  readonly updatedAt: number;
}

const snapshotSchema = z.object({
  movingBots: z.array(z.object({ chatId: z.string(), title: z.string() })),
  secrets: z.array(z.object({ key: z.string(), botIds: z.array(z.string()) })),
  mcpServers: z.array(
    z.object({
      name: z.string(),
      catalogueId: z.string().nullable(),
      endpointHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/u)
        .nullable(),
      hostname: z.string().nullable(),
      botIds: z.array(z.string()),
    }),
  ),
});

const pausedThreadSchema = z.object({
  chatId: z.string(),
  provider: z.enum([...CONNECTOR_PROVIDER_IDS, "unknown"]).catch("unknown"),
  scopeLabel: z.string().nullable().default(null),
});

const recordSchema = z.object({
  userId: z.string(),
  taskId: z.string(),
  moveId: z.string(),
  destinationKind: z.enum(["team", "personal"]),
  destinationEnvironmentId: z.string(),
  destinationLabel: z.string(),
  targetHostId: z.string().nullable(),
  targetHostLabel: z.string(),
  targetIsSandbox: z.boolean(),
  snapshot: snapshotSchema,
  pausedThreads: z.array(pausedThreadSchema).default([]),
  landed: z.boolean().default(false),
  dismissed: z.boolean(),
  updatedAt: z.number(),
});

const rawPersistedEnvelopeSchema = z.object({
  records: z.array(z.unknown()).catch([]),
  dismissedKeys: z.array(z.string()).catch([]),
});

export function samePausedThreads(
  left: ReadonlyArray<{
    readonly chatId: string;
    readonly provider: string;
    readonly scopeLabel?: string | null;
  }>,
  right: ReadonlyArray<{
    readonly chatId: string;
    readonly provider: string;
    readonly scopeLabel?: string | null;
  }>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (
      left[index].chatId !== right[index].chatId ||
      left[index].provider !== right[index].provider ||
      (left[index].scopeLabel ?? null) !== (right[index].scopeLabel ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export function taskMoveSetupRecordKey(
  userId: string,
  taskId: string,
  moveId: string,
): string {
  return `${userId}\n${taskId}\n${moveId}`;
}

function loadPersistedState(): {
  readonly records: ReadonlyMap<string, TaskMoveSetupRecord>;
  readonly dismissedKeys: ReadonlySet<string>;
} {
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null || raw.length === 0) {
      return { records: new Map(), dismissedKeys: new Set() };
    }
    const envelope = rawPersistedEnvelopeSchema.safeParse(JSON.parse(raw));
    if (!envelope.success) {
      return { records: new Map(), dismissedKeys: new Set() };
    }
    const records = new Map<string, TaskMoveSetupRecord>();
    for (const entry of envelope.data.records) {
      const parsed = recordSchema.safeParse(entry);
      if (!parsed.success) continue;
      const record = parsed.data;
      records.set(
        taskMoveSetupRecordKey(record.userId, record.taskId, record.moveId),
        record,
      );
    }
    return { records, dismissedKeys: new Set(envelope.data.dismissedKeys) };
  } catch {
    return { records: new Map(), dismissedKeys: new Set() };
  }
}

function savePersistedState(
  records: ReadonlyMap<string, TaskMoveSetupRecord>,
  dismissedKeys: ReadonlySet<string>,
): void {
  try {
    const trimmedRecords = [...records.values()]
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_STORED_RECORDS);
    const trimmedDismissed = [...dismissedKeys].slice(-MAX_STORED_RECORDS);
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        records: trimmedRecords,
        dismissedKeys: trimmedDismissed,
      }),
    );
  } catch {
    // Storage quota or unavailable environment: keep in-memory state only.
  }
}

/**
 * Selects the newest landed setup record for `(userId, taskId)` first, then
 * checks whether that latest landing was dismissed so an older undismissed
 * move can never resurface after a newer move is dismissed.
 */
export function latestLandedSetupRecord(
  records: ReadonlyMap<string, TaskMoveSetupRecord>,
  dismissedKeys: ReadonlySet<string>,
  userId: string,
  taskId: string,
): TaskMoveSetupRecord | null {
  if (userId.length === 0) return null;
  let latestKey: string | null = null;
  let latest: TaskMoveSetupRecord | null = null;
  for (const [key, record] of records) {
    if (record.userId !== userId || record.taskId !== taskId) continue;
    if (!record.landed) continue;
    if (latest === null || record.updatedAt > latest.updatedAt) {
      latest = record;
      latestKey = key;
    }
  }
  if (latest === null || latestKey === null) return null;
  if (latest.dismissed || dismissedKeys.has(latestKey)) return null;
  return latest;
}

interface TaskMoveSetupState {
  readonly records: ReadonlyMap<string, TaskMoveSetupRecord>;
  readonly dismissedKeys: ReadonlySet<string>;
  readonly saveRecord: (
    record: Omit<
      TaskMoveSetupRecord,
      "dismissed" | "landed" | "pausedThreads" | "updatedAt"
    >,
  ) => void;
  readonly markLanded: (input: {
    readonly userId: string;
    readonly taskId: string;
    readonly moveId: string;
    readonly pausedThreads: TaskMove["pausedThreads"];
  }) => void;
  readonly discardPending: (
    userId: string,
    taskId: string,
    moveId: string,
  ) => void;
  readonly dismiss: (userId: string, taskId: string, moveId: string) => void;
}

const initial = loadPersistedState();

export const useTaskMoveSetupStore = create<TaskMoveSetupState>((set) => ({
  records: initial.records,
  dismissedKeys: initial.dismissedKeys,
  saveRecord: (record) =>
    set((state) => {
      const key = taskMoveSetupRecordKey(
        record.userId,
        record.taskId,
        record.moveId,
      );
      const existing = state.records.get(key);
      const nextRecords = new Map(state.records);
      nextRecords.set(key, {
        ...record,
        pausedThreads: existing?.pausedThreads ?? [],
        landed: existing?.landed ?? false,
        dismissed: existing?.dismissed ?? false,
        updatedAt: Date.now(),
      });
      savePersistedState(nextRecords, state.dismissedKeys);
      return { records: nextRecords };
    }),
  markLanded: (input) =>
    set((state) => {
      const key = taskMoveSetupRecordKey(
        input.userId,
        input.taskId,
        input.moveId,
      );
      const existing = state.records.get(key);
      if (existing === undefined) return state;
      const pausedThreads: PersistedPausedThread[] = input.pausedThreads.map(
        (thread) => ({
          chatId: thread.chatId,
          provider: thread.provider,
          scopeLabel: thread.scopeLabel ?? null,
        }),
      );
      if (
        existing.landed &&
        samePausedThreads(existing.pausedThreads, pausedThreads)
      ) {
        return state;
      }
      const nextRecords = new Map(state.records);
      nextRecords.set(key, {
        ...existing,
        pausedThreads,
        landed: true,
        updatedAt: Date.now(),
      });
      savePersistedState(nextRecords, state.dismissedKeys);
      return { records: nextRecords };
    }),
  discardPending: (userId, taskId, moveId) =>
    set((state) => {
      const key = taskMoveSetupRecordKey(userId, taskId, moveId);
      const existing = state.records.get(key);
      if (existing === undefined || existing.landed) return state;
      const nextRecords = new Map(state.records);
      nextRecords.delete(key);
      savePersistedState(nextRecords, state.dismissedKeys);
      return { records: nextRecords };
    }),
  dismiss: (userId, taskId, moveId) =>
    set((state) => {
      const key = taskMoveSetupRecordKey(userId, taskId, moveId);
      const existing = state.records.get(key);
      const nextRecords = new Map(state.records);
      if (existing !== undefined) {
        nextRecords.set(key, {
          ...existing,
          dismissed: true,
          updatedAt: Date.now(),
        });
      }
      const nextDismissed = new Set(state.dismissedKeys);
      nextDismissed.add(key);
      savePersistedState(nextRecords, nextDismissed);
      return { records: nextRecords, dismissedKeys: nextDismissed };
    }),
}));
