/**
 * A pin keeps the number its ordered list gives its thread, and a resolved
 * thread picked from that list gets its pin back for as long as it is the
 * active one. A thread whose element cannot be measured or placed never gets
 * a pin, but stays present rather than vanishing. The page's geometry is the
 * only faked seam: jsdom has no layout, so the frame, the pin layer and the
 * bridge's box answers are given fixed sizes.
 *
 * What a pin click does once clicked - opening the shared comments sidebar -
 * is the caller's wiring, not this component's; that belongs with whatever
 * wires `onActivate` to the sidebar, not here.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DOMWindow } from "jsdom";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  HtmlSource,
  locatePassage,
  SEARCHED_PAGE_MAX_CHARS,
  type Passage,
} from "@traycer/html-source";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { FrameCommentPins } from "@/components/comments/frame-comment-pins";
import { locateQuote } from "@/lib/comments/frame-comment-positions";
import type { OrderedFrameThread } from "@/components/comments/use-ordered-frame-threads";
import {
  SandboxBridgeHost,
  type SandboxServedPages,
} from "@/lib/sandbox/bridge-host";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { buildArtifactDocument } from "@/lib/sandbox/artifact-serving/artifact-document";
import {
  closeComposedPages,
  loaded,
  NONCE,
  optionsFor,
  runComposedPage,
} from "@/lib/sandbox/artifact-serving/__tests__/composed-page-support";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "html-1";
const SOURCE = new HtmlSource(
  `<p data-tid="open-tid">one</p><p data-tid="resolved-tid">two</p>`,
);

vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [openThread, resolvedThread],
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

function elementThread(
  threadId: string,
  elementId: string,
  resolved: boolean,
): CommentThreadWire {
  return {
    threadId,
    resolved,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-1", anchorKind: "element", elementId },
  };
}

const openThread = elementThread("open", "open-tid", false);
const resolvedThread = elementThread("resolved", "resolved-tid", true);
// The list numbers every thread, resolved or not, so the resolved one is #2.
const ordered: readonly OrderedFrameThread[] = [
  { thread: openThread, number: 1 },
  { thread: resolvedThread, number: 2 },
];

function bridgeTo(
  pages: SandboxServedPages | null,
  nonce: string,
  post: (message: unknown) => void,
): SandboxBridgeHost {
  return new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: true,
      nonce,
      forwardedShortcuts: [],
      pages,
    },
    hostContext: {
      theme: "light",
      styles: { variables: {} },
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "desktop",
    },
    hostVersion: "9.9.9",
    post,
    events: {
      onStatus: () => undefined,
      onSize: () => undefined,
      onOpenLink: () => Promise.resolve(true),
      onShortcut: () => undefined,
      onRequestTeardown: () => undefined,
      onScrollGesture: () => undefined,
      onWheel: () => undefined,
    },
    appRequests: null,
  });
}

function createBridge(box: CanvasBox | null): SandboxBridgeHost {
  const bridge = bridgeTo(null, "n", () => undefined);
  vi.spyOn(bridge, "elementBox").mockResolvedValue(box);
  return bridge;
}

const ON_SCREEN_BOX: CanvasBox = { x: 100, y: 50, width: 40, height: 20 };

function pins(onActivate: (threadId: string) => void, box: CanvasBox | null) {
  return (
    <FrameCommentPins
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactType="html"
      ordered={ordered}
      threads={[openThread, resolvedThread]}
      source={SOURCE}
      bridge={createBridge(box)}
      frame={document.createElement("iframe")}
      locateWithoutId={() => null}
      onUnplaced={() => undefined}
      onActivate={onActivate}
    />
  );
}

function renderPins(onActivate: (threadId: string) => void): void {
  render(pins(onActivate, ON_SCREEN_BOX));
}

beforeEach(() => {
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
  // Without layout every box is zero-sized and no pin is placed.
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
});

afterEach(() => {
  cleanup();
  closeComposedPages();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("<FrameCommentPins />", () => {
  it("pins only open threads until a resolved one is picked, then keeps its list number", async () => {
    renderPins(() => undefined);

    expect(
      await screen.findByRole("button", { name: "Open comment 1" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open comment 2" })).toBeNull();

    act(() => {
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "resolved");
    });

    expect(
      await screen.findByRole("button", { name: "Open comment 2" }),
    ).toBeTruthy();

    act(() => {
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, null);
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Open comment 2" }),
      ).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Open comment 1" })).toBeTruthy();
  });

  it("reports the clicked pin's thread", async () => {
    const user = userEvent.setup();
    const onActivate = vi.fn();
    renderPins(onActivate);

    await user.click(
      await screen.findByRole("button", { name: "Open comment 1" }),
    );

    expect(onActivate).toHaveBeenCalledWith("open");
  });

  // The element exists in the source, but the page's box for it cannot become
  // a pin (nothing measured, no area, or outside the frame), so no pin is
  // mounted for it. Where it is pointed to once placed is the shared
  // sidebar's concern now, not this component's.
  it.each<[string, CanvasBox | null]>([
    ["no box at all", null],
    ["a zero-size box", { x: 100, y: 50, width: 0, height: 0 }],
    [
      "a box past the right edge of the frame",
      { x: 5000, y: 50, width: 40, height: 20 },
    ],
    ["a box above the frame", { x: 100, y: -500, width: 40, height: 20 }],
  ])("mounts no pin for a source-valid thread with %s", async (_label, box) => {
    render(pins(() => undefined, box));

    act(() => {
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "open");
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Open comment 1" }),
      ).toBeNull();
    });
  });

  it("drops a pin once its element's box stops measuring, without placing a stale one", async () => {
    const { rerender } = render(pins(() => undefined, ON_SCREEN_BOX));
    await screen.findByRole("button", { name: "Open comment 1" });

    // The page now reports the element as gone; the next measurement cycle
    // drops the pin instead of leaving it at its last known position.
    rerender(pins(() => undefined, null));
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Open comment 1" }),
      ).toBeNull();
    });
  });

  it("does not call a comment unplaced for a page that gave way before answering", async () => {
    vi.useFakeTimers();
    const questions: Array<{ readonly id: unknown }> = [];
    const bridge = bridgeTo(
      {
        treePath: "site",
        onNavigate: () => undefined,
        onPageMissing: () => undefined,
        onPageUnreachable: () => undefined,
      },
      "n",
      (message) => {
        if (
          typeof message === "object" &&
          message !== null &&
          "method" in message &&
          message.method === "traycer/canvas/element-box" &&
          "id" in message
        )
          questions.push({ id: message.id });
      },
    );
    const openPage = (): void => {
      bridge.frameLoaded();
      bridge.receive({
        jsonrpc: "2.0",
        method: "traycer/notifications/document-ready",
        params: { nonce: "n", height: 100 },
      });
    };
    /** The page's answer to the newest box question. */
    const answer = (box: CanvasBox | null) =>
      act(async () => {
        bridge.receive({
          jsonrpc: "2.0",
          id: questions.at(-1)?.id,
          result: { box, nonce: "n" },
        });
        await vi.advanceTimersByTimeAsync(0);
      });
    const onUnplaced = vi.fn<(threadIds: readonly string[]) => void>();
    openPage();
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="html"
        ordered={ordered}
        threads={[openThread]}
        source={SOURCE}
        bridge={bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => null}
        onUnplaced={onUnplaced}
        onActivate={() => undefined}
      />,
    );
    expect(questions).toHaveLength(1);

    // The next page is ready before the old one's question has settled.
    await act(async () => {
      openPage();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(bridge.status).toBe("ready");
    expect(onUnplaced).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(questions).toHaveLength(2);
    await answer(null);
    expect(onUnplaced.mock.calls).toEqual([[["open"]]]);
    bridge.dispose();
  });

  it("does not call a comment unplaced while its canvas page takes long to reload", async () => {
    vi.useFakeTimers();
    let unloading = false;
    const unanswered = vi.fn();
    const bridge = bridgeTo(null, "n", (message) => {
      if (
        typeof message !== "object" ||
        message === null ||
        !("method" in message) ||
        !("id" in message)
      )
        return;
      // The page takes the new query, then hears nothing more until it is back.
      if (unloading && message.method !== "traycer/canvas/navigate") {
        if (message.method === "traycer/canvas/element-box") unanswered();
        return;
      }
      bridge.receive({
        jsonrpc: "2.0",
        id: message.id,
        result: { box: null, nonce: "n" },
      });
    });
    const openPage = (query: string): void => {
      unloading = false;
      bridge.frameLoaded();
      bridge.receive({
        jsonrpc: "2.0",
        method: "traycer/notifications/document-ready",
        params: { nonce: "n", height: 100, url: `https://board.test/${query}` },
      });
    };
    const onUnplaced = vi.fn<(threadIds: readonly string[]) => void>();
    openPage("");
    unloading = true;
    await expect(
      bridge.navigateCanvas({ search: "?state=2", hash: "" }),
    ).resolves.toBe(true);
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="canvas"
        ordered={ordered}
        threads={[openThread]}
        source={SOURCE}
        bridge={bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => null}
        onUnplaced={onUnplaced}
        onActivate={() => undefined}
      />,
    );

    // Past the time limit of the first question, so a second one is out.
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    expect(unanswered).toHaveBeenCalledTimes(2);
    expect(bridge.status).toBe("ready");
    expect(onUnplaced).not.toHaveBeenCalled();

    await act(async () => {
      openPage("?state=2");
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onUnplaced).toHaveBeenCalledWith(["open"]);
    bridge.dispose();
  });

  it("does not call a comment unplaced while its frame is hidden without a layout", async () => {
    vi.useFakeTimers();
    const width = vi
      .spyOn(Element.prototype, "clientWidth", "get")
      .mockReturnValue(0);
    const bridge = createBridge(null);
    const measured = vi.spyOn(bridge, "elementBox").mockResolvedValue(null);
    bridge.frameLoaded();
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 100 },
    });
    expect(bridge.status).toBe("ready");
    const onUnplaced = vi.fn<(threadIds: readonly string[]) => void>();
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="html"
        ordered={ordered}
        threads={[openThread]}
        source={SOURCE}
        bridge={bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => null}
        onUnplaced={onUnplaced}
        onActivate={() => undefined}
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(measured).toHaveBeenCalled();
    expect(onUnplaced).not.toHaveBeenCalled();

    width.mockReturnValue(800);
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(onUnplaced).toHaveBeenCalledWith(["open"]);
    bridge.dispose();
  });

  // A page says when the sight of one element changes, which moves nothing.
  it("does not measure again at its page's word of a change of sight", async () => {
    vi.useFakeTimers();
    const bridge = createBridge(ON_SCREEN_BOX);
    const measured = vi
      .spyOn(bridge, "elementBox")
      .mockResolvedValue(ON_SCREEN_BOX);
    bridge.frameLoaded();
    bridge.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: "n", height: 100 },
    });
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="html"
        ordered={ordered}
        threads={[openThread]}
        source={SOURCE}
        bridge={bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => null}
        onUnplaced={() => undefined}
        onActivate={() => undefined}
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const before = measured.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    const heard: string[] = [];
    bridge.onPageActivity(({ kind }) => heard.push(kind));

    await act(async () => {
      bridge.receive({
        jsonrpc: "2.0",
        method: "traycer/canvas/sight",
        params: { nonce: "n" },
      });
      // Past the frame the report is told in, and short of the next poll.
      await vi.advanceTimersByTimeAsync(20);
    });

    expect(heard).toEqual(["sight"]);
    expect(measured).toHaveBeenCalledTimes(before);
    bridge.dispose();
  });

  // Pins step down only from a pin already on their spot: threads on two
  // different elements keep their own corners.
  it("leaves pins on different elements where their elements are", async () => {
    const bridge = createBridge(ON_SCREEN_BOX);
    const boxByTid = new Map<string, CanvasBox>([
      ["open-tid", ON_SCREEN_BOX],
      ["resolved-tid", { x: 300, y: 200, width: 40, height: 20 }],
    ]);
    vi.spyOn(bridge, "elementBox").mockImplementation((locator) =>
      Promise.resolve(
        "tid" in locator ? (boxByTid.get(locator.tid) ?? null) : null,
      ),
    );
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="html"
        ordered={ordered}
        threads={[openThread, resolvedThread]}
        source={SOURCE}
        bridge={bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => null}
        onUnplaced={() => undefined}
        onActivate={() => undefined}
      />,
    );
    act(() => {
      useCommentThreadsStore.getState().setActiveThread(EPIC_ID, "resolved");
    });

    const first = await screen.findByRole("button", { name: "Open comment 1" });
    const second = await screen.findByRole("button", {
      name: "Open comment 2",
    });

    expect(first.style.top).toBe("calc(50px + 0rem)");
    expect(second.style.top).toBe("calc(200px + 0rem)");
  });
});

