/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * jsdom computes no layout, so scan for classes that break centring.
 * Parent layout changes can bypass the scan. The structural tests in
 * `window-host-modal-host.test.tsx` cover the body shell.
 */
const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The files whose alignment `LocalHostBodyShell` owns.
 *
 * Listed explicitly rather than globbed. The gate's own fallback card
 * (`host-readiness-controller.tsx`) is drawn through the shared `HostBootCard`
 * and composes this family's body by import; its own lines carry no
 * alignment of their own to guard, so a glob over the host surfaces would only
 * widen the list without adding a claim.
 */
const BODY_FAMILY: readonly string[] = [
  "components/local-host-loading.tsx",
  "components/layout/dialogs/window-host-modal.tsx",
  "components/layout/dialogs/window-host-modal-host.tsx",
  "components/host/bootstrap-attempt-details.tsx",
];

/**
 * The LEFT-alignment utilities that would break this surface now.
 *
 * `items-start` is useful on rows (for example, a
 * multi-line label beside a fixed-height control), and banning it would
 * produce a waiver on nearly every line and teach the next reader that the
 * marker is noise.
 */
const OFF_AXIS = /\bself-start\b|\bjustify-start\b|\btext-left\b/;

/**
 * Opt-out, which must carry a reason. Same shape and rationale as
 * `muted-fill-ok`: the exemption sits ON the line it excuses, beside the
 * evidence, instead of in a file-level list that silently widens.
 *
 * A legitimate reason names a ROW rather than the column - a control whose own
 * contents are centred within a fixed-size box (an icon in a square button) is
 * not competing with the card's alignment.
 *
 * ⚠ NOT a bare `\S`, and that was a real defect found by the reasonless-waiver
 * test below. With `\S`, a bare `{/* align-ok: *}` is HONOURED: the comment's own
 * closing `*` satisfies "some non-space character followed the colon". So the
 * mechanism designed to force a reason accepted a waiver with none, in the one
 * comment form used most often in JSX. The sibling `muted-fill-ok` marker had the
 * identical hole; it was closed in `a61df520`.
 *
 * Match the sibling guard. Only the comment terminator is excluded,
 * since a real reason can begin with a digit or slash.
 */
const ALLOW_MARKER = /align-ok:\s*(?!\*\/)\S/;

/** How many lines above an offence an annotation may sit and still cover it. */
const MARKER_LOOKBEHIND = 4;

/**
 * Prose about a class is not that class.
 *
 * The family's comments may name a banned class to say why it is not used, and
 * a guard that flagged its own documentation would be deleted for crying wolf.
 */
function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("{/*")
  );
}

function findOffAxis(source: string, label: string): readonly string[] {
  const lines = source.split("\n");
  return lines.flatMap((line, index) => {
    if (isCommentLine(line) || !OFF_AXIS.test(line)) return [];
    const window = lines.slice(
      Math.max(0, index - MARKER_LOOKBEHIND),
      index + 1,
    );
    if (window.some((candidate) => ALLOW_MARKER.test(candidate))) return [];
    return [`${label}:${String(index + 1)}`];
  });
}

function readFamilyFile(relative: string): string {
  return readFileSync(path.join(SRC_DIR, relative), "utf8");
}

describe("the local-bootstrap body's one alignment", () => {
  it("carries no LEFT-aligning utility anywhere in the body family", () => {
    const offences = BODY_FAMILY.flatMap((relative) =>
      findOffAxis(readFamilyFile(relative), relative),
    );

    expect(offences).toEqual([]);
  });

  // A planted violation distinguishes a clean tree from a broken scan.
  it.each([
    ["self-start", '  <button className="inline-flex self-start gap-1" />'],
    [
      "justify-start",
      '  <div className="flex w-full justify-start">{action}</div>',
    ],
    ["text-left", '  <p className="text-left text-ui-xs">Waiting…</p>'],
  ])("flags a planted %s", (_label, planted) => {
    expect(findOffAxis(planted, "planted.tsx")).toHaveLength(1);
  });

  it("does NOT flag items-start, which is correct on a row", () => {
    const row = '  <div className="flex items-start justify-between" />';
    expect(findOffAxis(row, "row.tsx")).toEqual([]);
  });

  it("does NOT flag a comment that discusses the banned classes", () => {
    const prose = "  // NOT `self-start` here: alignment is the shell's.";
    expect(findOffAxis(prose, "prose.tsx")).toEqual([]);
  });

  it("honours an align-ok annotation, and only with a reason", () => {
    const excused = [
      "  {/* align-ok: a log block reads left-to-right whatever the card does */}",
      '  <pre className="text-left font-mono" />',
    ].join("\n");
    expect(findOffAxis(excused, "excused.tsx")).toEqual([]);

    // A bare marker with no reason must NOT excuse anything: an unexplained
    // waiver is the file-level allowlist this mechanism exists to avoid.
    const bare = [
      "  {/* align-ok: */}",
      '  <pre className="text-left font-mono" />',
    ].join("\n");
    expect(findOffAxis(bare, "bare.tsx")).toHaveLength(1);

    const punctuationLed = [
      "  {/* align-ok: /2 of the log block, still left-to-right */}",
      '  <pre className="text-left font-mono" />',
    ].join("\n");
    expect(findOffAxis(punctuationLed, "punctuation.tsx")).toEqual([]);
  });
});
