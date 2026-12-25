export interface DiffLine {
  readonly kind: "hunk" | "add" | "delete" | "context" | "note";
  readonly before: number | null;
  readonly after: number | null;
  readonly text: string;
}
/** A `hunk` row stands for the unchanged lines left out above a hunk. */
export interface HunkLine extends DiffLine {
  readonly kind: "hunk";
  readonly before: number;
  readonly after: number;
  readonly hidden: number;
}
export function isHunk(line: DiffLine): line is HunkLine {
  return line.kind === "hunk";
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Rows of a unified patch, file headers left out. */
export function parsePatch(patch: string): readonly DiffLine[] {
  const rows: DiffLine[] = [];
  let before = 0;
  let after = 0;
  let beforeLeft = 0;
  let afterLeft = 0;
  let next = 1;
  const source = patch.split("\n");
  if (source.at(-1) === "") source.pop();
  for (const raw of source) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("\\")) {
      rows.push({
        kind: "note",
        before: null,
        after: null,
        text: "No newline at end of file",
      });
      continue;
    }
    // Counts, not prefixes, say where a hunk ends: a deleted "-- x" line looks
    // like a file header.
    if (beforeLeft > 0 || afterLeft > 0) {
      const text = line.slice(1);
      if (line.startsWith("+")) {
        rows.push({ kind: "add", before: null, after, text });
        after += 1;
        afterLeft -= 1;
      } else if (line.startsWith("-")) {
        rows.push({ kind: "delete", before, after: null, text });
        before += 1;
        beforeLeft -= 1;
      } else {
        rows.push({ kind: "context", before, after, text });
        before += 1;
        after += 1;
        beforeLeft -= 1;
        afterLeft -= 1;
      }
      next = after;
      continue;
    }
    const hunk = HUNK.exec(line);
    if (!hunk) {
      if (line.startsWith("diff --git ")) next = 1;
      continue;
    }
    beforeLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
    afterLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
    // An empty side names the line before it.
    before = Number(hunk[1]) + (beforeLeft === 0 ? 1 : 0);
    after = Number(hunk[3]) + (afterLeft === 0 ? 1 : 0);
    const hidden = after - next;
    if (hidden > 0) {
      const gap: HunkLine = {
        kind: "hunk",
        before,
        after,
        hidden,
        text: hunk[5],
      };
      rows.push(gap);
    }
  }
  return rows;
}

/**
 * Fills the opened gaps from the whole new file, and adds the gap below the
 * last hunk, which a patch does not mention.
 */
export function fillGaps(
  rows: readonly DiffLine[],
  file: readonly string[] | null,
  opened: ReadonlySet<number>,
): readonly DiffLine[] {
  if (file === null) return rows;
  const filled: DiffLine[] = [];
  let before = 1;
  let after = 1;
  function open(gap: HunkLine) {
    for (let line = gap.after - gap.hidden; line < gap.after; line += 1)
      filled.push({
        kind: "context",
        before: line + gap.before - gap.after,
        after: line,
        text: file?.[line - 1] ?? "",
      });
  }
  function put(gap: HunkLine) {
    if (opened.has(gap.after)) open(gap);
    else filled.push(gap);
  }
  for (const row of rows) {
    if (isHunk(row)) {
      put(row);
      continue;
    }
    filled.push(row);
    if (row.before !== null) before = row.before + 1;
    if (row.after !== null) after = row.after + 1;
  }
  const hidden = file.length - after + 1;
  if (rows.length > 0 && hidden > 0)
    put({
      kind: "hunk",
      before: before + hidden,
      after: after + hidden,
      hidden,
      text: "",
    });
  return filled;
}

/** The two texts a diff is made of, and where each row sits in them. */
export function diffSides(rows: readonly DiffLine[]): {
  readonly before: string;
  readonly after: string;
  readonly rows: readonly { side: "before" | "after"; line: number }[];
} {
  const before: string[] = [];
  const after: string[] = [];
  const at = rows.map((row) => {
    if (row.kind === "delete") {
      before.push(row.text);
      return { side: "before" as const, line: before.length - 1 };
    }
    if (row.kind === "context") before.push(row.text);
    after.push(row.kind === "add" || row.kind === "context" ? row.text : "");
    return { side: "after" as const, line: after.length - 1 };
  });
  return {
    before: rows.some((row) => row.kind === "delete") ? before.join("\n") : "",
    after: after.join("\n"),
    rows: at,
  };
}
