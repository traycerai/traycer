/**
 * Edits typed while a document was ended, and the document the pool rebuilt
 * for it: the ~8 MB (82-edit) train and multi-row table-cell edits.
 */
import { describe, it } from "vitest";
import * as Y from "yjs";
import {
  WORDS,
  installHeldBodyJournalSuiteHooks,
} from "@/lib/registries/test-support/held-body-journal-suite";
import { line } from "@/lib/registries/test-support/held-body-worlds";
import {
  TEXT,
  type Typing,
  arriveInSeveralWrites,
  inOrder,
} from "./epic-session-ended-document-edits-over-the-limit-scene";

installHeldBodyJournalSuiteHooks();

const ROWS = 250;
const CELLS = 4;
const cellText = (index: number, row: number, cell: number): string =>
  `table ${String(index)} row ${String(row)} cell ${String(cell)} `.padEnd(
    90,
    "c",
  );

/** A table of 250 rows of four cells after the last block. */
const TABLES: Typing = {
  edit: (_world, index) => (fragment) => {
    const table = new Y.XmlElement("table");
    table.insert(
      0,
      inOrder(ROWS, (row) => {
        const tableRow = new Y.XmlElement("tableRow");
        tableRow.insert(
          0,
          inOrder(CELLS, (cell) => {
            const tableCell = new Y.XmlElement("tableCell");
            const paragraph = new Y.XmlElement("paragraph");
            paragraph.insert(0, [new Y.XmlText(cellText(index, row, cell))]);
            tableCell.insert(0, [paragraph]);
            return tableCell;
          }),
        );
        return tableRow;
      }),
    );
    fragment.insert(fragment.length, [table]);
  },
  whole: (count) => [
    ...line(WORDS),
    ...inOrder(count, (index) =>
      inOrder(ROWS, (row) =>
        inOrder(CELLS, (cell) => cellText(index, row, cell)).join("|"),
      ).join("|"),
    ),
  ],
};

describe("edits held over the limit, and the document rebuilt after it ended", () => {
  it("eighty-two edits, about 8 MB: the same, and the edits waiting behind the first write are not joined over the limit either", async () => {
    await arriveInSeveralWrites(TEXT, 82);
  }, 300_000);

  it("table cells: they arrive in several writes of at most 1,048,576 bytes, one at a time, and the document is not ended again", async () => {
    await arriveInSeveralWrites(TABLES, 12);
  }, 120_000);
});
