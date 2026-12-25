import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";
import { rowProvider } from "@/components/chat/segments/trigger-row-words";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";

/** The kinds of line this app draws. */
export type DrawnConnectorLine = Extract<
  ConnectorLine,
  { kind: "changed" | "watching" | "receiver" }
>;

/** `line` when it is drawn. Any other leaves its call as it is without one. */
export function drawnConnectorLine(
  line: ConnectorLine | undefined,
): DrawnConnectorLine | null {
  switch (line?.kind) {
    case "changed":
    case "watching":
    case "receiver":
      return line;
    // Each is a card of its own.
    case "recent":
    case "waited":
    case "place":
    case undefined:
      return null;
  }
}

/** The tools whose quiet lines the computer writes as blocks of their own. */
const LINE_TOOLS: ReadonlySet<string> = new Set([
  "traycer_propose_trigger",
  "traycer_pagerduty_note",
]);

/**
 * Whether a call is a block the computer wrote for a quiet line alone, a
 * trigger's or a PagerDuty note's, which draws only that line even in the
 * Detailed view.
 */
export function isConnectorLineOnly(segment: {
  readonly toolName: string;
  readonly triggerProposal?: unknown;
  readonly deferredTriggerProposal?: unknown;
  readonly connectorLine?: ConnectorLine;
}): boolean {
  return (
    drawnConnectorLine(segment.connectorLine) !== null &&
    segment.triggerProposal === undefined &&
    segment.deferredTriggerProposal === undefined &&
    LINE_TOOLS.has(traycerToolName(segment.toolName))
  );
}

/** A line's own words, as it draws them and find reads them. */
export function connectorLineText(
  line: DrawnConnectorLine,
  botName: string | null,
): string {
  // Its card is live, and marks only the service's name for find.
  if (line.kind === "watching" && rowProvider(line.provider) !== null)
    return connectorProviderLabel(line.provider);
  if (line.kind !== "receiver") return line.line;
  const provider = connectorHeaderLabel(connectorProviderLabel(line.provider));
  const receiver =
    line.receiver === null
      ? botName?.trim() || null
      : line.receiver.name.trim() || null;
  return receiver === null ? provider : `${provider} › ${receiver}`;
}

const lines = new WeakMap<object, DrawnConnectorLine>();

/**
 * The line a projected call draws about one of the bot's services, in place of
 * the call, or `null` for a segment that is no such line.
 */
export function courierConnectorLineOf(
  item: object,
): DrawnConnectorLine | null {
  return lines.get(item) ?? null;
}

export function markCourierConnectorLine<T extends object>(
  item: T,
  line: DrawnConnectorLine,
): T {
  lines.set(item, line);
  return item;
}
