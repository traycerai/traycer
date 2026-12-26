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
  readonly ownApp?: ConnectorInUseItem["ownApp"];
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

/** "1 thread", "2 threads". */
export function countOf(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}

/** What an archive or a delete of the bot leaves in Telegram. */
export function staysInTelegram(
  rules: readonly Pick<ConnectorInUseItem, "stays">[],
): readonly string[] {
  return rules.flatMap(({ stays }) =>
    stays === undefined
      ? []
      : [`@${stays} stays in your Telegram until you delete it there.`],
  );
}

const ruleNames = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * A window's parts for what goes: "3 triggers", then "Jira name". A bot's own
 * app in Jira is none of the triggers counted.
 */
export function removedBotRuleParts(
  rules: readonly ListedRule[],
): readonly string[] {
  const counted = rules.filter((rule) => rule.ownApp !== true);
  return [
    ...(counted.length > 0 ? [countBotRules(counted)] : []),
    ...(counted.length < rules.length ? ["Jira name"] : []),
  ];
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
