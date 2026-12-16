import { describe, expect, it } from "vitest";
import type {
  A2aReviewDecideResult,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewEarmarkStep,
  deriveA2aReviewDesk,
  initialA2aReviewDesk,
  reduceA2aReviewDesk,
  type A2aReviewDeskAction,
  type A2aReviewDeskDecision,
  type A2aReviewDeskState,
  type A2aReviewEarmark,
  type A2aReviewPageAnswer,
} from "@/lib/a2a-review/a2a-review-desk-state";
import { a2aReviewDraftKey } from "@/lib/a2a-review/a2a-review-desk";
import { reviewSummary } from "./a2a-review-fixtures";

const mk = (id: string): string => a2aReviewDraftKey([id], false);
const sk = (...ids: string[]): string => a2aReviewDraftKey(ids, true);

const rowsOf = (...ids: string[]): A2aReviewSummary[] =>
  ids.map((id) => reviewSummary(id, {}));

const playFrom = (
  from: A2aReviewDeskState,
  actions: readonly A2aReviewDeskAction[],
): A2aReviewDeskState => actions.reduce(reduceA2aReviewDesk, from);

const play = (actions: readonly A2aReviewDeskAction[]): A2aReviewDeskState =>
  playFrom(initialA2aReviewDesk(false), actions);

const result = (
  reviewId: string,
  outcome: "approved" | "rejected" | "retry" | "not_found",
): A2aReviewDecideResult => ({ reviewId, outcome });

const decision = (
  overrides: Partial<A2aReviewDeskDecision> &
    Pick<A2aReviewDeskDecision, "submitted" | "selection" | "sentKey">,
): A2aReviewDeskDecision => ({
  run: { results: [], unconfirmed: [], unsent: [] },
  rowsById: new Map(),
  ...overrides,
});

