const ACCOUNT = "@traycerai";

/** Skip directory reads for comments that cannot possibly address a bot. */
export function startsConnectorMention(text: string): boolean {
  const start = text.trimStart();
  return (
    start.slice(0, ACCOUNT.length).toLowerCase() === ACCOUNT &&
    (start[ACCOUNT.length] === " " || start[ACCOUNT.length] === "\t")
  );
}

/** The address typed at the start of a comment, using the bot's current title. */
export function connectorMentionPrefix(botName: string): string | null {
  const name = botName.trim().replace(/[ \t]+/g, " ");
  if (!name || /[\r\n\u2028\u2029]/u.test(name)) return null;
  return `${ACCOUNT} ${name}`;
}

export function connectorMentionText(botName: string): string | null {
  const prefix = connectorMentionPrefix(botName);
  return prefix === null ? null : `${prefix}, …`;
}

/** Only spaces and tabs may separate words within the address. */
export function matchesConnectorMention(
  text: string,
  botName: string,
): boolean {
  const prefix = connectorMentionPrefix(botName);
  if (prefix === null) return false;
  const literal = prefix
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll(" ", "[ \\t]+");
  return new RegExp(`^${literal}(?=$|[\\s,:.!?;])`, "iu").test(
    text.trimStart(),
  );
}
