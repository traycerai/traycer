import { segmentKey } from "./segment-block-ids";
import type {
  ChatMessage,
  SubagentSegment,
} from "@/stores/composer/chat-store";

interface Workers {
  readonly ids: readonly string[];
  readonly paths: ReadonlyMap<string, readonly SubagentSegment[]>;
  readonly owners: ReadonlyMap<string, SubagentSegment | null>;
  scoped?: {
    readonly collisions: readonly string[];
    readonly row: ChatMessage;
  };
}

// Rows are immutable. A word replaces its row, leaving the other rows'
// ownership and collision checks valid without opening their segments.
const byRow = new WeakMap<ChatMessage, Workers>();

const empty: Workers = { ids: [], paths: new Map(), owners: new Map() };

export function rowWorkers(row: ChatMessage): Workers {
  const cached = byRow.get(row);
  if (cached) return cached;
  const roots = row.segments.filter((segment) => segment.kind === "subagent");
  if (!roots.length) {
    byRow.set(row, empty);
    return empty;
  }
  const paths = new Map<string, readonly SubagentSegment[]>();
  const ids: string[] = [];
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
    ids.push(card.id);
    for (const child of card.children) {
      const owner = owners.get(child.id);
      owners.set(child.id, owner === undefined || owner === card ? card : null);
      if (child.kind === "subagent") visit(child, path);
    }
  }
  for (const root of roots) visit(root, []);
  const workers = { ids, owners, paths };
  byRow.set(row, workers);
  return workers;
}

// Expansion survives tab close under the original id. Only a collision
// needs a temporary, record-local key. Navigation always uses segmentKey.
export function subagentOpenId(card: SubagentSegment): string {
  return card.sharedBlockId ? segmentKey(card) : card.id;
}

export function scopeRepeatedWorkers(
  rows: readonly ChatMessage[],
): readonly ChatMessage[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    for (const id of rowWorkers(row).ids) {
      if (seen.has(id)) repeated.add(id);
      seen.add(id);
    }
  }
  if (!repeated.size) return rows;
  function scope(card: SubagentSegment): SubagentSegment {
    return {
      ...card,
      sharedBlockId: repeated.has(card.id),
      children: card.children.map((child) =>
        child.kind === "subagent" ? scope(child) : child,
      ),
    };
  }
  return rows.map((row) => {
    const workers = rowWorkers(row);
    const collisions = workers.ids.filter((id) => repeated.has(id));
    if (!collisions.length) return row;
    const prior = workers.scoped;
    if (
      prior &&
      collisions.length === prior.collisions.length &&
      collisions.every((id, i) => id === prior.collisions[i])
    )
      return prior.row;
    const scoped = {
      ...row,
      segments: row.segments.map((segment) =>
        segment.kind === "subagent" ? scope(segment) : segment,
      ),
    };
    workers.scoped = { collisions, row: scoped };
    return scoped;
  });
}
