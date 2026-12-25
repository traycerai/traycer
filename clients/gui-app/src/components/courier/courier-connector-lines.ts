import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/connector-proposal";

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
    case undefined:
      return null;
  }
}

/** A line's own words, as it draws them and find reads them. */
export function connectorLineText(line: DrawnConnectorLine): string {
  return line.kind === "receiver"
    ? `${connectorHeaderLabel(connectorProviderLabel(line.provider))} › ${line.receiver}`
    : line.line;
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