interface LivePage {
  readonly window: DOMWindow;
  readonly bridge: SandboxBridgeHost;
  /** The canvas questions the app asked the page, by name, in order. */
  readonly asked: readonly string[];
  /** Each of those questions as it was sent. */
  readonly sent: readonly string[];
  /** The text of each range the page measured. */
  readonly measured: readonly string[];
}

/**
 * A commentable page's real script, answering a real bridge. jsdom has no
 * layout, so a box is made of what is measured: it starts at the place of its
 * text in the page's text and is as wide as it, which puts a pin's left edge
 * at the number of characters before the end of what was measured.
 */
function livePage(markup: string): LivePage {
  const page = runComposedPage(
    buildArtifactDocument(markup, {
      ...optionsFor(true),
      canvasLinks: "native",
    }),
  );
  const { window } = page;
  const boxAt = (range: Range): DOMRect => {
    const before = window.document.createRange();
    before.setStart(window.document.body, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return new DOMRect(
      before.toString().length,
      10,
      range.toString().length,
      10,
    );
  };
  const measured: string[] = [];
  Object.defineProperty(window.Range.prototype, "getBoundingClientRect", {
    value(this: Range) {
      measured.push(this.toString());
      return boxAt(this);
    },
  });
  Object.defineProperty(window.Element.prototype, "getBoundingClientRect", {
    value(this: Element) {
      const range = window.document.createRange();
      range.selectNodeContents(this);
      return boxAt(range);
    },
  });
  const asked: string[] = [];
  const sent: string[] = [];
  const bridge = bridgeTo(null, NONCE, (message) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "method" in message &&
      typeof message.method === "string" &&
      message.method.startsWith("traycer/canvas/")
    ) {
      asked.push(message.method.slice("traycer/canvas/".length));
      sent.push(JSON.stringify(message));
    }
    page.deliver(message);
  });
  window.postMessage = (message: unknown) => bridge.receive(message);
  bridge.frameLoaded();
  loaded(page);
  return { window, bridge, asked, sent, measured };
}

