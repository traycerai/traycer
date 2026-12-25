import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { isSkillSettlingToolName } from "@/lib/chat/skill-change-tools";
import type {
  MessageSegment,
  SkillChangeWorker,
  ToolSegment,
} from "@/stores/composer/chat-store";
import type { AgentSkillChange } from "./skill-change-standing";

/** A skill change one of the chat's workers made. */
export type WorkerSkillSegment = ToolSegment & {
  readonly skillChange: ToolCallSkillChange;
  readonly skillChangeBy: SkillChangeWorker;
};

export function isWorkerSkillSegment(
  segment: MessageSegment,
): segment is WorkerSkillSegment {
  return (
    segment.kind === "tool" &&
    segment.skillChange !== undefined &&
    segment.skillChangeBy !== undefined
  );
}

/** The change `stamp` of `segment`, the bot's own or a worker's. */
export function agentSkillChange(
  segment: ToolSegment,
  stamp: ToolCallSkillChange,
): AgentSkillChange {
  return {
    ...stamp,
    settles:
      segment.skillChangeSettles ?? isSkillSettlingToolName(segment.toolName),
  };
}

/** The changes a skills line stands for. */
export interface SkillsRun {
  /** In order, and all made in one environment. */
  readonly changes: readonly AgentSkillChange[];
  /** The same changes as workers made them, where the line says who did; else `null`. */
  readonly byWorkers: readonly WorkerSkillSegment[] | null;
}

/** The line of neighbouring changes by workers, which says who made them. */
export function workerSkillsRun(
  segments: readonly WorkerSkillSegment[],
): SkillsRun {
  return {
    changes: segments.map((segment) =>
      agentSkillChange(segment, segment.skillChange),
    ),
    byWorkers: segments,
  };
}

/** One of the workers behind some changes, and when it made its latest. */
export interface SkillWorker {
  readonly worker: SkillChangeWorker;
  readonly changedAt: number;
}

/** The workers behind `changes`, each once, in the order they first made one. */
export function skillWorkersOf(
  changes: readonly WorkerSkillSegment[],
): readonly SkillWorker[] {
  // A Map keeps the place a worker was first put in.
  const workers = new Map(
    changes.map(({ skillChangeBy, startedAt }) => [
      skillChangeBy.chatId,
      { worker: skillChangeBy, changedAt: startedAt },
    ]),
  );
  return [...workers.values()];
}

/** Who changed the skills, as a row says it: its one worker's name, or how many. */
export function skillWorkersPhrase(workers: readonly SkillWorker[]): string {
  return workers.length === 1
    ? shortWorkerName(workers[0].worker.name)
    : `${String(workers.length)} workers`;
}

const WORKER_NAME_ROOM = 48;

/**
 * A worker's name short enough for a row, cut where it reads: before the part
 * in brackets that explains it, or else after a whole word.
 */
export function shortWorkerName(name: string): string {
  if (name.length <= WORKER_NAME_ROOM) return name;
  const explained = name.indexOf(" (");
  const kept =
    explained > 0 && explained <= WORKER_NAME_ROOM
      ? name.slice(0, explained)
      : name.slice(0, WORKER_NAME_ROOM).replace(/\s+\S*$/, "");
  return `${kept}…`;
}
