const ACCOUNT = "@traycerai";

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
  if (!name || /[\r\n\u2028\u2029]/u.test(name)) return null;
  return `${ACCOUNT} ${name}`;
}

export function connectorMentionText(mentionName: string): string | null {
  const prefix = connectorMentionPrefix(mentionName);
  return prefix === null ? null : `${prefix}, …`;
}

/** Only spaces and tabs may separate words within the address. */
export function matchesConnectorMention(
  text: string,
  mentionName: string,
): boolean {
  const prefix = connectorMentionPrefix(mentionName);
  if (prefix === null) return false;
  const literal = prefix
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll(" ", "[ \\t]+");
  return new RegExp(`^${literal}(?=$|[\\s,:.!?;])`, "iu").test(
    text.trimStart(),
  );
}
