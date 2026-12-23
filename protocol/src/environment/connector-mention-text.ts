const ACCOUNT = "@traycerai";
const LINE_BREAK = /[\r\n\u2028\u2029]/u;

/** Skip directory reads for comments that cannot possibly address a bot. */
export function startsConnectorMention(text: string): boolean {
  const start = text.trimStart();
  return (
    start.slice(0, ACCOUNT.length).toLowerCase() === ACCOUNT &&
    (start[ACCOUNT.length] === " " || start[ACCOUNT.length] === "\t")
  );
}

export function normalizeConnectorMentionName(mentionName: string): string {
  return mentionName.trim().replace(/[ \t]+/g, " ");
}

/** The address typed at the start of a comment, using the workspace mention name. */
export function connectorMentionPrefix(mentionName: string): string | null {
  const name = normalizeConnectorMentionName(mentionName);
  if (!name || LINE_BREAK.test(name)) return null;
  return `${ACCOUNT} ${name}`;
}

export function connectorMentionText(mentionName: string): string | null {
  const prefix = connectorMentionPrefix(mentionName);
  return prefix === null ? null : `${prefix}, …`;
}

/** What a person types to reach a bot in a chat channel. */
export function connectorChatMentionText(
  provider: "discord" | "teams",
  mentionName: string,
): string {
  const name = normalizeConnectorMentionName(mentionName);
  return provider === "teams"
    ? `@Traycer ${name}`
    : `/traycer, then pick ${name}`;
}

export function matchesConnectorMention(
  text: string,
  mentionName: string,
): boolean {
  const prefix = connectorMentionPrefix(mentionName);
  return prefix !== null && matchesMentionName(text, prefix);
}

/** Whether the text starts with the full name. Only spaces and tabs may
 * separate its words. */
export function matchesMentionName(text: string, mentionName: string): boolean {
  const name = normalizeConnectorMentionName(mentionName);
  if (!name || LINE_BREAK.test(name)) return false;
  const literal = name
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll(" ", "[ \\t]+");
  return new RegExp(`^${literal}(?=$|[\\s,:.!?;])`, "iu").test(
    text.trimStart(),
  );
}
