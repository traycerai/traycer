// The text transport sends the same quote that is shown in the draft preview.
// Keeping the prefix in the draft also preserves it through back navigation.
export function quote(author: string, text: string) {
  const name = author.replace(/[\r\n]+/g, " ");
  return "> **" + name + "**\n> " + text.replace(/\r?\n/g, "\n> ") + "\n\n";
}

export function splitReply(text: string) {
  const end = text.indexOf("\n\n");
  if (end < 0 || !text.startsWith("> **")) return null;
  const [first, ...lines] = text.slice(0, end).split("\n");
  if (
    !first.endsWith("**") ||
    first.length <= 6 ||
    !lines.length ||
    !lines.every((line) => line.startsWith("> "))
  )
    return null;
  return {
    author: first.slice(4, -2),
    quote: lines.map((line) => line.slice(2)).join("\n"),
    body: text.slice(end + 2),
    prefix: text.slice(0, end + 2),
  };
}
