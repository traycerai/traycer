/** A tab as the viewer draws it. */
export const TAB = "    ";

/** A place in a text: a line from 1, and a character of it as it is drawn. */
export interface Place {
  readonly line: number;
  readonly column: number;
}

/** Where in the text a place is. Past the end of a line it is that end. */
export function caretAt(text: string, { line, column }: Place): number {
  let start = 0;
  for (let at = 1; at < line; at++) {
    const next = text.indexOf("\n", start);
    if (next === -1) break;
    start = next + 1;
  }
  const next = text.indexOf("\n", start);
  const last = next === -1 ? text.length : next;
  const end = last > start && text[last - 1] === "\r" ? last - 1 : last;
  let at = start;
  for (let drawn = 0; at < end && drawn < column; at++)
    drawn += text[at] === "\t" ? TAB.length : 1;
  const inPair = at > start && at < end && /[\uDC00-\uDFFF]/.test(text[at]);
  return inPair ? at + 1 : at;
}