// The words beside it are the file's own, as far as a comment keeps them.
const PRICE: Passage = {
  quote: "$10",
  before: "Plans start at ",
  after: " a month Cancel any time",
};
const PRICE_PAGE = "<p>Plans start at $10 a month</p><p>Cancel any time</p>";
/** A page with a last line too far from the price to be among its words. */
const LONG_PAGE = `<p>Plans start at $10 a month</p><p>${"Cancel any time you like. ".repeat(4)}</p><footer>Updated today</footer>`;

function quoteThread(threadId: string, passage: Passage): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [],
    data: {
      createdByUserId: "user-1",
      anchorKind: "artifact",
      artboard: "index.html",
      quotedText: passage.quote,
      before: passage.before,
      after: passage.after,
    },
  };
}

interface ShownPins {
  readonly page: LivePage;
  readonly onUnplaced: Mock<(threadIds: readonly string[]) => void>;
}

/** Each thread is placed as the app places it: by its words in the file. */
function showPins(
  markup: string,
  threads: readonly CommentThreadWire[],
): ShownPins {
  const page = livePage(markup);
  const source = new HtmlSource(markup);
  const onUnplaced = vi.fn<(threadIds: readonly string[]) => void>();
  render(
    <FrameCommentPins
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactType="html"
      ordered={threads.map((thread, index) => ({ thread, number: index + 1 }))}
      threads={threads}
      source={source}
      bridge={page.bridge}
      frame={document.createElement("iframe")}
      locateWithoutId={(threadId) => {
        const thread = threads.find(
          (candidate) => candidate.threadId === threadId,
        );
        const found = thread === undefined ? null : locateQuote(source, thread);
        return found === null
          ? null
          : { kind: "passage", passage: found.place };
      }}
      onUnplaced={onUnplaced}
      onActivate={() => undefined}
    />,
  );
  return { page, onUnplaced };
}

