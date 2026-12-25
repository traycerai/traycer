/** The text of a field with what is selected in it. */
export interface Typed {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Puts a sign on both sides of the selection, or takes it away. */
export function toggleSign({ text, start, end }: Typed, sign: string): Typed {
  const before = text.slice(0, start);
  const words = text.slice(start, end);
  const after = text.slice(end);
  const { length } = sign;
  // `*` beside a selection may be half of the `**` that makes it bold.
  const alone = sign !== "*" || /(?:^|[^*])(?:\*{2})*\*$/.exec(before) !== null;
  if (before.endsWith(sign) && after.startsWith(sign) && alone)
    return {
      text: before.slice(0, -length) + words + after.slice(length),
      start: start - length,
      end: end - length,
    };
  // A sign does not count beside a space.
  const lead = words.length - words.trimStart().length;
  const inner = words.trim();
  const from = start + (inner === "" ? 0 : lead);
  return {
    text:
      text.slice(0, from) +
      sign +
      inner +
      sign +
      text.slice(from + inner.length),
    start: from + length,
    end: from + length + inner.length,
  };
}

/** Makes the selection a link, with its address ready to be typed. */
export function addLink({ text, start, end }: Typed): Typed {
  const words = text.slice(start, end);
  const isAddress = /^(?:https?:\/\/|mailto:)\S+$/.test(words);
  const link = isAddress ? `[](${words})` : `[${words}]()`;
  const caret = start + (isAddress || words === "" ? 1 : link.length - 1);
  return {
    text: text.slice(0, start) + link + text.slice(end),
    start: caret,
    end: caret,
  };
}

const LINE_SIGN = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] |#{1,6} |> )?/;

export type LineStyle = "bullets" | "numbers" | "tasks" | "quote" | "heading";

function signFor(style: LineStyle, index: number, first: string): string {
  switch (style) {
    case "bullets":
      return "- ";
    case "numbers":
      return `${index + 1}. `;
    case "tasks":
      return "- [ ] ";
    case "quote":
      return "> ";
    case "heading": {
      const level = /^\s*(#{1,6}) /.exec(first)?.[1].length ?? 0;
      return level >= 3 ? "" : "#".repeat(level + 1) + " ";
    }
  }
}

function has(line: string, style: LineStyle): boolean {
  switch (style) {
    case "bullets":
      return /^\s*[-*+] (?!\[[ xX]\] )/.test(line);
    case "numbers":
      return /^\s*\d+[.)] /.test(line);
    case "tasks":
      return /^\s*[-*+] \[[ xX]\] /.test(line);
    case "quote":
      return /^\s*> /.test(line);
    case "heading":
      return false;
  }
}

/**
 * Starts every selected line with the style's sign, or takes it away when they
 * all have it. A heading goes one level down each time, then back to text.
 */
export function toggleLines(
  { text, start, end }: Typed,
  style: LineStyle,
): Typed {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const last = text.indexOf("\n", end);
  const to = last < 0 ? text.length : last;
  const lines = text.slice(from, to).split("\n");
  const remove = lines.every((line) => has(line, style));
  const next = lines.map((line, index) =>
    line.replace(
      LINE_SIGN,
      (_, space: string) =>
        space + (remove ? "" : signFor(style, index, lines[0])),
    ),
  );
  const grown = next.join("\n").length - (to - from);
  const first = next[0].length - lines[0].length;
  return {
    text: text.slice(0, from) + next.join("\n") + text.slice(to),
    start: Math.max(from, start + first),
    end: Math.max(from, end + grown),
  };
}

const LIST_LINE = /^(\s*(?:> )?)([-*+]|(\d+)([.)]))( \[[ xX]\])? (.*)$/;

/**
 * What the text becomes when Return was just pressed in a list: the next item
 * is started, or an item with nothing in it moves out a level or ends the list.
 * `null` when the change was anything else.
 */
export function continueList(before: string, after: string): string | null {
  if (after.length !== before.length + 1) return null;
  let at = 0;
  while (at < before.length && before[at] === after[at]) at++;
  if (after[at] !== "\n" || after.slice(at + 1) !== before.slice(at))
    return null;
  // Return at the end of a line looks the same as at the start of the next.
  if (at < before.length && before[at - 1] === "\n" && before[at - 2] !== "\n")
    at--;
  const from = before.lastIndexOf("\n", at - 1) + 1;
  const item = LIST_LINE.exec(before.slice(from, at));
  if (item === null) return null;
  const [line, indent, bullet, number, dot, box, words] = item;
  if (words.trim() === "")
    return (
      before.slice(0, from) +
      (line.startsWith("  ") ? line.slice(2) : "\n") +
      before.slice(at)
    );
  const sign = number === undefined ? bullet : `${Number(number) + 1}${dot}`;
  return (
    after.slice(0, at + 1) +
    `${indent}${sign}${box === undefined ? "" : " [ ]"} ` +
    after.slice(at + 1)
  );
}
