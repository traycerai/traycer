/**
 * The command an unchecked-command warning names: the text after its
 * message's first `: `, or the whole message when it has none. The warning's
 * line draws this and nothing else of the message.
 */
export function uncheckedCommandOf(message: string | null): string {
  const text = message ?? "";
  const colon = text.indexOf(": ");
  return colon === -1 ? text : text.slice(colon + 2);
}
