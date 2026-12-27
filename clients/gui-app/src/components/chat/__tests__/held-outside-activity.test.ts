import { stampOf } from "@/stores/chats/__tests__/request-test-support";
import { afterEach, expect, it } from "vitest";
import { cleanup } from "@testing-library/react";
import { heldPresentation } from "../drawn-transcript-screen";
import {
  ALERTS,
  ENG,
  asListed,
  draw,
  outsideRow,
  ownerRow,
  priya,
  posted,
  turn,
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

function supportHistory(count: number, answers: number, channels: number) {
  const requests = Array.from({ length: count }, (_, i) =>
    outsideRow(priya("request-" + i, i + 1)),
  );
  const posts = requests.slice(0, answers).map((request, i) =>
    posted("post-" + i, 30 + i, request.messageId),
  );
  const approval = turn("permission", 60, [{
    type: "approval",
    blockId: "permission",
    status: "streaming",
    timestamp: 60,
    toolName: "bash",
    description: null,
    inputSummary: null,
    inputDetail: null,
    decision: null,
    request: stampOf("permission", null, null),
  }]);
  const arrivals = Array.from({ length: channels }, (_, i) =>
    outsideRow({ ...priya("channel-" + i, 70 + i), place: i ? ALERTS : ENG }),
  );
  return [...requests, turn("posts", 30, posts), approval, ...arrivals, ownerRow("error", 140)];
}

it.each([
  { width: 390, height: 844, line: 55, approval: 100 },
  { width: 1440, height: 960, line: 39, approval: 55 },
])("holds the Support history as one picture at $width px during ten arrivals", ({height, line, approval}) => {
  const owner = {};
  const prior = draw(supportHistory(24, 24, 51), [], asListed);
  expect([...prior.lines.values()].map(({count, answered}) => [count, answered])).toEqual([[24,24],[51,0]]);
  rememberDrawnScreen({
    owner, identity, rows: prior.rows, first: 0, last: prior.rows.length - 1,
    epoch: 1, atEnd: false, tail: {id: "below-viewport", createdAt: 200},
  });
  const partial = draw(supportHistory(22, 21, 50), [], asListed);
  expect([...partial.lines.values()].map(({count, answered}) => [count, answered])).toEqual([[22,21],[50,0]]);
  const fragments = draw([
    ownerRow("split", 90), outsideRow(priya("fragment", 91)),
  ], [], asListed);
  const window = windowOf({
    rowCount: 797, skeleton: [], spans: [], skeletonComplete: false, invalidated: false,
  });
  const gaps = transcriptListRows({window, rendered: [], oldHistory: null, splitLongTurns: true});
  // Measurements of the closed lines and approval above the error in Support.
  const measured = new Map(prior.rows.flatMap(row =>
    row.kind === "hydrated" ? [[row.model, row.activity ? line : approval] satisfies [typeof row.model,number]] : [],
  ));
  const replay = (rows: readonly TranscriptListRow[], complete: boolean) => {
    const held = heldPresentation({owner,identity,window:{...window,skeletonComplete:complete},rows,rendered:partial.rendered,height});
    const drawn = held?.rows ?? rows;
    expect(visible(drawn)).toEqual(visible(prior.rows));
    expect(drawn.slice(0,-1).reduce((y,row) =>
      y + (row.kind === "hydrated" ? measured.get(row.model) ?? 0 : 0), 0)).toBe(line * 2 + approval);
    expect(drawn.map(row => row.kind === "hydrated" && row.activity?.line.counts))
      .toEqual(prior.rows.map(row => row.kind === "hydrated" && row.activity?.line.counts));
    return held;
  };
  replay(partial.rows, false);
  const split = [partial.rows[0], gaps[1], ...fragments.rows.slice(1), ...partial.rows.slice(2)];
  replay(split, false);
  replay(split, true);
  expect(replay(prior.rows, true)).toBeNull();
});
