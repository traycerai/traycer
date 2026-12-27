import {
  diffArrays,
  lineDiff,
  structuredPatch,
  type StructuredPatch,
  type StructuredPatchHunk,
} from "diff";

/** Preserve the library's path for small edits and its whitespace semantics. */
export function filePatch(args: {
  readonly oldFileName: string;
  readonly newFileName: string;
  readonly before: string;
  readonly after: string;
  readonly context: number;
  readonly ignoreWhitespace: boolean;
}): StructuredPatch {
  const { oldFileName, newFileName, before, after, context, ignoreWhitespace } =
    args;
  if (ignoreWhitespace || !before || !after) {
    return structuredPatch(oldFileName, newFileName, before, after, "", "", {
      context,
      ignoreWhitespace,
    });
  }
  // Bound the initial search by edits (a replacement costs two), not file size.
  const patch = structuredPatch(
    oldFileName,
    newFileName,
    before,
    after,
    "",
    "",
    {
      context,
      maxEditLength: 128,
    },
  );
  if (patch !== undefined) return patch;

  const oldLines = lineDiff.tokenize(before, {});
  const newLines = lineDiff.tokenize(after, {});
  return {
    oldFileName,
    newFileName,
    oldHeader: "",
    newHeader: "",
    hunks: buildHunks(oldLines, newLines, context),
  };
}

// A line absent from the opposite side cannot be part of any common
// subsequence. Search only the remaining lines, retaining original positions
// so each gap between matches recovers every deletion and insertion.
function* matches(
  oldLines: string[],
  newLines: string[],
  start: number,
): Generator<[number, number]> {
  function candidates(lines: string[], opposite: string[]): number[] {
    const present = new Set(opposite.slice(start));
    const indices: number[] = [];
    for (let i = start; i < lines.length; i++) {
      if (present.has(lines[i])) indices.push(i);
    }
    return indices;
  }
  const oldIndices = candidates(oldLines, newLines);
  const newIndices = candidates(newLines, oldLines);
  const changes = diffArrays(
    oldIndices.map((i) => oldLines[i]),
    newIndices.map((i) => newLines[i]),
  );
  let i = 0;
  let j = 0;
  for (const change of changes) {
    if (change.removed) i += change.count;
    else if (change.added) j += change.count;
    else {
      for (let k = 0; k < change.count; k++)
        yield [oldIndices[i++], newIndices[j++]];
    }
  }
  // Close a final run of edits as if both files ended with the same sentinel.
  yield [oldLines.length, newLines.length];
}

function append(
  hunk: StructuredPatchHunk,
  prefix: " " | "+" | "-",
  line: string,
): void {
  if (line.endsWith("\n")) hunk.lines.push(prefix + line.slice(0, -1));
  else hunk.lines.push(prefix + line, "\\ No newline at end of file");
  if (prefix !== "+") hunk.oldLines++;
  if (prefix !== "-") hunk.newLines++;
}

function buildHunks(
  oldLines: string[],
  newLines: string[],
  context: number,
): StructuredPatchHunk[] {
  // Match from the front like structuredPatch. Trimming a common suffix
  // would anchor repeated lines to their last occurrence.
  let start = 0;
  while (start < oldLines.length && oldLines[start] === newLines[start])
    start++;

  const hunks: StructuredPatchHunk[] = [];
  let oldPos = start;
  let newPos = start;
  let contextStart = 0;
  function appendContext(hunk: StructuredPatchHunk, end: number): void {
    for (let i = contextStart; i < end; i++) append(hunk, " ", oldLines[i]);
  }

  for (const [oldMatch, newMatch] of matches(oldLines, newLines, start)) {
    if (oldMatch !== oldPos || newMatch !== newPos) {
      let hunk = hunks.at(-1);
      // Merge edits whose surrounding context overlaps or touches.
      if (!hunk || oldPos - contextStart > 2 * context) {
        if (hunk) appendContext(hunk, contextStart + context);
        const leading = Math.min(oldPos, context);
        contextStart = oldPos - leading;
        hunk = {
          oldStart: contextStart + 1,
          newStart: newPos - leading + 1,
          oldLines: 0,
          newLines: 0,
          lines: [],
        };
        hunks.push(hunk);
      }
      appendContext(hunk, oldPos);
      while (oldPos < oldMatch) append(hunk, "-", oldLines[oldPos++]);
      while (newPos < newMatch) append(hunk, "+", newLines[newPos++]);
      contextStart = oldMatch;
    }
    oldPos++;
    newPos++;
  }
  const last = hunks.at(-1);
  if (last)
    appendContext(last, Math.min(oldLines.length, contextStart + context));
  return hunks;
}
