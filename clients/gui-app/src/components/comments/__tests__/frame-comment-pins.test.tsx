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
  SEARCHED_PAGE_MAX_CHARS,
  type Passage,
} from "@traycer/html-source";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import {
  FrameCommentPins,
  type PlaceWithoutId,
} from "@/components/comments/frame-comment-pins";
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
  const bridge = bridgeTo(null, NONCE, (message) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "method" in message &&
      typeof message.method === "string" &&
      message.method.startsWith("traycer/canvas/")
    )
      asked.push(message.method.slice("traycer/canvas/".length));
    page.deliver(message);
  });
  window.postMessage = (message: unknown) => bridge.receive(message);
  bridge.frameLoaded();
  loaded(page);
  return { window, bridge, asked, measured };
}

const PRICE: Passage = {
  quote: "$10",
  before: "Plans start at ",
  after: " a month",
};
const PRICE_PAGE = "<p>Plans start at $10 a month</p><p>Cancel any time</p>";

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

function placeFor(passage: Passage): PlaceWithoutId {
  return { kind: "passage", passage };
}

interface ShownPins {
  readonly page: LivePage;
  readonly onUnplaced: Mock<(threadIds: readonly string[]) => void>;
}

function showPins(
  markup: string,
  threads: readonly CommentThreadWire[],
  passageOf: (threadId: string) => Passage,
): ShownPins {
  const page = livePage(markup);
  const onUnplaced = vi.fn<(threadIds: readonly string[]) => void>();
  render(
    <FrameCommentPins
      epicId={EPIC_ID}
      artifactId={ARTIFACT_ID}
      artifactType="html"
      ordered={threads.map((thread, index) => ({ thread, number: index + 1 }))}
      threads={threads}
      source={new HtmlSource(markup)}
      bridge={page.bridge}
      frame={document.createElement("iframe")}
      locateWithoutId={(threadId) => placeFor(passageOf(threadId))}
      onUnplaced={onUnplaced}
      onActivate={() => undefined}
    />,
  );
  return { page, onUnplaced };
}

const showPrice = (markup: string): ShownPins =>
  showPins(markup, [quoteThread("price", PRICE)], () => PRICE);

const pinButton = () =>
  screen.queryByRole("button", { name: "Open comment 1" });

/** Where the pin stands across: the end of what was measured. */
async function pinLeft(): Promise<string> {
  const pin = await screen.findByRole("button", { name: "Open comment 1" });
  return pin.style.left;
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
  it("measures exactly the quoted words, with an inline tag inside them", async () => {
    const { page } = showPrice(
      "<p>Plans start at <b>$</b>10 a month</p><p>Cancel any time</p>",
    );

    expect(await pinLeft()).toBe(endOf(page, "$10"));
    expect(new Set(page.measured)).toEqual(new Set(["$10"]));
  });

  it("stays on its quote when a script puts the same price before it", async () => {
    const { page } = showPrice(PRICE_PAGE);
    await pinLeft();

    first(page, "p").prepend("Add-ons are $10 once. ");

    await waitFor(() => {
      expect(pinButton()?.style.left).toBe(endOf(page, "$10"));
    });
  });

  it("has no pin once the quoted text is replaced where it stood", async () => {
    const { page, onUnplaced } = showPrice(PRICE_PAGE);
    await pinLeft();

    first(page, "p").textContent = "Plans start at $99 a month";

    await waitFor(() => {
      expect(pinButton()).toBeNull();
    });
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("has no pin once the page has the whole passage twice", async () => {
    const { page, onUnplaced } = showPrice(PRICE_PAGE);
    await pinLeft();

    // Written as a script would add it, so it has no position of the file's.
    first(page, "p").insertAdjacentHTML(
      "afterend",
      "<p>Plans start at $10 a month</p>",
    );

    await waitFor(() => {
      expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
    });
    expect(pinButton()).toBeNull();
  });

  it("follows the page's text both ways after the pin was measured", async () => {
    const { page } = showPrice(PRICE_PAGE);
    await pinLeft();

    first(page, "p").textContent = "Plans are free";
    await waitFor(() => {
      expect(pinButton()).toBeNull();
    });

    first(page, "p").textContent = "New! Plans start at $10 a month";
    expect(await pinLeft()).toBe(endOf(page, "$10"));
  });

  it("has no pin once the page's text is too long to search", async () => {
    const { page, onUnplaced } = showPrice(PRICE_PAGE);
    await pinLeft();

    first(page, "p + p").textContent = "x".repeat(SEARCHED_PAGE_MAX_CHARS);

    await waitFor(() => {
      expect(pinButton()).toBeNull();
    });
    expect(onUnplaced).toHaveBeenLastCalledWith(["price"]);
  });

  it("reads the page once for many comments and many readings", async () => {
    const passages = new Map<string, Passage>([
      ["price", PRICE],
      ["cancel", { quote: "Cancel", before: "a month", after: " any time" }],
      ["gone", { quote: "Refunds", before: "", after: "" }],
    ]);
    const threads = [
      quoteThread("price", PRICE),
      quoteThread("cancel", { quote: "Cancel", before: "", after: "" }),
      quoteThread("gone", { quote: "Plans", before: "", after: "" }),
    ];
    let reads = 0;
    const { page } = showPins(PRICE_PAGE, threads, (threadId) => {
      const passage = passages.get(threadId);
      if (passage === undefined) throw new Error(`no passage: ${threadId}`);
      return passage;
    });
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

    await waitFor(() => {
      expect(questions()).toBeGreaterThanOrEqual(3);
    });
    const afterOneReading = reads;
    // Readings come on a timer, so three of them outlast the usual wait.
    await waitFor(
      () => {
        expect(questions()).toBeGreaterThanOrEqual(9);
      },
      { timeout: 5_000 },
    );

    // Each of the page's two text nodes, once.
    expect(afterOneReading).toBe(2);
    expect(reads).toBe(2);
  });

  it("still measures an app's comment by its element", async () => {
    const page = livePage(
      `<p data-tid="open-tid">one</p><p>Plans start at $10 a month</p>`,
    );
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
        locateWithoutId={() => placeFor(PRICE)}
        onUnplaced={() => undefined}
        onActivate={() => undefined}
      />,
    );

    expect(await pinLeft()).toBe(endOf(page, "one"));
    expect(page.asked).toContain("element-box");
    expect(page.asked).not.toContain("passage-box");
  });
});
