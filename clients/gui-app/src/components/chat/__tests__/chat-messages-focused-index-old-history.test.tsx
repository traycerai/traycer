import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  CUT_AT,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  rowOf,
  scene,
  settle,
  userRow,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

const OLD: readonly ChatMessage[] = [
  userRow(0, "Old question", 100),
  proseRow(1, "Old answer prose", 200, false),
  bubbleRow(2, "Old send", 300, false),
  proseRow(3, "Old closing prose", 400, false),
];
const HERS = userRow(4, "Her new message", CUT_AT);
const DRAWN = bubbleRow(5, "New reply", CUT_AT + 100, false);
const LEFT_OUT = bubbleRow(6, "Settled progress", CUT_AT + 200, false);
const LAST = bubbleRow(7, "Final reply", CUT_AT + 300, false);
const ROWS = [...OLD, HERS, DRAWN, LEFT_OUT, LAST];

const FOLDED_AT_HERS: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HERS.id,
  at: CUT_AT,
};

function classOf(row: ChatMessage): RowSkeletonEntry["focusedClass"] {
  if (OLD.includes(row)) return "full";
  return row === LEFT_OUT ? "none" : "drawn";
}

const EVERY_ROW: TranscriptWindow = windowOf({
  rowCount: ROWS.length,
  spans: [
    span(
      0,
      ROWS.map((row) => row.id),
    ),
  ],
  skeleton: ROWS.map((row) => ({
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: row.createdAt,
    focusedClass: classOf(row),
  })),
  skeletonComplete: true,
  invalidated: false,
});
const FOCUSED: TranscriptWindow = {
  ...EVERY_ROW,
  focused: { ruleVersion: 1 },
};

async function open(window: TranscriptWindow): Promise<void> {
  mount({ ...scene(FOLDED_AT_HERS, ROWS), transcriptWindow: window });
  await settle();
}

/** The fold's label, which counts the messages it holds. */
function foldLabel(): string {
  return screen.getByTestId("old-history-fold").textContent;
}

/** The drawn rows of `messages`, top to bottom, with how each one reads. */
function drawnRows(messages: readonly ChatMessage[]) {
  return messages
    .flatMap((message) => {
      const row = rowOf(message.id);
      if (row === null) return [];
      return [
        {
          id: message.id,
          top: row.getBoundingClientRect().top,
          text: row.textContent,
          bubbles: row.querySelectorAll('[data-testid="courier-bubble-line"]')
            .length,
        },
      ];
    })
    .sort((left, right) => left.top - right.top)
    .map(({ id, text, bubbles }) => ({ id, text, bubbles }));
}

/** What a chat on `window` shows of its old part, closed and then open. */
async function oldPart(window: TranscriptWindow) {
  await open(window);
  const label = foldLabel();
  const closed = drawnRows(OLD);
  fireEvent.click(foldToggle());
  await settle();
  const opened = drawnRows(OLD);
  cleanup();
  return { label, closed, opened };
}

describe("a folded old history over a Focused index", () => {
  it("folds and opens the old part as over every row", async () => {
    const everyRow = await oldPart(EVERY_ROW);
    const focused = await oldPart(FOCUSED);

    expect(focused.label).toContain("message");
    expect(focused.label).toBe(everyRow.label);
    expect(focused.closed).toEqual([]);
    expect(focused.opened.map((row) => row.id)).toEqual(
      OLD.map((row) => row.id),
    );
    expect(focused.opened.map((row) => row.bubbles)).toEqual([0, 0, 0, 0]);
    expect(focused.opened).toEqual(everyRow.opened);
  });

  it("draws the rows after the cut by the Focused rule", async () => {
    await open(FOCUSED);

    const after = drawnRows([HERS, DRAWN, LEFT_OUT, LAST]);
    expect(after.map((row) => row.id)).toEqual([HERS.id, DRAWN.id, LAST.id]);
    expect(screen.queryByText("Settled progress")).toBeNull();
  });
});
