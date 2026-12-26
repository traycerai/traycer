import type { ConnectorBinding } from "./connector-bindings";

type Rule = Pick<ConnectorBinding, "provider" | "triggers">;

/**
 * The events of the trigger `old` once a bot's `rule` takes its place. One
 * with several events keeps the others: the bot named one. PagerDuty's events
 * have their filters in common, so there they all get the new ones. The server
 * writes this and the bot's card shows it, so both ask here.
 */
export function eventsAfterReplacing(
  old: Rule,
  rule: Rule,
): Rule["triggers"][number][] {
  const next = rule.triggers.at(0);
  if (
    next === undefined ||
    old.triggers.every((event) => event.kind !== next.kind)
  )
    return [...rule.triggers];
  const others = old.triggers.filter((event) => event.kind !== next.kind);
  return [
    next,
    ...(old.provider === "pagerduty"
      ? others.map((event) => ({ ...event, parameters: next.parameters }))
      : others),
  ];
}
