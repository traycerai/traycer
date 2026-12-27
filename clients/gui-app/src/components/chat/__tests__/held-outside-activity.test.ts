import { readHeldActivity } from "../held-activity";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import { conversationId } from "@/components/courier/outside-fold-open";
import type { ChatMessage } from "@/stores/composer/chat-store";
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
  model,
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

function replacing(rows: readonly TranscriptListRow[]) {
  const owner = {};
  rememberDrawnScreen({
    owner, identity, rows, epoch: 1, first: 0, last: rows.length - 1, atEnd: true,
  });
  const window = windowOf({
    rowCount: 80, skeleton: [], spans: [], skeletonComplete: false, invalidated: true,
  });
  const frame = (next: readonly TranscriptListRow[]) => {
    const held = heldPresentation({
      owner, identity, window, rows: next,
      rendered: next.flatMap(row => row.kind === "hydrated" ? [row.model] : []),
    });
    if (!held) throw new Error("Lost the held screen");
    return held;
  };
  return { frame, owner, window };
}

it("grows the saved last line from new arrivals even when the prefix and line key are lost", () => {
  const old = [outsideRow(priya("earlier", 1)), outsideRow(priya("previous", 2))];
  const prior = draw([ownerRow("before", 0), ...old], [], asListed);
  const { frame } = replacing(prior.rows);
  const arrival = outsideRow(priya("latest", 3));
  const expected = [prior.rows[0].key, [prior.rows[1].key, "head", 3]];
  for (const source of [[arrival], [old[1], arrival], [...old, arrival]]) {
    const next = draw(source, [], asListed);
    const picture = frame(next.rows);
    expect(visible(picture.rows)).toEqual(expected);
    const last = picture.rows.at(-1);
    expect(last?.kind === "hydrated" && last.activity?.line.counts).toContain("3 messages");
  }
});

it("shows a local send, question and approval, then the stopped reply during a restream", () => {
  const pending = { ...model("send"), role: "user", createdAt: 5, persistentMessageId: null, statusLabel: "Sending" } satisfies ChatMessage;
  const asking = {
    ...model("reply"), createdAt: 6, runState: "running",
    question: { requestId: "question", questions: [{ text: "Where?", options: [], settlement: null, allowFreeText: true }] },
  } satisfies ChatMessage;
  const stopped = {
    ...asking, runState: null, stopped: { stoppedAt: 8, reason: null, turnHadOutput: true, turnReplySegments: [] },
  };
  const opening = draw([outsideRow(priya("ask", 1))], [], asListed);
  const next = (messages: ChatMessage[]) => transcriptListRows({window: null, rendered: messages, splitLongTurns: true, oldHistory: null});
  const {frame} = replacing(opening.rows);
  const live = next([pending, asking]);
  expect(visible(frame(live).rows)).toEqual(visible([...opening.rows, ...live]));
  const approval = draw(supportHistory(1, 1, 1), [], asListed).rows[1];
  expect(frame([...live, approval]).rows.at(-1)).toMatchObject({model: {segments: [{kind:"approval"}]}});
  const running = replacing([...opening.rows, ...live]);
  expect(running.frame(next([pending, stopped])).rows.at(-1)).toMatchObject({model:{runState:null,stopped:{stoppedAt:8}}});
});

it("retains only the newest twenty live rows beyond the saved picture", () => {
  const prior = draw([outsideRow(priya("start", 1))], [], asListed);
  const { frame } = replacing(prior.rows);
  const live = draw(Array.from({length: 22}, (_, i) => ownerRow("send-" + i, i + 2)), [], asListed);
  expect(visible(frame(live.rows).rows)).toEqual(visible([...prior.rows, ...live.rows.slice(2)]));
});

it("opens a saved line and conversation and closes both during a replacement", () => {
  const source = [ownerRow("before", 1), outsideRow(priya("ask", 2))];
  const prior = draw(source, [], asListed);
  const line = prior.rows[1].key;
  const conversation = prior.lines.get(line)?.conversations[0];
  if (!conversation) throw new Error("Expected the Slack conversation");
  const card = conversationId(line, conversation.id);
  const store = createActivityGroupOpenStore(null);
  const {frame} = replacing(prior.rows);
  function check(ids: string[]) {
    const held = frame([]);
    const rows = readHeldActivity(held.rows, [...store.getState().openIds], new Map());
    expect(visible(rows)).toEqual(visible(draw(source, ids, asListed).rows));
  }
  store.getState().setOpen(line, true);
  check([line]);
  store.getState().setOpen(card, true);
  check([line,card]);
  store.getState().setOpen(line, false);
  check([]);
});

it("hands the reader back to a loaded destination during a replacement", () => {
  const prior = draw([outsideRow(priya("ask", 1)), ownerRow("middle", 2), ownerRow("tail", 3)], [], asListed);
  const {owner, window, frame} = replacing(prior.rows);
  const {token} = frame([]);
  const moved = heldPresentation({
    owner, identity, window, rows: prior.rows, rendered: prior.rendered,
    movedReader: {token, key: "middle"},
  });
  expect(moved).toBeNull();
});