const showPrice = (markup: string): ShownPins =>
  showPins(markup, [quoteThread("price", PRICE)]);

const pinButton = () =>
  screen.queryByRole("button", { name: "Open comment 1" });

/** Where the pin stands across: the end of what was measured. */
const pinLeft = (): string =>
  screen.getByRole("button", { name: "Open comment 1" }).style.left;

/**
 * Takes the pins to their next reading and its answers. The page's observer of
 * its own text runs in a microtask, so it is let run before that reading.
 */
async function nextReading(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(250);
  });
}

const endOf = (page: LivePage, text: string): string => {
  const all = page.window.document.body.textContent;
  return `${all.lastIndexOf(text) + text.length}px`;
};

/** The first element of the page with this tag. */
function first(page: LivePage, tag: string): Element {
  const element = page.window.document.querySelector(tag);
  if (element === null) throw new Error(`the page has no ${tag}`);
  return element;
}

describe("<FrameCommentPins /> on a quote, asking the page's own script", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("measures exactly the quoted words, with an inline tag inside them", async () => {
    const { page } = showPrice(
      "<p>Plans start at <b>$</b>10 a month</p><p>Cancel any time</p>",
    );

    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "$10"));
    expect(new Set(page.measured)).toEqual(new Set(["$10"]));
  });

  it("has no pin once a script puts text before the second of two equal prices", async () => {
    const { page, onUnplaced } = showPins("<p>Basic $10. Teams $10.</p>", [
      quoteThread("price", {
        quote: "$10",
        before: "Basic $10. Teams ",
        after: ".",
      }),
    ]);
    await nextReading();
    expect(pinLeft()).toBe(endOf(page, "$10"));

    first(page, "p").prepend("SALE! ");
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("stays pinned while the page changes away from the quote and its words", async () => {
    const { page } = showPrice(LONG_PAGE);
    await nextReading();

    first(page, "footer").textContent = "Updated just now";
    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "$10"));
  });

  it("has no pin once the quoted word runs into the one before it", async () => {
    const onLine = {
      quote: "line",
      before: "Everyone is on ",
      after: " today.",
    };
    const { page, onUnplaced } = showPins("<p>Everyone is on line today.</p>", [
      quoteThread("price", onLine),
    ]);
    await nextReading();
    expect(pinLeft()).toBe(endOf(page, "line"));

    first(page, "p").textContent = "Everyone is online today.";
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("has no pin once the quoted text is replaced where it stood", async () => {
    const { page, onUnplaced } = showPrice(PRICE_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    first(page, "p").textContent = "Plans start at $99 a month";

    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  // The copy stands between the quote's paragraph and the words that follow.
  it("has no pin once a script copies its paragraph in before the words that follow", async () => {
    const { page, onUnplaced } = showPrice(PRICE_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    // Written as a script would add it, so it has no position of the file's.
    first(page, "p").insertAdjacentHTML(
      "afterend",
      "<p>Plans start at $10 a month</p>",
    );
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("follows the page's text both ways after the pin was measured", async () => {
    const { page } = showPrice(PRICE_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    first(page, "p").textContent = "Plans are free";
    await nextReading();
    expect(pinButton()).toBeNull();

    first(page, "p").textContent = "Plans start at $10 a month";
    await nextReading();
    expect(pinLeft()).toBe(endOf(page, "$10"));
  });

  it("has no pin once a script copies the quoted element beside itself", async () => {
    const { page, onUnplaced } = showPrice(
      '<p><span style="display:block">Plans start at $10</span> a month</p><p>Cancel any time</p>',
    );
    await nextReading();
    expect(pinButton()).not.toBeNull();

    const quoted = first(page, "span");
    quoted.after(quoted.cloneNode(true));
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  const TWO_PRICES = `<p>Plans start at $10 a month</p><p>${"Cancel any time you like. ".repeat(4)}</p><footer>Setup is $10</footer>`;

  /** Puts a copy of the quoted paragraph and takes the other price away. */
  const copyPrice = (page: LivePage, copy: (quoted: Element) => void): void => {
    copy(first(page, "p"));
    first(page, "footer").textContent = "Trial is now free";
  };
  const showFirstPrice = (): ShownPins =>
    showPins(TWO_PRICES, [
      quoteThread("price", {
        quote: "$10",
        before: "Plans start at ",
        after: " a month Cancel any time you like.",
      }),
    ]);

  it("has no pin once a script copies the quoted paragraph with its position", async () => {
    const { page, onUnplaced } = showFirstPrice();
    await nextReading();
    expect(pinButton()).not.toBeNull();

    copyPrice(page, (quoted) => quoted.after(quoted.cloneNode(true)));
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  // The paragraph has all the words beside the quote in itself, so its copy is
  // like it in everything.
  it("has no pin once two elements have the quoted one's position", async () => {
    const { page, onUnplaced } = showPrice(
      `<p>${"Every plan has all of this. ".repeat(4)}Plans start at $10 a month ${"Cancel any time you like. ".repeat(4)}</p>`,
    );
    await nextReading();
    expect(pinButton()).not.toBeNull();

    const quoted = first(page, "p");
    quoted.before(quoted.cloneNode(true));
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("stays on the original when a copy without positions comes before it", async () => {
    const { page } = showFirstPrice();
    await nextReading();
    expect(pinButton()).not.toBeNull();

    copyPrice(page, (quoted) => {
      const copy = page.window.document.createElement("p");
      copy.textContent = quoted.textContent;
      quoted.before(copy);
    });
    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "$10"));
  });

  it("has no pin once a script swaps the names of two items with one price", async () => {
    const { page, onUnplaced } = showPins(
      "<ul><li>Basic <b>$10</b></li><li>Teams <b>$10</b></li></ul>",
      [
        quoteThread("price", {
          quote: "$10",
          before: "Basic $10 Teams ",
          after: "",
        }),
      ],
    );
    await nextReading();
    expect(pinLeft()).toBe(endOf(page, "$10"));

    const [basic, teams] = page.window.document.querySelectorAll("li");
    basic.childNodes[0].textContent = "Teams ";
    teams.childNodes[0].textContent = "Basic ";
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it.each([
    {
      what: "replaced by its own clone",
      change: (page: LivePage) => {
        const quoted = first(page, "p");
        quoted.replaceWith(quoted.cloneNode(true));
      },
    },
    {
      what: "moved together with the words beside it",
      change: (page: LivePage) => {
        const [price, words] = page.window.document.querySelectorAll("p");
        first(page, "footer").after(price, words);
      },
    },
  ])("keeps its pin when the paragraph is $what", async ({ change }) => {
    const { page } = showPrice(LONG_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    change(page);
    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "$10"));
  });

  it.each([
    {
      what: "moved alone to the end",
      change: (page: LivePage) => {
        first(page, "footer").after(first(page, "p"));
      },
    },
    {
      what: "stripped of its position",
      change: (page: LivePage) => {
        first(page, "p").removeAttribute("data-traycer-pos");
      },
    },
  ])("has no pin once the paragraph is $what", async ({ change }) => {
    const { page, onUnplaced } = showPrice(LONG_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    change(page);
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("has no pin once text is added at the end of the quoted element", async () => {
    const { page, onUnplaced } = showPins("<p>Plans start at $10</p>", [
      quoteThread("price", {
        quote: "$10",
        before: "Plans start at ",
        after: "",
      }),
    ]);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    // "$100" now, with every word the file has still where it was.
    first(page, "p").append("0");
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  // The page still says "Plans start at $10 a month", in other elements.
  it.each(["$10", "start"])(
    "has no pin on %s once its element is shorter and the rest stands after it",
    async (quote) => {
      const { page, onUnplaced } = showPins(
        "<p><b>Plans start at $10</b> a month</p>",
        [
          quoteThread("price", {
            quote,
            before: quote === "start" ? "Plans " : "Plans start at ",
            after: quote === "start" ? " at $10 a month" : " a month",
          }),
        ],
      );
      await nextReading();
      expect(pinLeft()).toBe(endOf(page, quote));

      first(page, "b").textContent = "Plans start";
      first(page, "b").after(" at $10");
      await nextReading();

      expect(pinButton()).toBeNull();
      expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
    },
  );

  it.each([
    {
      what: "a line break in its element is gone",
      markup: "<p>Everyone is on<br>line today.</p>",
      passage: { quote: "line", before: "Everyone is on ", after: " today." },
      change: (page: LivePage) => {
        first(page, "br").remove();
      },
    },
    {
      what: "a line break among the words beside it is gone",
      markup: "<p>Everyone is on<br>line <b>today</b></p>",
      passage: { quote: "today", before: "Everyone is on line ", after: "" },
      change: (page: LivePage) => {
        first(page, "br").remove();
      },
    },
    {
      what: "a digit stands right after its element, the page's last text",
      markup: "<p>Plans start at <b>$10</b></p>",
      passage: { quote: "$10", before: "Plans start at ", after: "" },
      change: (page: LivePage) => {
        first(page, "b").after("0");
      },
    },
    {
      what: "letters stand right before its element, the page's first text",
      markup: "<p><b>$10</b> a month</p>",
      passage: { quote: "$10", before: "", after: " a month" },
      change: (page: LivePage) => {
        first(page, "b").before("US");
      },
    },
  ])("has no pin once $what", async ({ markup, passage, change }) => {
    const { page, onUnplaced } = showPins(markup, [
      quoteThread("price", passage),
    ]);
    await nextReading();
    expect(pinLeft()).toBe(endOf(page, passage.quote));

    change(page);
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("stays pinned when a script splits texts and leaves empty ones between", async () => {
    const { page } = showPrice(PRICE_PAGE);
    await nextReading();
    expect(pinButton()).not.toBeNull();

    const text = first(page, "p").firstChild;
    if (!(text instanceof page.window.Text)) throw new Error("no text");
    text.splitText("Plans start at $1".length);
    first(page, "p").append("");
    first(page, "p").after("");
    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "$10"));
  });

  it.each([
    {
      where: "between them",
      change: (page: LivePage) => {
        first(page, "p").after("Soon: ");
      },
    },
    {
      where: "in one of them",
      change: (page: LivePage) => {
        first(page, "p").textContent = "Ship the new plan";
      },
    },
  ])(
    "pins a quote across two paragraphs until a script changes text $where",
    async ({ change }) => {
      const { page, onUnplaced } = showPins(
        "<p>Ship the new flow</p><p>before Friday</p>",
        [
          quoteThread("price", {
            quote: "flow before",
            before: "Ship the new ",
            after: " Friday",
          }),
        ],
      );
      await nextReading();
      expect(pinLeft()).toBe(endOf(page, "before"));

      change(page);
      await nextReading();

      expect(pinButton()).toBeNull();
      expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
    },
  );

  it("has no pin once the text before the quote is too long to search", async () => {
    const { page, onUnplaced } = showPrice(
      `<header>Updated today</header><p>${"Read this before you buy. ".repeat(4)}</p>${PRICE_PAGE}`,
    );
    await nextReading();
    expect(pinButton()).not.toBeNull();

    // Too far from the price to be among its words.
    first(page, "header").textContent = "x".repeat(SEARCHED_PAGE_MAX_CHARS);
    await nextReading();

    expect(pinButton()).toBeNull();
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("reads the page's text once for many comments and many readings", async () => {
    const threads = [
      quoteThread("price", PRICE),
      quoteThread("cancel", {
        quote: "Cancel",
        before: "a month ",
        after: " any time",
      }),
      quoteThread("time", { quote: "time", before: "any ", after: "" }),
    ];
    let reads = 0;
    const { page } = showPins(PRICE_PAGE, threads);
    const data = Object.getOwnPropertyDescriptor(
      page.window.CharacterData.prototype,
      "data",
    );
    Object.defineProperty(page.window.CharacterData.prototype, "data", {
      configurable: true,
      get(this: CharacterData): string {
        reads += 1;
        return String(data?.get?.call(this));
      },
      set(this: CharacterData, value: string) {
        data?.set?.call(this, value);
      },
    });
    const questions = () =>
      page.asked.filter((name) => name === "passage-box").length;

    await nextReading();
    const asked = questions();
    expect(asked).toBeGreaterThanOrEqual(3);
    const read = reads;

    await nextReading();
    await nextReading();
    await nextReading();

    expect(questions()).toBe(asked + 9);
    expect(reads).toBe(read);
  });

  it("asks for many quotes across paragraphs without sending the page's text", async () => {
    const numbers = Array.from({ length: 32 }, (_, index) => index);
    const steps = numbers.map(
      (step) => `<p>Ship the new flow ${step}</p><p>before Friday ${step}</p>`,
    );
    const { page, onUnplaced } = showPins(
      `${steps.join("")}<p>${"Nothing to ship here. ".repeat(20_000)}</p>`,
      numbers.map((step) =>
        quoteThread(`flow-${step}`, {
          quote: `flow ${step} before`,
          before: "Ship the new ",
          after: ` Friday ${step}`,
        }),
      ),
    );

    await nextReading();

    expect(new Set(page.measured)).toEqual(
      new Set(numbers.map((step) => `flow ${step}before`)),
    );
    expect(onUnplaced).toHaveBeenLastCalledWith([]);
    const longest = Math.max(...page.sent.map((question) => question.length));
    expect(longest).toBeLessThan(400);
  });

  it("still measures an app's comment by its element", async () => {
    const markup = `<p data-tid="open-tid">one</p>${PRICE_PAGE}`;
    const page = livePage(markup);
    const located = locatePassage(new HtmlSource(markup), PRICE);
    if (located === null) throw new Error("the file has no price");
    render(
      <FrameCommentPins
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactType="html"
        ordered={ordered}
        threads={[openThread]}
        source={SOURCE}
        bridge={page.bridge}
        frame={document.createElement("iframe")}
        locateWithoutId={() => ({
          kind: "passage",
          passage: located.place,
        })}
        onUnplaced={() => undefined}
        onActivate={() => undefined}
      />,
    );

    await nextReading();

    expect(pinLeft()).toBe(endOf(page, "one"));
    expect(page.asked).toContain("element-box");
    expect(page.asked).not.toContain("passage-box");
  });
});
