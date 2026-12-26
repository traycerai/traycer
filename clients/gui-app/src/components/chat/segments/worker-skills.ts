import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { isSkillSettlingToolName } from "@/lib/chat/skill-change-tools";
import type {
  MessageSegment,
  SkillChangeWorker,
  ToolSegment,
} from "@/stores/composer/chat-store";
import type {
  AgentSkillChange,
  SkillChangeStanding,
  SkillWorker,
} from "./skill-change-standing";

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

/** The change `stamp` of `segment`, by `by` where the line says who made it. */
export function agentSkillChange(
  segment: ToolSegment,
  stamp: ToolCallSkillChange,
  by: SkillWorker | null,
): AgentSkillChange {
  return {
    ...stamp,
    settles:
      segment.skillChangeSettles ?? isSkillSettlingToolName(segment.toolName),
    by,
  };
}

/** Each worker's change, one object for as long as its segment is held. */
const changes = new WeakMap<WorkerSkillSegment, AgentSkillChange>();

/** The changes a row of workers draws, which says who made them. */
export function workerSkillChanges(
  segments: readonly WorkerSkillSegment[],
): readonly AgentSkillChange[] {
  return segments.map((segment) => {
    const held = changes.get(segment);
    if (held !== undefined) return held;
    const change = agentSkillChange(segment, segment.skillChange, {
      worker: segment.skillChangeBy,
      changedAt: segment.startedAt,
    });
    changes.set(segment, change);
    return change;
  });
}

/**
 * The workers behind `made`, each once, in the order they first made a change,
 * with their latest. None for the bot's own changes.
 */
export function workersBehind(
  made: readonly SkillChangeStanding[],
): readonly SkillWorker[] {
  // A Map keeps the place a worker was first put in.
  const workers = new Map(
    made.flatMap(({ change: { by } }) =>
      by === null ? [] : [[by.worker.chatId, by] as const],
    ),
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
