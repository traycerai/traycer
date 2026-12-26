import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";

/** What a service keeps in a bot, as far as its count goes. */
interface CountedRule {
  readonly provider: ConnectorProviderId;
}

interface NamedRule extends CountedRule {
  readonly name: string;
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

/** What a delete of the chats that receive `rules` says happens to them. */
export function rulesReturnSentence(
  rules: readonly NamedRule[],
  whose: "Its" | "Their",
  botName: string,
): string {
  const names = ruleNames.format(rules.map((rule) => rule.name));
  return `${whose} ${botRuleNoun(rules)} ${names} ${rules.length === 1 ? "goes" : "go"} back to ${botName}.`;
}
