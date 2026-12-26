import type { Author } from "@/lib/skill-store/skill-store-answers";
import {
  agentShown,
  authorName,
  knownMaker,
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

function markOf(author: Author): ValueMark {
  if (author.source !== null) return { kind: "repository" };
  const agent = agentShown(author);
  return { kind: agent === null ? "person" : agent.kind };
}
