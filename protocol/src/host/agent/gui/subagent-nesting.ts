// Across harnesses, nest child events under the subagent card by default
// so new event types cannot leak into the parent timeline.
import type { RuntimeEvent } from "./agent-runtime";
import { deriveToolInputSummary, toSummaryLine } from "./tool-input-summary";

// Suppress narration and lifecycle events across harnesses. Adapters
// treat top-level errors as terminal, so a child error must stay local.
const SUBAGENT_SUPPRESSED_EVENTS: ReadonlySet<RuntimeEvent["type"]> = new Set([
  "text.delta",
  "text.completed",
  "reasoning.delta",
  "reasoning.completed",
  "turn.started",
  "turn.completed",
  "usage.updated",
  "error",
  "todo.updated",
  "compaction.started",
  "compaction.completed",
]);

function subagentProgressForChildEvent(event: RuntimeEvent): string | null {
  switch (event.type) {
    case "command.started":
      // Keep long or multiline commands to one bounded line.
      return toSummaryLine(event.command);
    case "tool_call.started": {
      const summary = deriveToolInputSummary(event.toolName, event.input);
      return summary === null
        ? event.toolName
        : `${event.toolName} · ${summary}`;
    }
    // tool_call.progress replaces the latest value on the nested block.
    // Appending a card entry per tick would create an unbounded log.
    default:
      return null;
  }
}

/**
 * Nest unsuppressed child events under the card by default. Tool and
 * command starts also add a timestamped progress line unless the command
 * summary is empty.
 */
export function nestChildRuntimeEvent(
  event: RuntimeEvent,
  parentBlockId: string,
  timestamp: number,
): RuntimeEvent[] {
  if (SUBAGENT_SUPPRESSED_EVENTS.has(event.type)) return [];
  const nested: RuntimeEvent = { ...event, parentBlockId };
  const update = subagentProgressForChildEvent(event);
  if (update === null) return [nested];
  return [
    nested,
    {
      type: "subagent.progress",
      blockId: parentBlockId,
      timestamp,
      update,
    },
  ];
}
