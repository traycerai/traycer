import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditFacts, type EditFacts } from "@/hooks/chats/use-edit-facts";
import {
  changedArtifact,
  detailedBeside,
  detailedLoadOf,
  focusedWindowOf,
  reacted,
  replied,
  said,
  type ChatScript,
  type DetailedBeside,
} from "@/lib/chat/__tests__/focused-and-detailed-fixtures";
import {
  editSubmitNeedsRevertPrompt,
  revertPromptArtifactCount,
} from "@/lib/chat/file-edits-below-message";
import {
  hydratedRecords,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { DETAILED_ROWS_WAIT_MS } from "@/stores/chats/load-detailed-from-message";

const FIRST = said("first", 1);
const EDITED = said("edited", 2);
const LATER = said("later", 3);
const LATER_REPLY = replied("later", 4);
const LAST = said("last", 5);

const FILES_CHANGED: ChatScript = {
  messages: [FIRST, EDITED, LATER, LATER_REPLY],
  events: [changedArtifact("later", "plan")],
  drawn: ["first", "edited", "later", "reply-later"],
};

/** A bot turn the Focused view does not draw, below the edited message. */
const HIDDEN_AFTER: ChatScript = {
  messages: [FIRST, EDITED, replied("edited", 3)],
  events: [changedArtifact("edited", "plan")],
  drawn: ["first", "edited"],
};

const NOTHING_AFTER: ChatScript = {
  messages: [FIRST, EDITED],
  events: [],
  drawn: ["first", "edited"],
};

const REACTION_AFTER: ChatScript = {
  messages: [FIRST, EDITED, reacted("reaction", 3)],
  events: [],
  drawn: ["first", "edited"],
};

let detailed: DetailedBeside;

beforeEach(() => {
  detailed = detailedBeside();
});

afterEach(() => {
  detailed.dispose();
  vi.useRealTimers();
});

interface Screen {
  readonly window: TranscriptWindow | null;
  readonly editedMessageId: string | null;
}

/** The hook over the window on screen, with every answer it has drawn. */
function watch(script: ChatScript, screen: Screen) {
  const drawn: Array<{
    readonly loading: boolean;
    readonly warns: boolean;
  }> = [];
  const view = renderHook(
    (props: Screen) => {
      const records =
        props.window === null ? script : hydratedRecords(props.window);
      const facts = useEditFacts({
        messages: records.messages,
        events: records.events,
        transcriptWindow: props.window,
        transcripts: detailed.views,
        editedMessageId: props.editedMessageId,
      });
      drawn.push({
        loading: facts.loading,
        warns: facts.clearsLaterMessages,
      });
      return facts;
    },
    { initialProps: screen },
  );
  return { ...view, drawn };
}

function focusedEdit(script: ChatScript) {
  return watch(script, {
    window: focusedWindowOf(script),
    editedMessageId: "edited",
  });
}

function show(window: TranscriptWindow): void {
  act(() => detailed.show(window));
}

function loadDetailed(script: ChatScript): void {
  const load = detailedLoadOf(script, null);
  show(load.tail);
  show(load.indexed);
  show(load.loaded);
}

/** What the person is asked and warned of, with a reply quoting `quotedId`. */
function answersOf(facts: EditFacts, script: ChatScript) {
  if (facts.revertScope === null) throw new Error("Expected an open edit");
  const quoting = (messageId: string) =>
    facts.clearsQuotedMessage("edited", { kind: "message", messageId });
  const lastSaid = script.messages.findLast(
    ({ role, messageId }) => role === "user" && messageId !== "reaction",
  );
  if (lastSaid === undefined) throw new Error("Expected a person's message");
  return {
    asks: editSubmitNeedsRevertPrompt(facts.revertScope),
    artifacts: revertPromptArtifactCount(facts.revertScope),
    warns: facts.clearsLaterMessages,
    loading: facts.loading,
    clearsEarlierQuote: quoting("first"),
    clearsLastSaidQuote: quoting(lastSaid.messageId),
  };
}

describe("an edit in a chat with one window, or with Detailed on screen", () => {
  it.each([
    ["no window", null],
    ["Detailed's window", detailedLoadOf(FILES_CHANGED, null).loaded],
  ])("answers from %s and asks nothing of the other view", (_name, window) => {
    const { result } = watch(FILES_CHANGED, {
      window,
      editedMessageId: "edited",
    });

    expect(answersOf(result.current, FILES_CHANGED)).toMatchObject({
      asks: true,
      artifacts: 1,
      warns: true,
      loading: false,
    });
    expect(detailed.opened).toEqual([]);
    expect(detailed.reported).toEqual([]);
  });
});

const SAME_AS_DETAILED: ReadonlyArray<readonly [string, ChatScript]> = [
  ["files changed below", FILES_CHANGED],
  ["nothing changed below", { ...FILES_CHANGED, events: [] }],
  [
    "one artifact changed in two turns",
    {
      messages: [FIRST, EDITED, LATER, LATER_REPLY, LAST, replied("last", 6)],
      events: [
        changedArtifact("later", "plan"),
        changedArtifact("last", "plan"),
      ],
      drawn: ["first", "edited", "later", "reply-later", "last", "reply-last"],
    },
  ],
  ["a hidden turn after the last message the person sees", HIDDEN_AFTER],
  ["nothing after it", NOTHING_AFTER],
  ["only a reaction after it", REACTION_AFTER],
];

describe("an edit asked from the Focused view", () => {
  it.each(SAME_AS_DETAILED)(
    "asks and warns as the Detailed view does: %s",
    (_name, script) => {
      const onDetailed = watch(script, {
        window: detailedLoadOf(script, null).loaded,
        editedMessageId: "edited",
      });
      const expected = answersOf(onDetailed.result.current, script);
      onDetailed.unmount();

      const onFocused = focusedEdit(script);
      loadDetailed(script);

      expect(answersOf(onFocused.result.current, script)).toEqual(expected);
    },
  );
});

describe("the warning while Detailed is on its way", () => {
  function warningsThroughLoad(script: ChatScript) {
    const view = focusedEdit(script);
    loadDetailed(script);
    expect(view.result.current.loading).toBe(false);
    return view.drawn;
  }

  /** It never shows and then goes. */
  function expectStaysOnceShown(warnings: ReadonlyArray<boolean>): void {
    const from = warnings.indexOf(true);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(warnings.slice(from)).not.toContain(false);
  }

  it("waits for Detailed's rows before it can answer", () => {
    const view = focusedEdit(FILES_CHANGED);

    expect(view.result.current.loading).toBe(true);
  });

  it("shows at once when a drawn message follows, and stays", () => {
    const drawn = warningsThroughLoad(FILES_CHANGED);

    expect(drawn.map(({ warns }) => warns)).not.toContain(false);
    expect(drawn[0].loading).toBe(true);
  });

  it("shows once Detailed holds a hidden row below, when only that follows", () => {
    const view = focusedEdit(HIDDEN_AFTER);
    expect(view.result.current.clearsLaterMessages).toBe(false);
    expect(view.result.current.loading).toBe(true);

    loadDetailed(HIDDEN_AFTER);

    expectStaysOnceShown(view.drawn.map(({ warns }) => warns));
    expect(view.result.current.clearsLaterMessages).toBe(true);
  });

  it.each([
    ["nothing follows", NOTHING_AFTER],
    ["only a reaction follows", REACTION_AFTER],
  ])("never shows when %s", (_name, script) => {
    const view = focusedEdit(script);
    loadDetailed(script);

    expect(view.drawn.map(({ warns }) => warns)).not.toContain(true);
    expect(view.result.current.loading).toBe(false);
  });
});

/** Sending asks, and the question has no number on it. */
function expectAsksWithoutNumber(facts: EditFacts): void {
  expect(facts.loading).toBe(false);
  if (facts.revertScope === null) throw new Error("Expected an open edit");
  expect(editSubmitNeedsRevertPrompt(facts.revertScope)).toBe(true);
  expect(revertPromptArtifactCount(facts.revertScope)).toBeNull();
}

describe("an edit Detailed cannot answer for", () => {
  /** Each way Detailed fails to answer, over a chat with `script`'s rows. */
  const FAILURES: ReadonlyArray<
    readonly [string, (script: ChatScript) => void]
  > = [
    [
      "the rows below are more than a window holds",
      (script) =>
        show(detailedLoadOf(script, TRANSCRIPT_WINDOW_MAX_BYTES).indexed),
    ],
    [
      "the finished index has no such row",
      () =>
        show(
          detailedLoadOf(
            { messages: [FIRST, LATER], events: [], drawn: [] },
            null,
          ).indexed,
        ),
    ],
    [
      "the wait runs out",
      () => {
        act(() => {
          vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
        });
      },
    ],
  ];

  it.each(FAILURES)(
    "asks with no number, and warns of a drawn message, when %s",
    (_name, fail) => {
      vi.useFakeTimers();
      const view = focusedEdit(FILES_CHANGED);

      fail(FILES_CHANGED);

      expectAsksWithoutNumber(view.result.current);
      expect(view.result.current.clearsLaterMessages).toBe(true);
    },
  );

  it("does not warn of a message nobody knows of", () => {
    vi.useFakeTimers();
    const view = focusedEdit(NOTHING_AFTER);
    // The index knows of no row below, and Detailed never serves the edited one.
    act(() => {
      vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    });

    expect(view.result.current.clearsLaterMessages).toBe(false);
  });

  it("keeps waiting until the wait runs out", () => {
    vi.useFakeTimers();
    const view = focusedEdit(FILES_CHANGED);

    act(() => {
      vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS - 1);
    });

    expect(view.result.current.loading).toBe(true);
  });
});

