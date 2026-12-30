/**
 * A canvas or HTML page draws its comment pins numbered by creation order
 * (`useOrderedFrameThreads`); the sidebar card of the same thread carries that
 * number, however the list is grouped, ordered or filtered. Every expected
 * number is read from the real hook, fed the same threads.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CommentSidebar } from "@/components/comments/comment-sidebar";
import { useOrderedFrameThreads } from "@/components/comments/use-ordered-frame-threads";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { createAppQueryClient } from "@/lib/query-client";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "artifact-1";

const framePages = vi.hoisted(() => ({ threads: [] as CommentThreadWire[] }));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => framePages.threads,
}));

type ThreadData = CommentThreadWire["data"];

function thread(
  threadId: string,
  createdAt: number,
  data: Omit<ThreadData, "createdByUserId">,
): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt,
    comments: [],
    data: { createdByUserId: "user-1", ...data },
  };
}

function resolvedThread(source: CommentThreadWire): CommentThreadWire {
  return { ...source, resolved: true };
}

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = createAppQueryClient();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  framePages.threads = [];
});

function renderSidebar(
  artifactType: CommentArtifactKind,
  threads: readonly CommentThreadWire[],
  anchorPositions: ReadonlyMap<string, number>,
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CommentSidebar
        epicId={EPIC_ID}
        hostClient={null}
        artifactType={artifactType}
        artifactId={ARTIFACT_ID}
        laneThreads={threads}
        laneDroppedAt={null}
        commentRoomAvailability={{ kind: "available" }}
        anchorPositions={{ positions: anchorPositions }}
        anchorsRead
        currentUserId="user-1"
        canModerate={false}
        onActivateThread={() => undefined}
      />
    </QueryClientProvider>,
  );
}

/** The number the page draws on a thread's pin, read from the real hook. */
function pageNumbers(
  artifactType: "canvas" | "html",
  threads: readonly CommentThreadWire[],
): (threadId: string) => string {
  framePages.threads = [...threads];
  const { result } = renderHook(() =>
    useOrderedFrameThreads(EPIC_ID, ARTIFACT_ID, artifactType),
  );
  const ordered = result.current;
  if (ordered === null) throw new Error("the page has no threads");
  return (threadId) => {
    const found = ordered.find(
      ({ thread: { threadId: id } }) => id === threadId,
    );
    if (found === undefined) throw new Error(`no pin for ${threadId}`);
    return String(found.number);
  };
}

interface ExpectedCard {
  readonly quote: string;
  /** The number on the card's pin, or `null` for a card that has none. */
  readonly pin: string | null;
  readonly resolved: boolean;
}

function openCard(quote: string, pin: string | null): ExpectedCard {
  return { quote, pin, resolved: false };
}

function resolvedCard(quote: string, pin: string | null): ExpectedCard {
  return { quote, pin, resolved: true };
}

function headerName({ quote, pin, resolved }: ExpectedCard): RegExp {
  const state = resolved ? "(?=.*Resolved)" : "(?!.*Resolved)";
  const pinned = pin === null ? "" : `Pin ${pin},\\s+`;
  return new RegExp(`^${state}${pinned}${quote}\\b`);
}

/**
 * Asserts the list is exactly these cards, top to bottom. A collapsed card's
 * header is its only button, so the buttons' order is the list's order, and a
 * header's accessible name carries the pin ("Pin 5, <quote> ...") and the
 * resolved state. The drawn badge is hidden from assistive tech, so its numerals
 * are read as plain text: they must be the same numbers, in the same order.
 */
function expectListed(expected: readonly ExpectedCard[]) {
  const headers = screen.getAllByRole("button");
  expect(headers).toHaveLength(expected.length);
  expect(
    expected.map((card) =>
      headers.indexOf(screen.getByRole("button", { name: headerName(card) })),
    ),
  ).toEqual(expected.map((_card, index) => index));
  expect(
    screen.queryAllByText(/^\d+$/).map((badge) => badge.textContent),
  ).toEqual(expected.flatMap(({ pin }) => (pin === null ? [] : [pin])));
}

function openTab(name: "Open" | "Resolved" | "All") {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0,
    ctrlKey: false,
  });
}