describe("reduceA2aReviewDesk", () => {
  describe("reading a message", () => {
    it("opens a message on the waiting list, clearing the last receipt", () => {
      const state = play([
        { type: "tab", tab: "decided" },
        { type: "open", reviewId: "b", index: 1, focusReader: true },
      ]);

      expect(state).toMatchObject({
        currentId: "b",
        currentIndex: 1,
        tab: "waiting",
        listing: false,
        inspecting: false,
        receipt: null,
      });
    });

    it("moves focus to the reader only when asked, one request at a time", () => {
      const asked = play([
        { type: "open", reviewId: "a", index: 0, focusReader: true },
        { type: "open", reviewId: "b", index: 1, focusReader: true },
      ]);
      const notAsked = play([
        { type: "open", reviewId: "c", index: 2, focusReader: false },
      ]);

      expect(asked.focus).toEqual({ target: "reader", serial: 2 });
      expect(notAsked.focus).toBeNull();
    });

    it("inspects, read-only, while a selection stands, leaving the selection as it is", () => {
      const selected = play([{ type: "select", picked: ["a", "b"] }]);

      const inspecting = reduceA2aReviewDesk(selected, {
        type: "open",
        reviewId: "c",
        index: 2,
        focusReader: false,
      });

      expect(inspecting.inspecting).toBe(true);
      expect(inspecting.picked).toEqual(["a", "b"]);
      expect(inspecting.currentId).toBe("c");
    });

    it("follows a message that left to the one at its place, disarming the decision controls and changing nothing else", () => {
      const before = play([
        { type: "select", picked: ["a"] },
        { type: "open", reviewId: "a", index: 0, focusReader: false },
      ]);

      const after = reduceA2aReviewDesk(before, {
        type: "follow",
        reviewId: "b",
        index: 0,
        order: ["a", "b", "c"],
      });

      expect(after.armed).toBe(false);
      expect(after.focus?.target).toBe("reader");
      expect({ ...after, armed: before.armed, focus: before.focus }).toEqual({
        ...before,
        currentId: "b",
        currentIndex: 0,
        order: ["a", "b", "c"],
      });
    });
  });

  describe("what the list shows", () => {
    it("adds every id seen to those already seen", () => {
      const state = play([
        { type: "see", ids: ["a", "b"] },
        { type: "see", ids: ["b", "c"] },
      ]);

      expect([...(state.seen ?? [])]).toEqual(["a", "b", "c"]);
    });

    it("records a message opened, once", () => {
      const state = play([
        { type: "opened", reviewId: "a" },
        { type: "opened", reviewId: "a" },
        { type: "opened", reviewId: "b" },
      ]);

      expect([...state.opened]).toEqual(["a", "b"]);
    });
  });

  describe("the page Load more asked for", () => {
    it("starts with no earmark", () => {
      expect(initialA2aReviewDesk(false).earmark).toBeNull();
    });

    it("earmarks the page at an index, bound to no generation yet", () => {
      expect(play([{ type: "earmark", index: 2 }]).earmark).toEqual({
        index: 2,
        generation: null,
      });
    });

    it("binds the earmark to the generation it is given, keeping its place", () => {
      const state = play([
        { type: "earmark", index: 2 },
        { type: "earmarkBound", generation: 7 },
      ]);

      expect(state.earmark).toEqual({ index: 2, generation: 7 });
    });

    it("binds nothing when no page is earmarked", () => {
      const before = initialA2aReviewDesk(false);

      expect(
        reduceA2aReviewDesk(before, { type: "earmarkBound", generation: 3 }),
      ).toBe(before);
    });

    it("clears the earmark", () => {
      const state = play([
        { type: "earmark", index: 1 },
        { type: "earmarkBound", generation: 4 },
        { type: "earmarkCleared" },
      ]);

      expect(state.earmark).toBeNull();
    });

    it("shows exactly the accepted ids and clears the earmark", () => {
      const state = play([
        { type: "see", ids: ["a"] },
        { type: "earmark", index: 1 },
        { type: "earmarkBound", generation: 4 },
        { type: "accepted", ids: ["b", "c"] },
      ]);

      expect([...(state.seen ?? [])]).toEqual(["a", "b", "c"]);
      expect(state.earmark).toBeNull();
    });

    it("leaves the earmark alone when rows are seen another way", () => {
      const state = play([
        { type: "earmark", index: 1 },
        { type: "earmarkBound", generation: 4 },
        { type: "see", ids: ["x"] },
      ]);

      expect(state.earmark).toEqual({ index: 1, generation: 4 });
      expect([...(state.seen ?? [])]).toEqual(["x"]);
    });
  });

  describe("the selection", () => {
    it("picks and unpicks in the order pressed, and ends an inspection", () => {
      const inspecting = play([
        { type: "select", picked: ["a"] },
        { type: "open", reviewId: "z", index: 5, focusReader: false },
      ]);
      expect(inspecting.inspecting).toBe(true);

      const picked = reduceA2aReviewDesk(inspecting, {
        type: "pick",
        reviewId: "b",
      });
      expect(picked.picked).toEqual(["a", "b"]);
      expect(picked.inspecting).toBe(false);

      const unpicked = reduceA2aReviewDesk(picked, {
        type: "pick",
        reviewId: "a",
      });
      expect(unpicked.picked).toEqual(["b"]);
    });

    it("closes an expanded item when its message is unpicked", () => {
      const state = play([
        { type: "select", picked: ["a", "b"] },
        { type: "expand", reviewId: "a" },
        { type: "expand", reviewId: "b" },
        { type: "pick", reviewId: "a" },
      ]);

      expect(state.expanded).toEqual(["b"]);
    });

    it("replaces the whole selection on select, closing every expanded item", () => {
      const state = play([
        { type: "select", picked: ["a", "b"] },
        { type: "expand", reviewId: "a" },
        { type: "select", picked: ["c", "a"] },
      ]);

      expect(state.picked).toEqual(["c", "a"]);
      expect(state.expanded).toEqual([]);
      expect(state.receipt).toBeNull();
    });

    it("clears the selection, the expanded items and an inspection", () => {
      const state = play([
        { type: "select", picked: ["a", "b"] },
        { type: "expand", reviewId: "a" },
        { type: "open", reviewId: "z", index: 0, focusReader: false },
        { type: "clear" },
      ]);

      expect(state).toMatchObject({
        picked: [],
        expanded: [],
        inspecting: false,
      });
    });

    it("returns to the selection panel from an inspection or the list, with the reader focused", () => {
      const state = play([
        { type: "select", picked: ["a"] },
        { type: "open", reviewId: "z", index: 0, focusReader: false },
        { type: "list" },
        { type: "review" },
      ]);

      expect(state).toMatchObject({
        inspecting: false,
        listing: false,
        tab: "waiting",
        picked: ["a"],
      });
      expect(state.focus?.target).toBe("reader");
    });

    it("expands an item and counts it opened; pressing again collapses it, still opened", () => {
      const expanded = play([{ type: "expand", reviewId: "a" }]);
      const collapsed = reduceA2aReviewDesk(expanded, {
        type: "expand",
        reviewId: "a",
      });

      expect(expanded.expanded).toEqual(["a"]);
      expect(collapsed.expanded).toEqual([]);
      expect([...collapsed.opened]).toEqual(["a"]);
    });

    it("prunes the selection to the rows the queue still holds, in row order", () => {
      const state = play([
        { type: "select", picked: ["c", "gone", "a"] },
        { type: "expand", reviewId: "c" },
        { type: "expand", reviewId: "gone" },
        { type: "prune", rows: rowsOf("a", "b", "c"), revision: "rev-1" },
      ]);

      expect(state.picked).toEqual(["a", "c"]);
      expect(state.expanded).toEqual(["c"]);
      expect(state.prunedRevision).toBe("rev-1");
    });
  });

  describe("the window", () => {
    it("shows the list in place of the reader, focusing the list", () => {
      const state = play([{ type: "list" }]);

      expect(state).toMatchObject({ listing: true, tab: "waiting" });
      expect(state.focus?.target).toBe("list");
    });

    it("switches the tab, leaving the narrow list", () => {
      const state = play([{ type: "list" }, { type: "tab", tab: "decided" }]);

      expect(state).toMatchObject({ tab: "decided", listing: false });
    });

    it("keeps a comment draft under its key, replacing an earlier one", () => {
      const state = play([
        { type: "draft", key: mk("a"), text: "first" },
        { type: "draft", key: mk("a"), text: "second" },
        { type: "draft", key: mk("b"), text: "other" },
      ]);

      expect([...state.drafts.entries()]).toEqual([
        [mk("a"), "second"],
        [mk("b"), "other"],
      ]);
    });

    it("lets a decision's cooldown end", () => {
      const cooling = play([
        {
          type: "decided",
          decision: decision({
            submitted: ["a"],
            selection: false,
            sentKey: mk("a"),
          }),
        },
      ]);
      expect(cooling.cooldown).toBe(true);

      expect(reduceA2aReviewDesk(cooling, { type: "cooled" }).cooldown).toBe(
        false,
      );
    });

    it("forgets everything when the queue stops answering, starting as the window needs", () => {
      const state = play([
        { type: "select", picked: ["a"] },
        { type: "draft", key: mk("a"), text: "x" },
        { type: "reset", listing: true },
      ]);

      expect(state).toEqual(initialA2aReviewDesk(true));
    });
  });

  describe("a decision landing", () => {
    it("settles a selection against the CURRENT picks: a submitted id stays only while still picked and left to decide", () => {
      // c was unpicked, and d picked, while the decision ran.
      const during = play([{ type: "select", picked: ["a", "b", "d"] }]);

      const after = reduceA2aReviewDesk(during, {
        type: "decided",
        decision: decision({
          submitted: ["a", "b", "c"],
          selection: true,
          sentKey: sk("a", "b", "c"),
          run: {
            results: [result("a", "approved"), result("b", "retry")],
            unconfirmed: [],
            unsent: ["c"],
          },
        }),
      });

      expect(after.picked).toEqual(["b", "d"]);
    });

    it("leaves the selection alone when a single message was decided", () => {
      const during = play([{ type: "select", picked: ["a", "b"] }]);

      const after = reduceA2aReviewDesk(during, {
        type: "decided",
        decision: decision({
          submitted: ["z"],
          selection: false,
          sentKey: mk("z"),
          run: {
            results: [result("z", "approved")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      });

      expect(after.picked).toEqual(["a", "b"]);
    });

    it("records the log and the receipt, starts the cooldown and focuses the reader", () => {
      const after = play([
        {
          type: "decided",
          decision: decision({
            submitted: ["a"],
            selection: false,
            sentKey: mk("a"),
            run: {
              results: [result("a", "rejected")],
              unconfirmed: [],
              unsent: [],
            },
          }),
        },
      ]);

      expect(after.log.map((entry) => [entry.reviewId, entry.settled])).toEqual(
        [["a", true]],
      );
      expect(after.receipt).toEqual({ text: "Rejected", tone: "success" });
      expect(after.cooldown).toBe(true);
      expect(after.focus?.target).toBe("reader");
      expect(after.inspecting).toBe(false);
    });

    it("carries a selection's comment to the messages it left to decide, and drops the settled ones' drafts", () => {
      const before = play([
        { type: "select", picked: ["a", "b", "c"] },
        { type: "draft", key: sk("a", "b", "c"), text: "note" },
        { type: "draft", key: mk("a"), text: "stale" },
        { type: "draft", key: mk("z"), text: "other" },
      ]);

      const after = reduceA2aReviewDesk(before, {
        type: "decided",
        decision: decision({
          submitted: ["a", "b", "c"],
          selection: true,
          sentKey: sk("a", "b", "c"),
          run: {
            results: [result("a", "approved"), result("b", "retry")],
            unconfirmed: [],
            unsent: ["c"],
          },
        }),
      });

      expect(Object.fromEntries(after.drafts)).toEqual({
        [sk("b", "c")]: "note",
        [mk("z")]: "other",
      });
    });

    it("drops a selection's comment once nothing is left to decide", () => {
      const before = play([
        { type: "select", picked: ["a", "b"] },
        { type: "draft", key: sk("a", "b"), text: "note" },
      ]);

      const after = reduceA2aReviewDesk(before, {
        type: "decided",
        decision: decision({
          submitted: ["a", "b"],
          selection: true,
          sentKey: sk("a", "b"),
          run: {
            results: [result("a", "approved"), result("b", "rejected")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      });

      expect(after.picked).toEqual([]);
      expect(after.drafts.size).toBe(0);
    });

    it("keeps a single message's comment when its decision could not be settled", () => {
      const before = play([{ type: "draft", key: mk("a"), text: "note" }]);

      const after = reduceA2aReviewDesk(before, {
        type: "decided",
        decision: decision({
          submitted: ["a"],
          selection: false,
          sentKey: mk("a"),
          run: { results: [result("a", "retry")], unconfirmed: [], unsent: [] },
        }),
      });

      expect(Object.fromEntries(after.drafts)).toEqual({ [mk("a")]: "note" });
    });

    it("closes the expanded items of messages the decision settled", () => {
      const before = play([
        { type: "select", picked: ["a", "b"] },
        { type: "expand", reviewId: "a" },
        { type: "expand", reviewId: "b" },
      ]);

      const after = reduceA2aReviewDesk(before, {
        type: "decided",
        decision: decision({
          submitted: ["a", "b"],
          selection: true,
          sentKey: sk("a", "b"),
          run: {
            results: [result("a", "approved"), result("b", "retry")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      });

      expect(after.expanded).toEqual(["b"]);
    });
  });
});

describe("arming the decision controls", () => {
  const disarmed = (): A2aReviewDeskState =>
    play([
      { type: "open", reviewId: "a", index: 0, focusReader: false },
      { type: "follow", reviewId: "b", index: 0, order: ["a", "b", "c"] },
    ]);

  it("starts armed", () => {
    expect(initialA2aReviewDesk(false).armed).toBe(true);
  });

  it("disarms when the list replaces the message on screen with a different one on its own, taking focus to the reader", () => {
    const state = disarmed();

    expect(state).toMatchObject({ currentId: "b", armed: false });
    expect(state.focus?.target).toBe("reader");
  });

  it("stays armed when the list only moves the message on screen to a new place", () => {
    const state = play([
      { type: "open", reviewId: "a", index: 0, focusReader: false },
      { type: "follow", reviewId: "a", index: 2, order: ["a", "b", "c"] },
    ]);

    expect(state).toMatchObject({ currentIndex: 2, armed: true });
  });

  it("stays armed when the first message appears", () => {
    expect(
      play([
        { type: "follow", reviewId: "a", index: 0, order: ["a", "b", "c"] },
      ]).armed,
    ).toBe(true);
  });

  it("disarms when an authoritative prune changes the selection, and not when it leaves it whole", () => {
    const picked = play([{ type: "select", picked: ["a", "gone"] }]);

    const changed = reduceA2aReviewDesk(picked, {
      type: "prune",
      rows: rowsOf("a"),
      revision: "r1",
    });
    const whole = reduceA2aReviewDesk(
      play([{ type: "select", picked: ["a"] }]),
      { type: "prune", rows: rowsOf("a", "b"), revision: "r1" },
    );

    expect(changed.armed).toBe(false);
    expect(whole.armed).toBe(true);
  });

  it("is armed again by an explicit arm", () => {
    expect(reduceA2aReviewDesk(disarmed(), { type: "arm" }).armed).toBe(true);
  });

  it.each<[string, A2aReviewDeskAction]>([
    [
      "opening a message",
      { type: "open", reviewId: "c", index: 2, focusReader: false },
    ],
    ["picking", { type: "pick", reviewId: "a" }],
    ["selecting", { type: "select", picked: ["a", "b"] }],
    ["clearing the selection", { type: "clear" }],
    ["going back to the selection", { type: "review" }],
    ["expanding an item", { type: "expand", reviewId: "a" }],
    ["writing a comment", { type: "draft", key: "k", text: "x" }],
  ])("is armed again by the reviewer's own action: %s", (_name, action) => {
    expect(reduceA2aReviewDesk(disarmed(), action).armed).toBe(true);
  });

  it("keeps the controls armed on the message that takes the place of one the reviewer's own decision settled", () => {
    const decided = play([
      { type: "open", reviewId: "a", index: 0, focusReader: false },
      {
        type: "decided",
        decision: decision({
          submitted: ["a"],
          selection: false,
          sentKey: mk("a"),
          run: {
            results: [result("a", "approved")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      },
    ]);
    expect(decided.advancing).toBe("a");

    const advanced = reduceA2aReviewDesk(decided, {
      type: "follow",
      reviewId: "b",
      index: 0,
      order: ["a", "b", "c"],
    });
    expect(advanced).toMatchObject({ armed: true, advancing: null });

    // The next replacement the list makes on its own disarms again.
    const later = reduceA2aReviewDesk(advanced, {
      type: "follow",
      reviewId: "c",
      index: 0,
      order: ["a", "b", "c"],
    });
    expect(later.armed).toBe(false);
  });

  it.each([
    [
      "a selection's decision",
      { selection: true, sentKey: sk("a"), outcome: "approved" as const },
    ],
    [
      "a single message the answer left pending",
      { selection: false, sentKey: mk("a"), outcome: "retry" as const },
    ],
  ])("does not advance after %s", (_name, sent) => {
    const state = play([
      { type: "open", reviewId: "a", index: 0, focusReader: false },
      {
        type: "decided",
        decision: decision({
          submitted: ["a"],
          selection: sent.selection,
          sentKey: sent.sentKey,
          run: {
            results: [result("a", sent.outcome)],
            unconfirmed: [],
            unsent: [],
          },
        }),
      },
    ]);

    expect(state.advancing).toBeNull();
  });

  it("ends an advance the reviewer abandons by opening another message", () => {
    const state = play([
      { type: "open", reviewId: "a", index: 0, focusReader: false },
      {
        type: "decided",
        decision: decision({
          submitted: ["a"],
          selection: false,
          sentKey: mk("a"),
          run: {
            results: [result("a", "approved")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      },
      { type: "open", reviewId: "z", index: 5, focusReader: false },
    ]);

    expect(state.advancing).toBeNull();
  });
});

describe("the reader's advance", () => {
  const open = (reviewId: string, index: number): A2aReviewDeskAction => ({
    type: "open",
    reviewId,
    index,
    focusReader: false,
  });
  const decideSingle = (
    reviewId: string,
    outcome: "approved" | "retry",
  ): A2aReviewDeskAction => ({
    type: "decided",
    decision: decision({
      submitted: [reviewId],
      selection: false,
      sentKey: mk(reviewId),
      run: {
        results: [result(reviewId, outcome)],
        unconfirmed: [],
        unsent: [],
      },
    }),
  });
  const follow = (
    reviewId: string | null,
    order: readonly string[],
  ): A2aReviewDeskAction => ({ type: "follow", reviewId, index: 0, order });

  it("is the exact id a single decision settled, and nothing for one that did not settle", () => {
    expect(play([open("a", 0), decideSingle("a", "approved")]).advancing).toBe(
      "a",
    );
    expect(
      play([open("a", 0), decideSingle("a", "retry")]).advancing,
    ).toBeNull();
  });

  it("exempts only the replacement of the very message that was settled", () => {
    const state = play([
      open("a", 0),
      decideSingle("a", "approved"),
      follow("b", ["b", "c"]),
    ]);

    expect(state).toMatchObject({
      currentId: "b",
      armed: true,
      advancing: null,
    });
  });

  it("disarms and takes focus to the reader when the reviewer moved on before their decision settled the first message", () => {
    const state = play([
      open("A", 0),
      open("B", 1),
      decideSingle("A", "approved"),
      follow("C", ["C", "D"]),
    ]);

    expect(state.advancing).toBeNull();
    expect(state.armed).toBe(false);
    expect(state.currentId).toBe("C");
    expect(state.focus?.target).toBe("reader");
  });

  it("is consumed by every replacement, including one to no message", () => {
    const settled = play([open("a", 0), decideSingle("a", "approved")]);

    const emptied = reduceA2aReviewDesk(settled, follow(null, []));

    expect(emptied).toMatchObject({
      currentId: null,
      advancing: null,
      armed: true,
    });
  });

  it("keeps the decision controls armed when the reviewer decided the last message in the queue", () => {
    const state = play([
      open("only", 0),
      decideSingle("only", "approved"),
      follow(null, []),
    ]);

    expect(state.armed).toBe(true);
  });

  it("disarms when a poll leaves the reader on no message and the reviewer decided nothing", () => {
    const state = play([open("a", 0), follow(null, [])]);

    expect(state.armed).toBe(false);
  });
});

describe("the comment a decision carries, by what is left", () => {
  const selectionDecision = (
    submitted: readonly string[],
    results: readonly A2aReviewDecideResult[],
  ) => ({
    type: "decided" as const,
    decision: decision({
      submitted,
      selection: true,
      sentKey: sk(...submitted),
      run: { results, unconfirmed: [], unsent: [] },
    }),
  });

  it("carries to exactly what was left of the picks, never to the selection that also holds a message not sent, which stays picked", () => {
    const before = play([
      { type: "select", picked: ["A", "B", "X"] },
      { type: "draft", key: sk("A", "B"), text: "note" },
    ]);

    const after = reduceA2aReviewDesk(
      before,
      selectionDecision(
        ["A", "B"],
        [result("A", "approved"), result("B", "retry")],
      ),
    );

    expect(after.picked).toEqual(["B", "X"]);
    expect(Object.fromEntries(after.drafts)).toEqual({ [sk("B")]: "note" });
    expect(after.drafts.has(sk("B", "X"))).toBe(false);
  });

  it("keeps a draft already written for that target, even an emptied one", () => {
    const before = play([
      { type: "select", picked: ["A", "B", "X"] },
      { type: "draft", key: sk("A", "B"), text: "note" },
      { type: "draft", key: sk("B"), text: "" },
    ]);

    const after = reduceA2aReviewDesk(
      before,
      selectionDecision(
        ["A", "B"],
        [result("A", "approved"), result("B", "retry")],
      ),
    );

    expect(Object.fromEntries(after.drafts)).toEqual({ [sk("B")]: "" });
  });

  it("carries to the selection that is exactly what was left", () => {
    const before = play([
      { type: "select", picked: ["A", "B"] },
      { type: "draft", key: sk("A", "B"), text: "note" },
    ]);

    const after = reduceA2aReviewDesk(
      before,
      selectionDecision(
        ["A", "B"],
        [result("A", "approved"), result("B", "retry")],
      ),
    );

    expect(Object.fromEntries(after.drafts)).toEqual({ [sk("B")]: "note" });
  });

  it("keeps a draft already written for exactly what was left", () => {
    const before = play([
      { type: "select", picked: ["A", "B"] },
      { type: "draft", key: sk("A", "B"), text: "note" },
      { type: "draft", key: sk("B"), text: "written for b" },
    ]);

    const after = reduceA2aReviewDesk(
      before,
      selectionDecision(
        ["A", "B"],
        [result("A", "approved"), result("B", "retry")],
      ),
    );

    expect(Object.fromEntries(after.drafts)).toEqual({
      [sk("B")]: "written for b",
    });
  });

  it("carries a single message's comment to its own key only", () => {
    const before = play([
      { type: "select", picked: ["Z"] },
      { type: "draft", key: mk("A"), text: "note" },
    ]);

    const after = reduceA2aReviewDesk(before, {
      type: "decided",
      decision: decision({
        submitted: ["A"],
        selection: false,
        sentKey: mk("A"),
        run: { results: [result("A", "retry")], unconfirmed: [], unsent: [] },
      }),
    });

    expect(Object.fromEntries(after.drafts)).toEqual({ [mk("A")]: "note" });
  });
});

describe("a2aReviewEarmarkStep", () => {
  const page = (
    generation: number,
    rowIds: readonly string[] | null,
    failed: boolean,
  ): A2aReviewPageAnswer => ({ generation, rowIds, failed });

  const step = (
    earmark: A2aReviewEarmark | null,
    pages: readonly A2aReviewPageAnswer[],
  ) => a2aReviewEarmarkStep(earmark, pages, true);

  it("does nothing without an earmark", () => {
    expect(step(null, [page(1, ["a"], false)])).toBeNull();
  });

  it("waits while the earmarked page has not appeared in the list", () => {
    expect(
      step({ index: 1, generation: null }, [page(1, ["a"], false)]),
    ).toBeNull();
    expect(
      step({ index: 1, generation: 5 }, [page(1, ["a"], false)]),
    ).toBeNull();
  });

  it("binds to the generation first assigned to the earmarked page", () => {
    expect(
      step({ index: 1, generation: null }, [
        page(1, ["a"], false),
        page(9, null, false),
      ]),
    ).toEqual({ type: "bind", generation: 9 });
  });

  it("waits for the bound page to answer", () => {
    expect(
      step({ index: 1, generation: 9 }, [
        page(1, ["a"], false),
        page(9, null, false),
      ]),
    ).toBeNull();
  });

  it("accepts only the earmarked page's own rows once it answers, never another page's", () => {
    expect(
      step({ index: 1, generation: 9 }, [
        page(1, ["a", "b"], false),
        page(9, ["c", "d"], false),
        page(3, ["e"], false),
      ]),
    ).toEqual({ type: "accept", ids: ["c", "d"] });
  });

  it("clears when the page was reassigned to another generation, though it has rows", () => {
    expect(
      step({ index: 1, generation: 9 }, [
        page(1, ["a"], false),
        page(10, ["z"], false),
      ]),
    ).toEqual({ type: "clear" });
  });

  it("clears when the bound page failed with nothing to show", () => {
    expect(
      step({ index: 1, generation: 9 }, [
        page(1, ["a"], false),
        page(9, null, true),
      ]),
    ).toEqual({ type: "clear" });
  });
  it("clears a reassigned page first, even when that page has also answered and the pages are not contiguous", () => {
    expect(
      a2aReviewEarmarkStep(
        { index: 1, generation: 9 },
        [page(1, ["a"], false), page(10, ["z"], false)],
        false,
      ),
    ).toEqual({ type: "clear" });
  });

  it("clears the failure of the assignment it was bound to, whether or not the pages are contiguous", () => {
    expect(
      a2aReviewEarmarkStep(
        { index: 1, generation: 9 },
        [page(1, ["a"], false), page(9, null, true)],
        false,
      ),
    ).toEqual({ type: "clear" });
  });

  it("binds and accepts nothing while the pages are not contiguous", () => {
    const pages = [page(1, ["a"], false), page(9, ["c"], false)];

    expect(
      a2aReviewEarmarkStep({ index: 1, generation: null }, pages, false),
    ).toBeNull();
    expect(
      a2aReviewEarmarkStep({ index: 1, generation: 9 }, pages, false),
    ).toBeNull();
  });

  it("binds and accepts once the pages are contiguous", () => {
    const pages = [page(1, ["a"], false), page(9, ["c"], false)];

    expect(
      a2aReviewEarmarkStep({ index: 1, generation: null }, pages, true),
    ).toEqual({ type: "bind", generation: 9 });
    expect(
      a2aReviewEarmarkStep({ index: 1, generation: 9 }, pages, true),
    ).toEqual({ type: "accept", ids: ["c"] });
  });
});

describe("deriveA2aReviewDesk", () => {
  const input = (
    ids: readonly string[] | null,
    overrides: {
      authoritative?: boolean;
      narrow?: boolean;
      confirmed?: ReadonlySet<string>;
    },
  ) => ({
    rows: ids === null ? null : rowsOf(...ids),
    authoritative: overrides.authoritative ?? true,
    // Unless a case says otherwise, every listed row is the queue's current one.
    confirmed: overrides.confirmed ?? new Set(ids ?? []),
    narrow: overrides.narrow ?? false,
  });
  const seenAll = (...ids: string[]): A2aReviewDeskAction => ({
    type: "see",
    ids,
  });
  const decideOne = (
    id: string,
    outcome: "approved" | "retry",
  ): A2aReviewDeskAction => ({
    type: "decided",
    decision: decision({
      submitted: [id],
      selection: false,
      sentKey: mk(id),
      run: { results: [result(id, outcome)], unconfirmed: [], unsent: [] },
    }),
  });

  describe("which rows show", () => {
    it("shows nothing before the queue first answers", () => {
      const view = deriveA2aReviewDesk(
        initialA2aReviewDesk(false),
        input(null, {}),
      );

      expect(view.shown).toEqual([]);
      expect(view.arrivals).toEqual([]);
      expect(view.currentId).toBeNull();
    });

    it("lists what was seen, and holds a later arrival behind a request", () => {
      const view = deriveA2aReviewDesk(
        play([seenAll("a", "b")]),
        input(["a", "b", "c"], {}),
      );

      expect(view.shown.map((row) => row.reviewId)).toEqual(["a", "b"]);
      expect(view.arrivals.map((row) => row.reviewId)).toEqual(["c"]);
    });

    it("leaves a settled message out, counting it while the list still carries it", () => {
      const view = deriveA2aReviewDesk(
        play([seenAll("a", "b", "c"), decideOne("b", "approved")]),
        input(["a", "b", "c"], {}),
      );

      expect(view.shown.map((row) => row.reviewId)).toEqual(["a", "c"]);
      expect(view.settledListed).toBe(1);
      expect(view.decidedCount).toBe(1);
    });

    it("counts a settled message the list no longer carries as decided, not listed", () => {
      const view = deriveA2aReviewDesk(
        play([seenAll("a", "b"), decideOne("b", "approved")]),
        input(["a"], {}),
      );

      expect(view.settledListed).toBe(0);
      expect(view.decidedCount).toBe(1);
    });

    it("keeps a message that came back pending listed, with its mark", () => {
      const state = play([
        seenAll("a"),
        {
          type: "decided",
          decision: decision({
            submitted: ["a"],
            selection: false,
            sentKey: mk("a"),
            run: { results: [], unconfirmed: ["a"], unsent: [] },
          }),
        },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a"], {}));

      expect(view.shown.map((row) => row.reviewId)).toEqual(["a"]);
      expect(view.marks.get("a")).toBe("unconfirmed");
    });
  });

  describe("the reader's message", () => {
    const reading = (ids: readonly string[], at: number) =>
      play([
        seenAll(...ids),
        { type: "open", reviewId: ids[at], index: at, focusReader: false },
        { type: "follow", reviewId: ids[at], index: at, order: ids },
      ]);

    it("is the one opened while it stays listed", () => {
      const view = deriveA2aReviewDesk(
        reading(["a", "b", "c"], 1),
        input(["a", "b", "c"], {}),
      );

      expect(view.currentId).toBe("b");
      expect(view.current?.reviewId).toBe("b");
    });

    it("is held while the list is not authoritative, even when it is missing from it", () => {
      const view = deriveA2aReviewDesk(
        reading(["a", "b", "c"], 1),
        input(["a", "c"], { authoritative: false }),
      );

      expect(view.currentId).toBe("b");
      expect(view.current).toBeUndefined();
    });

    it("is replaced by the message at its place once the list is whole", () => {
      const view = deriveA2aReviewDesk(
        reading(["a", "b", "c"], 1),
        input(["a", "c"], { authoritative: true }),
      );

      expect(view.currentId).toBe("c");
    });

    it("advances to the next message after this session settles it, even while the list is not whole", () => {
      const state = playFrom(reading(["a", "b", "c"], 1), [
        decideOne("b", "approved"),
      ]);

      const view = deriveA2aReviewDesk(
        state,
        input(["a", "b", "c"], { authoritative: false }),
      );

      expect(view.currentId).toBe("c");
    });

    it("steps back to the last message when the settled one was last", () => {
      const state = playFrom(reading(["a", "b", "c"], 2), [
        decideOne("c", "approved"),
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "b", "c"], {}));

      expect(view.currentId).toBe("b");
    });

    it("is none when nothing is shown", () => {
      const state = playFrom(reading(["a"], 0), [decideOne("a", "approved")]);

      expect(deriveA2aReviewDesk(state, input(["a"], {})).currentId).toBeNull();
    });
  });

  describe("mode and what is on screen", () => {
    const base = play([
      seenAll("a", "b", "c"),
      { type: "open", reviewId: "a", index: 0, focusReader: false },
    ]);

    it("reads the one message in single mode", () => {
      const view = deriveA2aReviewDesk(base, input(["a", "b", "c"], {}));

      expect(view.mode).toBe("single");
      expect(view.onScreenIds).toEqual(["a"]);
      expect(view.draftKey).toBe(mk("a"));
    });

    it("reads only the message being inspected, with no draft, while a selection stands", () => {
      const state = playFrom(base, [
        { type: "select", picked: ["b", "c"] },
        { type: "open", reviewId: "a", index: 0, focusReader: false },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "b", "c"], {}));

      expect(view.mode).toBe("inspect");
      expect(view.onScreenIds).toEqual(["a"]);
      expect(view.draftKey).toBeNull();
    });

    it("reads only the expanded items of a selection, and keys its draft by the set", () => {
      const state = playFrom(base, [
        { type: "select", picked: ["c", "a"] },
        { type: "expand", reviewId: "c" },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "b", "c"], {}));

      expect(view.mode).toBe("selection");
      expect(view.onScreenIds).toEqual(["c"]);
      expect(view.draftKey).toBe(sk("a", "c"));
      expect(view.selection.map((row) => row.reviewId)).toEqual(["a", "c"]);
    });

    it("reads nothing while the decided tab is open", () => {
      const view = deriveA2aReviewDesk(
        playFrom(base, [{ type: "tab", tab: "decided" }]),
        input(["a", "b", "c"], {}),
      );

      expect(view.onScreenIds).toEqual([]);
    });

    it("reads nothing on a narrow window's list, and reads again with the reader back", () => {
      const listing = playFrom(base, [{ type: "list" }]);

      const onList = deriveA2aReviewDesk(
        listing,
        input(["a", "b", "c"], { narrow: true }),
      );
      const wide = deriveA2aReviewDesk(listing, input(["a", "b", "c"], {}));
      const back = deriveA2aReviewDesk(
        playFrom(listing, [
          { type: "open", reviewId: "a", index: 0, focusReader: false },
        ]),
        input(["a", "b", "c"], { narrow: true }),
      );

      expect(onList.readerShown).toBe(false);
      expect(onList.onScreenIds).toEqual([]);
      expect(wide.readerShown).toBe(true);
      expect(back.onScreenIds).toEqual(["a"]);
    });

    it("selects only rows still shown, in row order", () => {
      const state = playFrom(base, [
        { type: "select", picked: ["c", "gone", "a"] },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "b", "c"], {}));

      expect(view.selection.map((row) => row.reviewId)).toEqual(["a", "c"]);
    });
  });
  describe("what a selection is missing", () => {
    it("counts the picks the list does not show, and none when all are shown", () => {
      const state = play([
        seenAll("a", "b"),
        { type: "select", picked: ["a", "b", "later"] },
      ]);

      const partial = deriveA2aReviewDesk(state, input(["a", "b"], {}));
      const whole = deriveA2aReviewDesk(
        playFrom(state, [seenAll("later")]),
        input(["a", "b", "later"], {}),
      );

      expect(partial.selectionMissing).toBe(1);
      expect(partial.selection.map((row) => row.reviewId)).toEqual(["a", "b"]);
      expect(whole.selectionMissing).toBe(0);
    });

    it("counts a pick that is loaded but not yet shown as missing", () => {
      const state = play([
        seenAll("a"),
        { type: "select", picked: ["a", "arrival"] },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "arrival"], {}));

      expect(view.selectionMissing).toBe(1);
    });

    it("counts nothing with no selection", () => {
      expect(
        deriveA2aReviewDesk(play([seenAll("a")]), input(["a"], {}))
          .selectionMissing,
      ).toBe(0);
    });
  });

  describe("the reader's place when the list changes", () => {
    it("advances to the next message, not the one after, when an earlier message left before the reader's was settled", () => {
      const opened = play([
        seenAll("A", "B", "C", "D"),
        { type: "open", reviewId: "B", index: 1, focusReader: false },
      ]);
      // A left the queue: the list follows B to its new place.
      const followed = playFrom(opened, [
        { type: "follow", reviewId: "B", index: 0, order: ["B", "C", "D"] },
      ]);
      expect(followed.currentIndex).toBe(0);

      const settled = playFrom(followed, [decideOne("B", "approved")]);
      const view = deriveA2aReviewDesk(settled, input(["B", "C", "D"], {}));

      expect(view.currentId).toBe("C");
    });
  });

  describe("what a decision counts", () => {
    it("counts a message already gone as settled but not as decided", () => {
      const state = play([
        seenAll("a", "b", "c"),
        {
          type: "decided",
          decision: decision({
            submitted: ["a", "b", "c"],
            selection: true,
            sentKey: sk("a", "b", "c"),
            run: {
              results: [
                result("a", "approved"),
                result("b", "not_found"),
                result("c", "retry"),
              ],
              unconfirmed: [],
              unsent: [],
            },
          }),
        },
      ]);

      const view = deriveA2aReviewDesk(state, input(["a", "b", "c"], {}));

      expect(view.decidedCount).toBe(1);
      expect(view.shown.map((row) => row.reviewId)).toEqual(["c"]);
      expect(view.settledListed).toBe(2);
    });
  });

  describe("the comment a decision carries", () => {
    it("never overwrites a draft already written for the messages left to decide", () => {
      const before = play([
        { type: "select", picked: ["a", "b"] },
        { type: "draft", key: sk("a", "b"), text: "sent note" },
        { type: "draft", key: sk("b"), text: "b's own note" },
        { type: "draft", key: mk("b"), text: "b alone" },
      ]);

      const after = reduceA2aReviewDesk(before, {
        type: "decided",
        decision: decision({
          submitted: ["a", "b"],
          selection: true,
          sentKey: sk("a", "b"),
          run: {
            results: [result("a", "approved"), result("b", "retry")],
            unconfirmed: [],
            unsent: [],
          },
        }),
      });

      expect(Object.fromEntries(after.drafts)).toEqual({
        [sk("b")]: "b's own note",
        [mk("b")]: "b alone",
      });
    });
  });
  describe("who takes over when the reader's message leaves", () => {
    const reading = (
      order: readonly string[],
      current: string,
    ): A2aReviewDeskState =>
      play([
        seenAll(...order),
        {
          type: "open",
          reviewId: current,
          index: order.indexOf(current),
          focusReader: false,
        },
        {
          type: "follow",
          reviewId: current,
          index: order.indexOf(current),
          order,
        },
      ]);
    const afterAuthoritativeRemoval = (
      state: A2aReviewDeskState,
      remaining: readonly string[],
    ) => {
      const view = deriveA2aReviewDesk(state, input(remaining, {}));
      const followed = reduceA2aReviewDesk(state, {
        type: "follow",
        reviewId: view.currentId,
        index: 0,
        order: remaining,
      });
      return { view, followed };
    };

    it("is the next message in the list's own order when several leave, and disarms the controls", () => {
      const state = reading(["A", "B", "C", "D"], "B");

      const { view, followed } = afterAuthoritativeRemoval(state, ["C", "D"]);

      expect(view.currentId).toBe("C");
      expect(followed.armed).toBe(false);
    });

    it("is the message before it when it was last", () => {
      const state = reading(["A", "B", "C"], "C");

      const { view } = afterAuthoritativeRemoval(state, ["A", "B"]);

      expect(view.currentId).toBe("B");
    });

    it("is the last one before it when nothing after it remains", () => {
      const state = reading(["A", "B", "C"], "B");

      const { view } = afterAuthoritativeRemoval(state, ["A"]);

      expect(view.currentId).toBe("A");
    });

    it("is the next message, with the controls armed, when the reviewer's own decision settled it", () => {
      const state = playFrom(reading(["A", "B", "C", "D"], "B"), [
        decideOne("B", "approved"),
      ]);

      const view = deriveA2aReviewDesk(state, input(["A", "B", "C", "D"], {}));
      const followed = reduceA2aReviewDesk(state, {
        type: "follow",
        reviewId: view.currentId,
        index: 1,
        order: ["A", "C", "D"],
      });

      expect(view.currentId).toBe("C");
      expect(followed.armed).toBe(true);
    });

    describe("while the list is not whole", () => {
      const order = ["A", "B", "C", "D"];
      const leftAtBoundary = () => {
        const state = reading(order, "B");
        return deriveA2aReviewDesk(
          state,
          input(["A"], { authoritative: false }),
        );
      };

      it("holds the reader, showing, reading and deciding nothing, while its successors have not arrived", () => {
        const view = leftAtBoundary();

        expect(view.holding).toBe(true);
        expect(view.current).toBeUndefined();
        expect(view.onScreenIds).toEqual([]);
        expect(view.draftKey).toBeNull();
      });

      it("does not hold while a selection stands: the explicit selection beats the single hold, and the hold returns once it is cleared", () => {
        const held = reading(order, "B");
        const incomplete = input(["A"], { authoritative: false });

        const alone = deriveA2aReviewDesk(held, incomplete);
        const selecting = deriveA2aReviewDesk(
          playFrom(held, [{ type: "select", picked: ["A"] }]),
          incomplete,
        );
        const cleared = deriveA2aReviewDesk(
          playFrom(held, [
            { type: "select", picked: ["A"] },
            { type: "clear" },
          ]),
          incomplete,
        );

        expect(alone.holding).toBe(true);
        expect(selecting).toMatchObject({ holding: false, mode: "selection" });
        expect(cleared.holding).toBe(true);
      });

      it("takes the successor once a whole answer brings it", () => {
        const state = reading(order, "B");

        const view = deriveA2aReviewDesk(
          state,
          input(["A", "C"], { authoritative: true }),
        );

        expect(view.holding).toBe(false);
        expect(view.currentId).toBe("C");
        expect(view.onScreenIds).toEqual(["C"]);
      });

      it("holds with no successor while not whole, and steps back to the predecessor once whole", () => {
        const state = reading(["A", "B", "C"], "C");

        const incomplete = deriveA2aReviewDesk(
          state,
          input(["A", "B"], { authoritative: false }),
        );
        const whole = deriveA2aReviewDesk(
          state,
          input(["A", "B"], { authoritative: true }),
        );

        expect(incomplete.holding).toBe(true);
        expect(incomplete.onScreenIds).toEqual([]);
        expect(whole).toMatchObject({ holding: false, currentId: "B" });
      });

      it("holds a message that merely went missing even when a later one is listed, until the list is whole", () => {
        const state = reading(order, "B");

        const view = deriveA2aReviewDesk(
          state,
          input(["A", "D"], { authoritative: false }),
        );

        expect(view.holding).toBe(true);
        expect(view.onScreenIds).toEqual([]);
      });

      it("hands over from a message the reviewer settled only to the very next one, and only once it is listed and confirmed", () => {
        const state = playFrom(reading(order, "B"), [
          decideOne("B", "approved"),
        ]);
        const incomplete = (
          ids: readonly string[],
          confirmed: readonly string[],
        ) =>
          deriveA2aReviewDesk(
            state,
            input(ids, { authoritative: false, confirmed: new Set(confirmed) }),
          );

        // C is the very next message, and it is listed and confirmed.
        expect(incomplete(["A", "C", "D"], ["A", "C", "D"])).toMatchObject({
          holding: false,
          currentId: "C",
        });
        // C is listed but no page of the current run confirms it.
        expect(incomplete(["A", "C", "D"], ["A"]).holding).toBe(true);
        // C is absent: D, however confirmed, is never taken in its place.
        expect(incomplete(["A", "D"], ["A", "D"])).toMatchObject({
          holding: true,
          onScreenIds: [],
        });
      });

      it("holds for C when it is absent from the new first page and D sits only on a superseded page, then takes C once confirmed", () => {
        const state = playFrom(reading(order, "B"), [
          decideOne("B", "approved"),
        ]);

        const held = deriveA2aReviewDesk(
          state,
          input(["A", "D"], {
            authoritative: false,
            confirmed: new Set(["A"]),
          }),
        );
        const confirmed = deriveA2aReviewDesk(
          state,
          input(["A", "C", "D"], {
            authoritative: false,
            confirmed: new Set(["A", "C"]),
          }),
        );

        expect(held).toMatchObject({ holding: true, onScreenIds: [] });
        expect(held.currentId).not.toBe("D");
        expect(confirmed).toMatchObject({ holding: false, currentId: "C" });
      });

      it("skips a message the reviewer already settled when naming the very next one", () => {
        const state = playFrom(reading(order, "B"), [
          decideOne("C", "approved"),
          decideOne("B", "approved"),
        ]);

        const view = deriveA2aReviewDesk(
          state,
          input(["A", "D"], {
            authoritative: false,
            confirmed: new Set(["A", "D"]),
          }),
        );

        expect(view).toMatchObject({ holding: false, currentId: "D" });
      });
    });
  });
});
