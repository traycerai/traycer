import type { Table } from "./types";

const WIDE =
  /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60\u{1f000}-\u{1faff}]/u;

/** About how wide `text` is in the system font, in ems. */
export function textEms(text: string): number {
  let ems = 0;
  for (const letter of text) {
    if (/[ilj.,:;'|!()[\]{} ]/.test(letter)) ems += 0.3;
    else if (/[mwMW@%]/.test(letter)) ems += 0.88;
    else if (/[A-Z]/.test(letter)) ems += 0.68;
    else ems += WIDE.test(letter) ? 1.05 : 0.56;
  }
  return ems;
}

const NARROWEST = 3;
const WIDEST = 15;
const WIDEST_WORD = 22;

/**
 * The width of each column in ems of text. A column is as wide as its longest
 * cell up to a comfortable measure, and never narrower than its longest word,
 * so a row wraps between words and every row lines up without being measured.
 */
export function columnEms(table: Table): readonly number[] {
  const rows = [table.head, ...table.rows];
  const count = rows.reduce((most, row) => Math.max(most, row.length), 0);
  return Array.from({ length: count }, (_, column) => {
    let line = 0;
    let word = 0;
    for (const row of rows) {
      const text = row[column]?.text.trim() ?? "";
      // Code is wider than the system font, and headers are bold.
      line = Math.max(line, textEms(text) * 1.08);
      if (line > WIDEST)
        for (const part of text.split(/\s+/))
          word = Math.max(word, textEms(part) * 1.08);
    }
    return Math.max(
      NARROWEST,
      Math.min(line, WIDEST),
      Math.min(word, WIDEST_WORD),
    );
  });
}