describe("pin numbers in the canvas comment list", () => {
  // Creation order (ties broken by thread id) is not the list order: the list
  // follows anchor position, then groups by board, canvas pins and whole canvas.
  const threads = [
    thread("element-home", 10, {
      anchorKind: "element",
      artboard: "boards/home.html",
      elementId: "hero",
      quotedText: "Hero heading",
    }),
    thread("text-settings", 10, {
      anchorKind: "text",
      artboard: "boards/settings.html",
      quotedText: "Save changes",
    }),
    thread("whole", 20, { anchorKind: "artifact" }),
    thread("point", 30, {
      anchorKind: "canvas-point",
      page: "page-1",
      x: 10,
      y: 20,
      label: "Logo spacing",
    }),
    thread("element-home-2", 40, {
      anchorKind: "element",
      artboard: "boards/home.html",
      elementId: "cta",
      quotedText: "Call to action",
    }),
  ];
  const anchorPositions = new Map([
    ["element-home-2", 1],
    ["point", 2],
    ["element-home", 3],
    ["text-settings", 4],
  ]);

  it("shows each card the number its pin has on the canvas, under the same groups", () => {
    const pin = pageNumbers("canvas", threads);

    renderSidebar("canvas", threads, anchorPositions);

    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "home.html",
      "Pinned on canvas",
      "settings.html",
      "Whole canvas",
    ]);
    expect(
      screen
        .getAllByRole("list")
        .map((group) => within(group).getAllByRole("button").length),
    ).toEqual([2, 1, 1, 1]);
    expectListed([
      openCard("Call to action", pin("element-home-2")),
      openCard("Hero heading", pin("element-home")),
      openCard("Logo spacing", pin("point")),
      openCard("Save changes", pin("text-settings")),
      openCard("Whole canvas", null),
    ]);
  });
});

describe("comments on a spot of a board in the canvas comment list", () => {
  it("lists them under their board, and says one with its board gone lost its place", () => {
    const spot = (label: string) => ({
      anchorKind: "canvas-point" as const,
      page: "page-1",
      x: 10,
      y: 20,
      label,
    });
    const onBoard = (label: string) => ({
      ...spot(label),
      board: "boards/home.html",
      boardX: 4,
      boardY: 8,
    });
    const threads = [
      thread("placed", 1, onBoard("still there")),
      thread("gone", 2, onBoard("moved away")),
      thread("point", 3, spot("bare spot")),
    ];
    const pin = pageNumbers("canvas", threads);

    renderSidebar(
      "canvas",
      threads,
      new Map([
        ["placed", 1],
        ["point", 2],
      ]),
    );

    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual(["home.html", "Pinned on canvas"]);
    expect(
      screen
        .getAllByRole("list")
        .map((group) => within(group).getAllByRole("button").length),
    ).toEqual([2, 1]);
    expectListed([
      openCard("still there", pin("placed")),
      openCard("moved away", pin("gone")),
      openCard("bare spot", pin("point")),
    ]);
    expect(screen.getAllByText("Anchor missing")).toHaveLength(1);
    expect(
      within(screen.getAllByRole("listitem")[1]).queryByText("Anchor missing"),
    ).not.toBeNull();
  });
});

describe("pin numbers in the HTML comment list", () => {
  it("shows each card the number its pin has on the page", () => {
    const threads = [
      thread("heading", 1, {
        anchorKind: "element",
        elementId: "title",
        quotedText: "Page title",
      }),
      thread("paragraph", 2, { anchorKind: "text", quotedText: "Lorem ipsum" }),
      thread("footer", 3, {
        anchorKind: "element",
        elementId: "footer",
        quotedText: "Footer note",
      }),
    ];
    const pin = pageNumbers("html", threads);

    renderSidebar(
      "html",
      threads,
      new Map([
        ["footer", 1],
        ["heading", 2],
        ["paragraph", 3],
      ]),
    );

    expectListed([
      openCard("Footer note", pin("footer")),
      openCard("Page title", pin("heading")),
      openCard("Lorem ipsum", pin("paragraph")),
    ]);
  });
});

describe("a comment that was never put at a place", () => {
  // As a reader of the shared page writes it.
  it.each([
    { kind: "html" as const, quotedText: "Launch in May", missing: false },
    { kind: "html" as const, quotedText: "", missing: false },
    { kind: "canvas" as const, quotedText: "", missing: false },
    { kind: "file" as const, quotedText: "", missing: false },
    { kind: "spec" as const, quotedText: "Launch in May", missing: true },
  ])(
    "is said to have lost its place on $kind quoting '$quotedText': $missing",
    ({ kind, quotedText, missing }) => {
      renderSidebar(kind, [thread("reader", 1, { quotedText })], new Map());

      expect(screen.queryByText("Anchor missing") !== null).toBe(missing);
    },
  );

  it.each([
    { kind: "canvas" as const, quotedText: "", reads: "Whole canvas" },
    { kind: "html" as const, quotedText: "", reads: "Whole page" },
    {
      kind: "html" as const,
      quotedText: "Launch in May",
      reads: "Launch in May",
    },
  ])(
    "is listed on $kind quoting '$quotedText' as $reads",
    ({ kind, quotedText, reads }) => {
      renderSidebar(kind, [thread("reader", 1, { quotedText })], new Map());

      expectListed([openCard(reads, null)]);
    },
  );
});