describe("an edit while Detailed's stream is behind", () => {
  /** What Detailed held when its stream ended: no file changed below. */
  const STALE: ChatScript = { ...FILES_CHANGED, events: [] };
  const stale = detailedLoadOf(STALE, null).loaded;
  const current = detailedLoadOf(FILES_CHANGED, null).loaded;

  /** An edit opened on either view over a Detailed window that is behind. */
  const ON_SCREEN: ReadonlyArray<readonly [string, TranscriptWindow, Screen]> =
    [
      [
        "Focused",
        current,
        { window: focusedWindowOf(STALE), editedMessageId: "edited" },
      ],
      ["Detailed", current, { window: stale, editedMessageId: "edited" }],
    ];

  function editBehind(screen: Screen) {
    show(stale);
    act(() => detailed.fallBehind());
    return watch(STALE, screen);
  }

  it.each(ON_SCREEN)(
    "waits for the next snapshot and answers from it, with %s on screen",
    (name, next, screen) => {
      const view = editBehind(screen);
      expect(view.result.current.loading).toBe(true);

      act(() => detailed.catchUp(next));
      // Detailed on screen draws the snapshot it got.
      if (name === "Detailed") view.rerender({ ...screen, window: next });

      expect(answersOf(view.result.current, FILES_CHANGED)).toMatchObject({
        asks: true,
        artifacts: 1,
        loading: false,
      });
    },
  );

  it.each(ON_SCREEN)(
    "asks with no number once the wait runs out, with %s on screen",
    (_name, _next, screen) => {
      vi.useFakeTimers();
      const view = editBehind(screen);

      act(() => {
        vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS - 1);
      });
      expect(view.result.current.loading).toBe(true);
      act(() => {
        vi.advanceTimersByTime(1);
      });

      expectAsksWithoutNumber(view.result.current);
    },
  );

  it("holds no rows of a window whose connection came back, until its snapshot", () => {
    vi.useFakeTimers();
    show(stale);
    act(() => detailed.reconnect());
    const view = watch(STALE, {
      window: focusedWindowOf(STALE),
      editedMessageId: "edited",
    });
    expect(view.result.current.loading).toBe(true);

    act(() => {
      vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    });
    expectAsksWithoutNumber(view.result.current);

    show(current);
    expect(answersOf(view.result.current, FILES_CHANGED)).toMatchObject({
      asks: true,
      artifacts: 1,
    });
  });
});

