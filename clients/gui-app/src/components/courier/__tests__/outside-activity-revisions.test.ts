import { rowSkeletonOf } from "@/stores/chats/__tests__/paged-chat-frames";
import { renderHook } from "@testing-library/react";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import { flattenCollaborators } from "@/hooks/epics/use-epic-collaborators-query";
import { collaboratorEntry } from "@/lib/identity/__tests__/collaborator-fixture";
import { UNRESOLVED_MEMBERS } from "@/lib/identity/member-directory";
import { resolvePersonIdentity } from "@/lib/identity/person-identity";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import { activityTargetKey } from "../outside-fold-open";
import {
  activityOrdinalRange,
  transcriptListRows,
} from "@/stores/chats/transcript-list-rows";
import { describe, expect, it } from "vitest";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import {
  asListed,
  DAY_ONE,
  DAY_TWO,
  drawRun,
  gitlabPlace,
  type Outside,
  IDLE,
  renderedInput,
  outsideRow,
  ownerRow,
  post,
  posted,
  priya,
  reply,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  createActivityProjection,
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import {
  activityTabOrdinals,
  conversationDemand,
  conversationPreviewParts,
  previewConversations,
} from "@/components/courier/outside-activity";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import type { OutsideTurnEvents } from "@/components/courier/outside-events";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";

interface ActivityInput {
  readonly rows: readonly TranscriptListRow[];
  readonly turnEvents: OutsideTurnEvents;
  readonly skeleton: TranscriptWindow["skeleton"];
  readonly opened: ReadonlySet<string>;
}

function inputFor(messages: readonly Message[]): ActivityInput {
  const drawn = drawRun(
    messages,
    { events: [], activeTurn: null },
    [],
    asListed,
  );
  const rows = drawn.listed.map((row, ordinal) =>
    row.kind === "hydrated" ? { ...row, ordinal } : row,
  );
  const skeleton = rows.map((row, ordinal) => {
    const id = row.kind === "hydrated" ? row.model.id : row.key;
    const model = row.kind === "hydrated" ? row.model : null;
    const outside = model?.externalMessage
      ? outsideArrival(
          model.externalMessage,
          id,
          model.externalMessage.ended ? "ended" : "unknown",
        )
      : undefined;
    return {
      rowId: id,
      createdAt: model?.createdAt ?? DAY_ONE + ordinal,
      role: model?.role ?? "assistant",
      byteLength: 0,
      bodyDigest: id,
      ...(outside ? { outside } : {}),
    };
  });
  return {
    rows,
    turnEvents: outsideTurnEvents(drawn.rendered),
    skeleton,
    opened: new Set(),
  };
}

function compare(
  project: (input: ActivityInput) => FoldedOutsideRows,
  input: ActivityInput,
): FoldedOutsideRows {
  const cached = project(input);
  expect(cached).toEqual(foldOutsideActivity(input));
  return cached;
}

function counts(result: FoldedOutsideRows) {
  return [...result.lines.values()].map(({ count, answered, active }) => ({
    count,
    answered,
    active,
  }));
}

describe("incremental outside activity revisions", () => {
  it("answers a retried arrival by delivery id across hydration states", () => {
    const retrySource = priya("retry-row", DAY_ONE);
    const retry = outsideRow({
      ...retrySource,
      place: { ...retrySource.place, answerIn: "shared-thread" },
    });
    if (retry.message.kind !== "external")
      throw new Error("Expected external retry message");
    const retried: Message = {
      ...retry,
      message: {
        ...retry.message,
        deliveryId: "delivery-original",
        ended: true,
      },
    };
    const otherSource = priya("other-row", DAY_ONE + 1);
    const sameThread = outsideRow({
      ...otherSource,
      place: { ...otherSource.place, answerIn: "shared-thread" },
    });
    const messages = [
      retried,
      sameThread,
      turn("answer", DAY_ONE + 2, [
        posted("answer-delivery", DAY_ONE + 2, "delivery-original"),
      ]),
    ];
    const input = inputFor(messages);
    const withoutDeliveryId = input.skeleton.map((entry) =>
      entry?.rowId === "retry-row" && entry.outside?.kind === "arrival"
        ? { ...entry, outside: { ...entry.outside, deliveryId: undefined } }
        : entry,
    );
    const states: readonly [ActivityInput, number][] = [
      [{ ...input, skeleton: withoutDeliveryId }, 1],
      [withMissingRows(input, [0]), 1],
      [withMissingRows({ ...input, skeleton: withoutDeliveryId }, [0]), 0],
    ];

    for (const [state, expectedAnswered] of states) {
      const result = foldOutsideActivity(state);
      expect(
        [...result.lines.values()].reduce(
          (total, line) => total + line.answered,
          0,
        ),
      ).toBe(expectedAnswered);
    }
  });

  it("matches a fresh fold through row and index changes without mutating earlier results", () => {
    const project = createActivityProjection();
    const ask = outsideRow(priya("ask", DAY_ONE));
    const middle = outsideRow(priya("middle", DAY_ONE + 1));
    const reply = turn("answer", DAY_ONE + 2, [
      post("post-ask", DAY_ONE + 2, "ask", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
    ]);
    const later = outsideRow(priya("later", DAY_ONE + 3));
    const original = compare(project, inputFor([ask, reply, later]));
    const originalRows = original.rows.map((row) => row.key);
    const originalCounts = counts(original);
    expect(originalCounts).toEqual([{ count: 2, answered: 0, active: 1 }]);
    expect(original.targets.has("ask")).toBe(true);

    const inserted = compare(project, inputFor([ask, middle, reply, later]));
    expect(counts(inserted).map(({ count }) => count)).toEqual([3]);
    expect(inserted.targets.has("middle")).toBe(true);
    const removed = compare(project, inputFor([ask, reply, later]));
    expect(counts(removed).map(({ count }) => count)).toEqual([2]);

    const unchangedPositions = inputFor([ask, reply, later]);
    compare(project, {
      ...unchangedPositions,
      rows: unchangedPositions.rows.toReversed(),
    });
    compare(project, unchangedPositions);
    const skeleton = unchangedPositions.skeleton.map((entry) =>
      entry?.rowId === "ask" && entry.outside?.kind === "arrival"
        ? { ...entry, outside: { ...entry.outside, count: 3 } }
        : entry,
    );
    const indexedChange = compare(project, { ...unchangedPositions, skeleton });
    expect(counts(indexedChange).map(({ count }) => count)).toEqual([4]);

    const boundary = compare(
      project,
      inputFor([ask, ownerRow("human", DAY_ONE + 2), later]),
    );
    expect(counts(boundary).map(({ count }) => count)).toEqual([1, 1]);
    expect(
      boundary.rows.some(
        (row) => row.kind === "hydrated" && row.model.id === "human",
      ),
    ).toBe(true);
    expect(boundary.targets.has("ask")).toBe(true);
    expect(boundary.targets.has("later")).toBe(true);

    const checkingInput = inputFor([ask, reply]);
    const checking = compare(project, checkingInput);
    const confirmed = compare(
      project,
      inputFor([
        ask,
        turn("answer", DAY_ONE + 2, [posted("post-ask", DAY_ONE + 2, "ask")]),
      ]),
    );
    expect(counts(checking)).toEqual([{ count: 1, answered: 0, active: 1 }]);
    expect(counts(confirmed)).toEqual([{ count: 1, answered: 1, active: 0 }]);
    expect([...confirmed.lines.keys()]).toEqual([...checking.lines.keys()]);
    expect(original.rows.map((row) => row.key)).toEqual(originalRows);
    expect(counts(original)).toEqual(originalCounts);
  });
});

function placeArrival(input: Outside) {
  const row = outsideRow(input);
  if (row.message.kind !== "external")
    throw new Error("expected external message");
  return { ...row, message: { ...row.message, replyable: false } };
}

it("lists an unanswered Telegram direct message and Slack mention but skips an overheard post", () => {
  const direct = priya("dm", DAY_ONE);
  const quiet = priya("overheard", DAY_ONE + 2);
  const input = inputFor([
    placeArrival({
      ...direct,
      provider: "telegram",
      place: { ...direct.place, kind: "direct", id: "42", name: "Priya" },
    }),
    placeArrival(priya("mention", DAY_ONE + 1)),
    placeArrival({ ...quiet, place: { ...quiet.place, asked: false } }),
  ]);
  const [line] = foldOutsideActivity(input).lines.values();
  expect(line.counts).toEqual(["3 messages"]);
  expect(line.unanswered).toBe(2);
  expect(
    line.conversations
      .filter((group) => group.unanswered)
      .map((group) => group.parts[0].arrival?.messageId)
      .sort(),
  ).toEqual(["dm", "mention"]);
});

it("lists a Jira issue assigned by a person without a comment or answer", () => {
  const assignment = priya("assigned:42:23", DAY_ONE);
  const row = placeArrival({
    ...assignment,
    provider: "jira",
    place: {
      ...assignment.place,
      kind: "project",
      id: "10001",
      name: "Engineering",
      thread: "42",
      threadReference: "ENG-42",
    },
  });
  const [line] = foldOutsideActivity(inputFor([row])).lines.values();
  expect(line).toMatchObject({ counts: ["1 issue"], unanswered: 1 });
});

it("counts actual Discord deliveries without treating silent messages as unanswered", () => {
  const messages = ["sent", "quiet", "failed", "checking"].map((id, i) => {
    const arrival = priya(id, DAY_ONE + i);
    return placeArrival({
      ...arrival,
      provider: "discord",
      place: { ...arrival.place, asked: id !== "quiet" },
    });
  });
  const at = DAY_ONE + 5;
  const blocks = [
    posted("sent-post", at, "sent"),
    post("failed-post", at, "failed", {
      status: "failed",
      cause: "no_answer",
      dismissed: false,
    }),
    post("checking-post", at, "checking", {
      status: "checking",
      cause: null,
      dismissed: false,
    }),
  ].map((block) => {
    if (!block.connectorPost) throw new Error("expected connector post");
    return {
      ...block,
      connectorPost: { ...block.connectorPost, provider: "discord" },
    };
  });
  const input = inputFor([
    ...messages,
    turn("delivery", at, blocks),
    outsideRow(priya("slack", at + 1)),
  ]);
  const [line] = foldOutsideActivity(input).lines.values();
  expect(line).toMatchObject({
    count: 5,
    answered: 1,
    unanswered: 1,
    failed: 1,
    active: 1,
  });
  const card = previewConversations(line).find(
    ({ group }) => group.provider === "discord",
  );
  expect(card?.counts).toEqual([
    "4 messages",
    "1 answered",
    "1 in progress",
    "1 not sent",
  ]);
  expect(
    line.conversations
      .filter((group) => group.answered)
      .map((group) => group.provider),
  ).toEqual(["discord"]);
});

it.each(["discord", "gitlab"])(
  "finds a checking %s post in a mixed row",
  (provider) => {
    const incoming = priya("incoming", DAY_ONE);
    const pendingPost = post("post", DAY_ONE + 2, "incoming", {
      status: "checking",
      cause: null,
      dismissed: false,
    });
    if (!pendingPost.connectorPost) throw new Error("expected connector post");
    const messages = [
      placeArrival({
        ...incoming,
        provider,
        place:
          provider === "gitlab"
            ? gitlabPlace("issue-9")
            : { ...incoming.place, asked: false },
      }),
      ownerRow("human", DAY_ONE + 1),
      turn("later", DAY_ONE + 2, [
        {
          ...pendingPost,
          connectorPost: { ...pendingPost.connectorPost, provider },
        },
        reply("send", DAY_ONE + 3, null),
      ]),
    ];
    const skeleton = rowSkeletonOf("chat", messages);
    const input = {
      skeleton,
      rows: skeleton.map((entry, ordinal) => ({
        kind: "placeholder" as const,
        key: entry.rowId,
        ordinal,
        entry,
        provenance: "index" as const,
      })),
      turnEvents: new Map(),
      opened: new Set<string>(),
    };
    const project = createActivityProjection();
    const [pending] = project(input).lines.values();
    expect(pending).toMatchObject({
      active: 0,
      checkPostsAfter: 0,
    });
    const mixed = skeleton.find((entry) => entry.outside?.kind === "mixed");
    if (!mixed) throw new Error("expected a mixed row");
    const checking = project({
      ...input,
      checkingPosts: {
        get: (id) =>
          id === mixed.rowId
            ? {
                bodyDigest: mixed.bodyDigest,
                targets: ["incoming"],
              }
            : undefined,
      },
    });
    expect(checking.lines.get(pending.id)).toMatchObject({
      active: 1,
    });
  },
);

it("keeps a restored tab's mixed boundaries without fetching earlier turns", () => {
  const input = inputFor([
    ownerRow("unrelated", DAY_ONE),
    ownerRow("before", DAY_ONE + 1),
    outsideRow(priya("event", DAY_ONE + 2)),
    ownerRow("after", DAY_ONE + 3),
  ]);
  const folded = foldOutsideActivity(input);
  const [line] = folded.lines.values();
  const skeleton = input.skeleton.map((entry, at) =>
    at === 2 || !entry
      ? entry
      : { ...entry, outside: { kind: "mixed" as const, outsideOnly: false } },
  );
  expect(activityTabOrdinals(line, folded.rows, skeleton, undefined)).toEqual([
    1, 3,
  ]);
});

function sharedQuestion(id: string, at: number) {
  const message = priya(id, at);
  return outsideRow({
    ...message,
    place: { ...message.place, thread: "shared" },
  });
}

it("requests the reply to the previewed question in a shared thread", () => {
  const input = inputFor([
    sharedQuestion("first", DAY_ONE),
    sharedQuestion("second", DAY_ONE + 1),
    ownerRow("boundary", DAY_ONE + 2),
    turn("a", DAY_ONE + 3, [posted("one", DAY_ONE + 3, "first")]),
    turn("b", DAY_ONE + 4, [posted("two", DAY_ONE + 4, "second")]),
  ]);
  const [line] = foldOutsideActivity(input).lines.values();
  const [group] = line.conversations;
  expect(conversationDemand(group, false)).toEqual([0, 3]);
  expect(conversationDemand(group, true)).toEqual([0, 3, 1, 4]);
});

function withMissingRows(
  input: ActivityInput,
  missing: readonly number[],
): ActivityInput {
  return {
    ...input,
    rows: input.rows.map((row, ordinal) => {
      if (!missing.includes(ordinal)) return row;
      const entry = input.skeleton[ordinal];
      if (!entry) throw new Error("Missing index entry for the unloaded row");
      return {
        kind: "placeholder",
        key: entry.rowId,
        ordinal,
        entry,
        provenance: "index",
      };
    }),
  };
}

it("keeps the latest answer in the preview while an earlier reply on the same line loads", () => {
  const messages = [
    outsideRow(priya("export", DAY_ONE)),
    turn("update", DAY_ONE + 1, [
      posted("Still exporting", DAY_ONE + 1, "export"),
    ]),
    ownerRow("boundary", DAY_ONE + 2),
    turn("done", DAY_ONE + 3, [posted("Export ready", DAY_ONE + 3, "export")]),
  ];
  const input = {
    ...inputFor(messages),
    skeleton: rowSkeletonOf("chat", messages),
  };
  const cold = withMissingRows(input, [1]);
  const project = createActivityProjection();
  for (const state of [cold, input, cold]) {
    const [line] = compare(project, state).lines.values();
    const [group] = line.conversations;
    expect(conversationDemand(group, false)).toEqual([0, 3]);
    expect(conversationPreviewParts(group).reply?.post?.blockId).toBe(
      "Export ready",
    );
    expect(conversationDemand(group, true)).toEqual([0, 1, 3]);
  }
});

it.each([{ missing: [0] }, { missing: [2] }, { missing: [0, 2] }])(
  "keeps the answer with its question while rows $missing load and unload",
  ({ missing }) => {
    const messages = [
      outsideRow(priya("question", DAY_ONE)),
      ownerRow("boundary", DAY_ONE + 1),
      turn("later", DAY_ONE + 2, [posted("answer", DAY_ONE + 2, "question")]),
    ];
    const skeleton = rowSkeletonOf("chat", messages);
    const input = { ...inputFor(messages), skeleton };
    const cold = withMissingRows(input, missing);
    const project = createActivityProjection();
    const loaded = foldOutsideActivity(input);
    const [line] = loaded.lines.values();
    const target = loaded.targets.get("answer");
    expect(target?.line).toBe(line.id);
    for (const state of [cold, input, cold]) {
      const result = compare(project, state);
      expect([...result.lines.keys()]).toEqual([line.id]);
      expect(result.targets.get("answer")).toEqual(target);
      expect(
        result.lines
          .get(line.id)
          ?.conversations[0].parts.map(
            (part) => part.arrival?.messageId ?? part.post?.blockId,
          ),
      ).toEqual(["question", "answer"]);
    }
  },
);

it("opens a distant indexed answer at its target without loading the intervening rows", () => {
  const messages = [
    sharedQuestion("question", DAY_ONE),
    sharedQuestion("follow-up", DAY_ONE + 1),
    ...Array.from({ length: 49 }, (_, i) =>
      ownerRow(String(i), DAY_ONE + i + 2),
    ),
    turn("later", DAY_ONE + 51, [posted("answer", DAY_ONE + 51, "question")]),
  ];
  const skeleton = rowSkeletonOf("chat", messages);
  const input = { ...inputFor(messages), skeleton };
  const cold = withMissingRows(input, [0, 1, 51]);
  const key = activityTargetKey(skeleton[51].rowId, "answer");
  const closed = foldOutsideActivity(cold);
  const target = closed.targets.get(key);
  if (!target) throw new Error("Missing indexed answer target");
  expect(target.line).toBe(closed.targets.get("question")?.line);
  const preview = foldOutsideActivity({
    ...cold,
    opened: new Set([target.line]),
  });
  expect(activityOrdinalRange(preview.rows, 0, 2)?.runs).toEqual([
    { fromOrdinal: 1, toOrdinal: 2 },
  ]);
  const runs = [
    { fromOrdinal: 0, toOrdinal: 2 },
    { fromOrdinal: 51, toOrdinal: 52 },
  ];
  const opened = new Set([target.line, target.conversation]);
  for (const state of [cold, input]) {
    const result = foldOutsideActivity({ ...state, opened });
    const group = result.lines.get(target.line)?.conversations[0];
    if (!group) throw new Error("Missing question thread");
    expect(conversationDemand(group, false)).toEqual([0, 51]);
    expect(conversationDemand(group, true)).toEqual([0, 51, 1]);
    expect(result.targets.get(key)).toEqual(target);
    const index = result.rows.findIndex((row) => row.key === target.key);
    expect(result.rows[index].ordinal).toBe(51);
    expect(result.rows[index - 1].ordinal).toBe(0);
    expect(result.rows[index + 1].ordinal).toBe(1);
    expect(
      activityOrdinalRange(result.rows, index - 1, index + 2)?.runs,
    ).toEqual(runs);
    expect(activityOrdinalRange(result.rows, 0, index - 1)?.runs).toEqual(runs);
  }
});

it("shows the next day's counts without loading a mixed turn before the previous line", () => {
  const messages = [
    turn("old", DAY_ONE - 3, [
      posted("post", DAY_ONE - 2, null),
      reply("send", DAY_ONE - 1, null),
    ]),
    outsideRow(priya("earlier", DAY_ONE)),
    outsideRow(priya("later", DAY_TWO)),
  ];
  const input = inputFor(messages);
  const skeleton = rowSkeletonOf("chat", messages);
  const project = createActivityProjection();
  const cold = compare(project, {
    ...input,
    skeleton,
    rows: skeleton.map((entry, ordinal) => ({
      kind: "placeholder",
      key: entry.rowId,
      ordinal,
      entry,
      provenance: "index",
    })),
  });
  const [earlier, later] = cold.lines.values();
  expect(earlier.complete).toBe(false);
  expect(activityTabOrdinals(earlier, cold.rows, skeleton, undefined)).toEqual([
    0,
  ]);
  expect(activityTabOrdinals(later, cold.rows, skeleton, undefined)).toEqual(
    [],
  );
  expect(later.counts).toEqual(["1 message"]);
  const loaded = compare(project, input);
  expect(loaded.lines.get(later.id)?.counts).toEqual(later.counts);
});

it("changes only the newly identified sender beside 5,000 outside arrivals", () => {
  const teammate = {
    ...ownerRow("other", DAY_ONE),
    sender: { type: "user" as const, userId: "other" },
  };
  const input = renderedInput(
    [
      ownerRow("mine", DAY_ONE),
      teammate,
      ...Array.from({ length: 5000 }, (_, i) =>
        outsideRow(priya("event-" + i, DAY_ONE + i + 1)),
      ),
      turn("answer", DAY_ONE + 5001, [
        posted("answer", DAY_ONE + 5001, "event-1"),
      ]),
    ],
    IDLE,
  );
  const modelDisplay = {
    modelLabels: new Map(),
    modelReasoningLabels: new Map(),
    modelServiceTierLabels: new Map(),
  };
  const project = createActivityProjection();
  const view = renderHook(
    (entries: readonly CollaboratorEntry[]) => {
      const collaborators = flattenCollaborators(entries);
      const profile = {
        userId: "owner-1",
        userName: "Owner",
        email: "owner@example.com",
      };
      const ctx = renderedMessagesDisplayContext(
        { ...modelDisplay, profile, collaborators },
        (id) =>
          resolvePersonIdentity(
            {
              viewer: profile,
              collaborators,
              resolveMember: UNRESOLVED_MEMBERS,
            },
            id,
          ),
        null,
      );
      const models = useRenderedMessages(input, { ...ctx, modelDisplay });
      const rows = transcriptListRows({
        window: null,
        rendered: models,
        splitLongTurns: true,
        oldHistory: null,
      });
      const folded = project({
        rows,
        turnEvents: outsideTurnEvents(models),
        skeleton: [],
        opened: new Set(),
      });
      return { models, folded };
    },
    { initialProps: [] as readonly CollaboratorEntry[] },
  );
  const before = view.result.current;
  const [line] = before.folded.lines.values();
  expect([line.count, line.answered]).toEqual([5000, 1]);
  const update = (displayName: string, avatarUrl: string) => {
    view.rerender([collaboratorEntry("other", { displayName, avatarUrl })]);
    const after = view.result.current;
    expect(after.models[1]).toMatchObject({
      senderLabel: displayName,
      senderAvatarUrl: avatarUrl,
    });
    expect(
      after.models
        .filter((row, i) => row !== before.models[i])
        .map((row) => row.id),
    ).toEqual(["other"]);
    expect(after.folded.lines.get(line.id)).toBe(line);
    return after.models[1];
  };
  const named = update("Pat", "https://example.com/1");
  expect(update("Pat", "https://example.com/1")).toBe(named);
  expect(update("Pat", "https://example.com/2")).not.toBe(named);
  view.unmount();
});

it("extends the prefix without rebuilding unchanged carried arrivals on every page", () => {
  const carried = rowSkeletonOf("chat", [
    outsideRow(priya("first", DAY_ONE)),
    ownerRow("cut", DAY_ONE + 1),
    ...Array.from({ length: 5000 }, (_, i) =>
      outsideRow(priya("item-" + i, DAY_ONE + 2 + i)),
    ),
  ]);
  const project = createActivityProjection();
  function load(end: number, entries: typeof carried) {
    const rows: TranscriptListRow[] = entries.map((entry, ordinal) => ({
      kind: "placeholder",
      key: entry.rowId,
      ordinal,
      entry,
      provenance: ordinal < end ? "index" : "carried",
    }));
    return project({
      rows: end ? rows : rows.slice(1),
      turnEvents: new Map(),
      opened: new Set(),
      skeleton: entries.slice(0, end),
      carried: end === entries.length ? [] : carried,
    });
  }
  const [line] = load(0, carried).lines.values();
  expect(line.count).toBe(5000);
  for (const end of [512, 1024, 4096]) {
    const extended = load(end, carried);
    expect(extended.lines.size).toBe(2);
    expect(extended.lines.get(line.id)).toBe(line);
  }
  const changed = carried.map((entry, i) =>
    i === 3 && entry.outside?.kind === "arrival"
      ? { ...entry, outside: { ...entry.outside, count: 2 } }
      : entry,
  );
  const revised = load(4500, changed).lines.get(line.id);
  expect(revised?.count).toBe(5001);
  const final = load(changed.length, changed).lines.get(line.id);
  expect(final?.counts).toEqual(revised?.counts);
  expect(
    final?.conversations.every((group) =>
      group.parts.every(
        ({ row }) => row.kind === "placeholder" && row.provenance === "index",
      ),
    ),
  ).toBe(true);
});

it("counts an answered arrival once with the worker alone or the bot also replying", () => {
  const ask = outsideRow(priya("ask", DAY_ONE));
  if (ask.message.kind !== "external")
    throw new Error("outside input expected");
  const workerAnswer = { chatId: "jo", sendId: "reply" };
  const credited = {
    ...ask,
    message: { ...ask.message, replyable: false, workerAnswer },
  };
  const project = createActivityProjection();
  expect(counts(project(inputFor([ask])))[0].answered).toBe(0);
  for (const messages of [
    [credited],
    [credited, turn("bot", DAY_ONE + 1, [posted("block", DAY_ONE + 1, "ask")])],
  ]) {
    const result = compare(project, inputFor(messages));
    expect([...result.lines.values()]).toMatchObject([
      { count: 1, answered: 1, active: 0, unanswered: 0 },
    ]);
    expect(
      [...result.lines.values()][0].conversations[0].parts[0].arrival
        ?.workerAnswer,
    ).toEqual(workerAnswer);
  }
});
