import { afterEach, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  asListed,
  draw,
  outsideRow,
  ownerRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  forgetDrawnScreens,
  rememberDrawnScreen,
} from "@/stores/chats/drawn-screen";
import {
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

const identity = { epicId: "task", chatId: "chat", tileInstanceId: "support" };

afterEach(() => {
  cleanup();
  forgetDrawnScreens([identity.tileInstanceId]);
});

function visible(rows: readonly TranscriptListRow[]) {
  return rows.map((row) =>
    row.kind === "hydrated" && row.activity
      ? [row.key, row.activity.content.kind, row.activity.line.count]
      : row.key,
  );
}

it.each([false, true])(
  "keeps the saved line and the new arrival while a replacement has gaps (index complete %s)",
  (complete) => {
    const owner = {};
    const messages = [
      ownerRow("a", 1),
      outsideRow(priya("first", 2)),
      outsideRow(priya("second", 3)),
      ownerRow("b", 4),
    ];
    const prior = draw(messages, [], asListed);
    rememberDrawnScreen({
      owner,
      identity,
      rows: prior.rows,
      first: 0,
      last: prior.rows.length - 1,
      epoch: 1,
      atEnd: true,
    });
    const next = draw(
      [...messages, outsideRow({ ...priya("live", 5), ended: false })],
      [],
      asListed,
    );
    const window = windowOf({
      rowCount: 6,
      skeleton: complete
        ? ["a", "first", "second", "gap", "b", "live"].map(skeletonEntry)
        : [],
      spans: [],
      skeletonComplete: complete,
      invalidated: !complete,
    });
    const gaps = transcriptListRows({
      window,
      rendered: [],
      oldHistory: null,
      splitLongTurns: true,
    });
    const held = heldPresentation({
      owner,
      identity,
      window,
      rows: [next.rows[0], next.rows[1], gaps[3], next.rows[3]],
      rendered: next.rendered,
    });
    expect(visible(held?.rows ?? [])).toEqual(visible(next.rows));
  },
);

it("keeps a closed line when the replacement has only its unclassified bodies", () => {
  const owner = {};
  const saved = draw(
    [ownerRow("a", 1), outsideRow(priya("one", 2)), ownerRow("b", 3)],
    [],
    asListed,
  );
  rememberDrawnScreen({
    owner,
    identity,
    rows: saved.rows,
    first: 0,
    last: saved.rows.length - 1,
    epoch: 1,
    atEnd: true,
  });
  const held = heldPresentation({
    owner,
    identity,
    window: windowOf({
      rowCount: 3,
      skeleton: [],
      spans: [],
      skeletonComplete: false,
      invalidated: true,
    }),
    rows: saved.listed,
    rendered: saved.rendered,
  });
  expect(visible(held?.rows ?? [])).toEqual(visible(saved.rows));
});
