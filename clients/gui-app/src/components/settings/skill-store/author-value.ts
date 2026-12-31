import type { Author } from "@/lib/skill-store/skill-store-answers";
import {
  agentShown,
  authorName,
  knownMaker,
  workerName,
} from "@/lib/skill-store/skill-store-words";
import type { ColumnValue, ValueMark } from "./table-values";

/** Who did something, as a filter and a heading name them. Those without a name to give are one. */
export function authorValue(author: Author): ColumnValue {
  const label = authorName(author);
  return {
    key: knownMaker(author) ?? `named:${label}`,
    label,
    mark: markOf(author),
  };
}

/** The same in a History, where a worker goes by its own name, in the picture of its bot. */
export function makerValue(author: Author): ColumnValue {
  const { agent } = author;
  const name = workerName(author);
  return agent === null || name === null
    ? authorValue(author)
    : { key: agent.chatId, label: name, mark: markOf(author) };
}

function markOf(author: Author): ValueMark {
  if (author.source !== null) return { kind: "repository" };
  const agent = agentShown(author);
  if (agent === null) return { kind: "person" };
  if (agent.kind === "task") return { kind: "task" };
  const { chatId, name, appearance } = agent;
  return {
    kind: "bot",
    bot:
      chatId === null || name === null
        ? null
        : // The bot of an agent is in the agent's task.
          { chatId, taskId: author.agent?.taskId ?? null, appearance },
  };
}