describe("the rows an open edit reads from Detailed", () => {
  const load = detailedLoadOf(FILES_CHANGED, null);
  const focused = focusedWindowOf(FILES_CHANGED);
  const open: Screen = { window: focused, editedMessageId: "edited" };
  const closed: Screen = { window: focused, editedMessageId: null };
  const FROM_EDITED = { fromOrdinal: 1, toOrdinal: 4 };

  it("opens Detailed and asks for the rows once the index is in", () => {
    watch(FILES_CHANGED, open);
    expect(detailed.opened).toContain("detailed");
    show(load.tail);
    expect(detailed.reported).toEqual([]);

    show(load.indexed);

    expect(detailed.reported).toEqual([FROM_EDITED]);
  });

  it("lets go of them when the edit closes", () => {
    const view = watch(FILES_CHANGED, open);
    show(load.indexed);

    view.rerender(closed);

    expect(detailed.reported.at(-1)).toBeNull();
  });

  it("gives Detailed back the range it had before", () => {
    const before = { fromOrdinal: 0, toOrdinal: 1 };
    show({ ...load.indexed, visibleOrdinals: before });
    const view = watch(FILES_CHANGED, open);
    expect(detailed.reported).toEqual([FROM_EDITED]);

    view.rerender(closed);

    expect(detailed.reported.at(-1)).toEqual(before);
  });

  it("drops the earlier range when Detailed's rows were renumbered", () => {
    show({
      ...load.indexed,
      visibleOrdinals: { fromOrdinal: 0, toOrdinal: 1 },
    });
    const view = watch(FILES_CHANGED, open);
    show({ ...load.indexed, epoch: 2 });

    view.rerender(closed);

    expect(detailed.reported.at(-1)).toBeNull();
  });

  it("lets go of them when Detailed comes on screen", () => {
    const view = watch(FILES_CHANGED, open);
    show(load.indexed);

    view.rerender({ window: load.loaded, editedMessageId: "edited" });

    expect(detailed.reported.at(-1)).toBeNull();
  });

  it("asks for the longer range when a row arrives", () => {
    watch(FILES_CHANGED, open);
    show(load.indexed);

    show({ ...load.indexed, rowCount: 5 });

    expect(detailed.reported.at(-1)).toEqual({
      fromOrdinal: 1,
      toOrdinal: 5,
    });
  });
});

describe("whether an edit from Focused clears the message a held reply quotes", () => {
  function clears(
    view: { readonly result: { readonly current: EditFacts } },
    messageId: string,
  ): boolean {
    return view.result.current.clearsQuotedMessage("edited", {
      kind: "message",
      messageId,
    });
  }

  it("goes by the Focused view's order for two messages it lists", () => {
    const view = focusedEdit(FILES_CHANGED);

    expect(clears(view, "first")).toBe(false);
    expect(clears(view, "later")).toBe(true);
  });

  it("asks Detailed about a quote the Focused view does not list", () => {
    const script: ChatScript = {
      ...FILES_CHANGED,
      drawn: ["edited", "later"],
    };
    const view = focusedEdit(script);

    expect(clears(view, "first")).toBe(true);
    loadDetailed(script);
    expect(clears(view, "first")).toBe(false);
  });

  it("takes a quote neither view lists as cleared until every row below is held", () => {
    const view = focusedEdit(FILES_CHANGED);
    expect(clears(view, "older")).toBe(true);

    loadDetailed(FILES_CHANGED);

    expect(clears(view, "older")).toBe(false);
  });
});
