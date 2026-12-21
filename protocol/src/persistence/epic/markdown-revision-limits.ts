// The editor must represent each decoded string. The canonical envelope
// holds both representations and can escape each UTF-16 unit as six bytes.
export const MAX_MARKDOWN_STRING_UNITS = 536_870_888;
export const MAX_MARKDOWN_REVISION_BYTES =
  12 * MAX_MARKDOWN_STRING_UNITS + 64 * 1024 * 1024;

export class MarkdownDocumentTooLargeError extends Error {
  constructor() {
    super("A document in this task is too large to migrate.");
    this.name = "MarkdownDocumentTooLargeError";
  }
}

export function addMarkdownStringUnits(
  previous: number,
  added: number,
): number {
  const units = previous + added;
  if (units > MAX_MARKDOWN_STRING_UNITS)
    throw new MarkdownDocumentTooLargeError();
  return units;
}