describe("comments a reader of the shared page wrote on page text", () => {
  it("numbers only the quote with a place, names the page of each, and calls neither lost", () => {
    const onPage = (quotedText: string) => ({
      anchorKind: "artifact" as const,
      artboard: "pricing.html",
      quotedText,
    });
    const threads = [
      thread("placed", 1, onPage("ten dollars")),
      thread("gone", 2, onPage("free forever")),
      thread("whole", 3, { anchorKind: "artifact", quotedText: "" }),
    ];
    const pin = pageNumbers("html", threads);

    renderSidebar("html", threads, new Map([["placed", 1]]));

    expectListed([
      openCard("ten dollars", pin("placed")),
      openCard("free forever", null),
      openCard("Whole page", null),
    ]);
    expect(screen.queryAllByText("pricing.html")).toHaveLength(2);
    expect(screen.queryByText("Anchor missing")).toBeNull();
  });
});

describe("pin numbers across the Open, Resolved and All tabs", () => {
  it("keeps the number a thread was created with when a tab hides its neighbours", () => {
    const threads = [
      resolvedThread(
        thread("first", 1, { anchorKind: "text", quotedText: "Header copy" }),
      ),
      thread("second", 2, { anchorKind: "text", quotedText: "Body copy" }),
      resolvedThread(
        thread("third", 3, { anchorKind: "text", quotedText: "Footer copy" }),
      ),
    ];
    const pin = pageNumbers("html", threads);

    renderSidebar("html", threads, new Map());

    expectListed([openCard("Body copy", pin("second"))]);

    openTab("Resolved");
    expectListed([
      resolvedCard("Header copy", pin("first")),
      resolvedCard("Footer copy", pin("third")),
    ]);

    openTab("All");
    expectListed([
      resolvedCard("Header copy", pin("first")),
      openCard("Body copy", pin("second")),
      resolvedCard("Footer copy", pin("third")),
    ]);
  });
});

describe("threads with no pin on the page", () => {
  // A whole-artifact thread has nowhere to draw a pin, and a legacy thread
  // written before anchors existed carries no anchor kind at all. Both still
  // take their place in the creation order.
  it.each([
    ["canvas", "Whole canvas"],
    ["html", "whole page note"],
  ] as const)(
    "keep their place in the %s numbering without showing a pin",
    (artifactType, wholeArtifactQuote) => {
      const threads = [
        thread("before", 1, { anchorKind: "text", quotedText: "first note" }),
        thread("whole", 2, {
          anchorKind: "artifact",
          quotedText: "whole page note",
        }),
        thread("legacy", 3, { quotedText: "old note" }),
        thread("after", 4, { anchorKind: "text", quotedText: "last note" }),
      ];
      const pin = pageNumbers(artifactType, threads);

      renderSidebar(artifactType, threads, new Map());

      expectListed([
        openCard("first note", pin("before")),
        openCard(wholeArtifactQuote, null),
        openCard("old note", null),
        openCard("last note", pin("after")),
      ]);
    },
  );
});

describe("artifact types whose pages draw no pins", () => {
  it.each(["spec", "ticket", "story", "review", "file"] as const)(
    "show no pin on a %s thread card",
    (artifactType) => {
      const threads = [
        thread("first", 1, { anchorKind: "text", quotedText: "an opening" }),
        thread("second", 2, { quotedText: "a closing" }),
      ];

      renderSidebar(artifactType, threads, new Map());

      expectListed([openCard("an opening", null), openCard("a closing", null)]);
    },
  );
});

describe("a pinned comment card", () => {
  it("names its pin once to assistive tech, with or without a quoted snippet", () => {
    renderSidebar(
      "html",
      [
        thread("quoted", 1, {
          anchorKind: "text",
          quotedText: "Make it bolder",
        }),
        thread("bare", 2, { anchorKind: "element", elementId: "logo" }),
      ],
      new Map(),
    );

    expect(
      screen.queryByRole("button", { name: /^Pin 1,\s+Make it bolder/ }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Pin 2,\s+0 comments/ }),
    ).not.toBeNull();
    // The drawn badge is not read out a second time: it is on screen once each.
    expect(
      screen.queryAllByText(/^\d+$/).map((badge) => badge.textContent),
    ).toEqual(["1", "2"]);
  });
});
