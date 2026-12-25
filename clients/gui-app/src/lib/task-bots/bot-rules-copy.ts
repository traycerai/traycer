import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";

/** What a service keeps in a bot, as far as its count goes. */
interface CountedRule {
  readonly provider: ConnectorProviderId;
}

interface NamedRule extends CountedRule {
  readonly name: string;
}

interface ListedRule extends CountedRule {
  readonly kind: ConnectorInUseItem["kind"];
}

/** "webhook" while every rule is one, "trigger" once another service has any. */
function botRuleNoun(rules: readonly CountedRule[]): string {
  const noun = rules.every((rule) => rule.provider === "webhook")
    ? "webhook"
    : "trigger";
  return rules.length === 1 ? noun : `${noun}s`;
}

/** "2 webhooks", or "3 triggers" with another service among them. */
export function countBotRules(rules: readonly CountedRule[]): string {
  return `${String(rules.length)} ${botRuleNoun(rules)}`;
}

const ruleNames = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * A window's parts for what goes: "3 triggers", then "Jira name". A bot's own
 * name in Jira is a line of its own and none of the triggers counted.
 */
export function removedBotRuleParts(
  rules: readonly ListedRule[],
): readonly string[] {
  const counted = rules.filter(
    (rule) => rule.provider !== "jira" || rule.kind !== "channel",
  );
  return [
    ...(counted.length > 0 ? [countBotRules(counted)] : []),
    ...(counted.length < rules.length ? ["Jira name"] : []),
  ];
}

/**
 * The line above what an archive removes. Jira's lines carry their own count,
 * so a list that shows them has a heading; anything else says the count here.
 */
export function botRulesRemovedSentence(
  rules: readonly ListedRule[],
  listed: boolean,
): string {
  if (listed && rules.some((rule) => rule.provider === "jira")) {
    return "Removed for good";
  }
  const verb = rules.length === 1 ? "is" : "are";
  return `${ruleNames.format(removedBotRuleParts(rules))} ${verb} removed for good.`;
}

/** What a delete of the chats that receive `rules` says happens to them. */
export function rulesReturnSentence(
  rules: readonly NamedRule[],
  whose: "Its" | "Their",
  botName: string,
): string {
  const names = ruleNames.format(rules.map((rule) => rule.name));
  return `${whose} ${botRuleNoun(rules)} ${names} ${rules.length === 1 ? "goes" : "go"} back to ${botName}.`;
}
