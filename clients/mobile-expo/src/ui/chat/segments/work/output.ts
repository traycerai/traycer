export interface Preview {
  readonly text: string;
  /** Whether the preview leaves anything out. */
  readonly cut: boolean;
}

/**
 * The first lines of an output. It stops reading at the limit, so a preview of
 * a very long output costs no more than a short one.
 */
export function previewOf(
  text: string,
  limits: { readonly lines: number; readonly characters: number },
): Preview {
  let end = 0;
  for (let line = 0; line < limits.lines; line += 1) {
    const next = text.indexOf("\n", end);
    if (next === -1) {
      end = text.length;
      break;
    }
    end = next + 1;
    if (end > limits.characters) break;
  }
  const stop = Math.min(end, limits.characters);
  const cut = text.slice(stop).trim().length > 0;
  return { text: cut ? text.slice(0, stop).trimEnd() : text.trimEnd(), cut };
}

/**
 * The opening of a long markdown body, cut between two blocks and never
 * inside a code fence.
 */
export function openingOf(markdown: string, limit: number): Preview {
  if (markdown.length <= limit * 1.5) return { text: markdown, cut: false };
  let at = 0;
  let safe = 0;
  let fence: string | null = null;
  while (at < markdown.length && (at <= limit || safe === 0)) {
    const newline = markdown.indexOf("\n", at);
    const end = newline === -1 ? markdown.length : newline;
    const line = markdown.slice(at, end).trim();
    const mark = /^(`{3,}|~{3,})/.exec(line)?.[1] ?? null;
    if (fence === null) {
      if (mark !== null) fence = mark;
      else if (line === "" && at > 0) safe = at;
    } else if (mark !== null && mark.startsWith(fence) && line === mark) {
      fence = null;
    }
    at = end + 1;
  }
  return safe === 0
    ? { text: markdown, cut: false }
    : { text: markdown.slice(0, safe).trimEnd(), cut: true };
}

/** A result that is one JSON object or list, indented; any other as it is. */
export function indentedJson(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return text;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return text;
  }
}

/** The newest part of a growing text, from a new paragraph or a whole word. */
export function tailOf(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const from = text.length - limit;
  const paragraph = text.indexOf("\n\n", from);
  if (paragraph !== -1 && paragraph <= text.length - limit / 4)
    return text.slice(paragraph + 2);
  const word = text.indexOf(" ", from);
  return text.slice(word === -1 || word > from + limit / 4 ? from : word + 1);
}
