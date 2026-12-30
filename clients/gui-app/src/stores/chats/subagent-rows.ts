import { segmentKey } from "./segment-block-ids";
import type {
  ChatMessage,
  SubagentSegment,
} from "@/stores/composer/chat-store";

interface Workers {
  readonly paths: ReadonlyMap<string, readonly SubagentSegment[]>;
  readonly owners: ReadonlyMap<string, SubagentSegment | null>;
}

// Rows are immutable. A word replaces its row, leaving the other rows'
// paths and child ownership valid without opening their segments.
const byRow = new WeakMap<ChatMessage, Workers>();

const empty: Workers = { paths: new Map(), owners: new Map() };

export function rowWorkers(row: ChatMessage): Workers {
  const cached = byRow.get(row);
  if (cached) return cached;
  const roots = row.segments.filter((segment) => segment.kind === "subagent");
  if (!roots.length) {
    byRow.set(row, empty);
    return empty;
  }
  const paths = new Map<string, readonly SubagentSegment[]>();
  const owners = new Map<string, SubagentSegment | null>();
  function visit(
    card: SubagentSegment,
    ancestors: readonly SubagentSegment[],
  ): void {
    const path = [...ancestors, card];
    // A bare address still picks the first occurrence, as on earlier hosts.
    if (!paths.has(card.id)) paths.set(card.id, path);
    const key = segmentKey(card);
    if (!paths.has(key)) paths.set(key, path);
    for (const child of card.children) {
      const owner = owners.get(child.id);
      owners.set(child.id, owner === undefined || owner === card ? card : null);
      if (child.kind === "subagent") visit(child, path);
    }
  }
  for (const root of roots) visit(root, []);
  const workers = { owners, paths };
  byRow.set(row, workers);
  return workers;
}
