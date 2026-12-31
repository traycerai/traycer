import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { removeUrlCanParse } from "@/__tests__/remove-url-can-parse";
import type { DrawnElement } from "../draw-element";
import {
  LOAD_TIMEOUT_MS,
  MAX_INBOUND_MESSAGE_BYTES,
  PING_TIMEOUT_MS,
  SandboxBridgeHost,
  type SandboxArtifactLink,
  type SandboxHostContext,
  type SandboxServedPages,
  type SandboxShortcutPress,
} from "../bridge-host";
import {
  CANVAS_PICTURE,
  type CanvasElement,
  type CanvasPageActivity,
  type CanvasPageError,
  type CanvasPick,
  type CanvasTextSelection,
} from "../canvas-bridge";

const NONCE = "canvas-nonce";

const HOST_CONTEXT: SandboxHostContext = {
  theme: "light",
  styles: { variables: {} },
  displayMode: "inline",
  availableDisplayModes: ["inline"],
  platform: "desktop",
};

type Sent = Readonly<Record<string, unknown>>;

function isSent(value: unknown): value is Sent {
  return typeof value === "object" && value !== null;
}

const BOX = { x: 4, y: 5, width: 60, height: 20 };

const PARAGRAPH: CanvasElement = {
  marker: 7,
  tid: null,
  tagName: "p",
  selector: "p",
  elementId: null,
  classNames: [],
  textPreview: "hi",
  ariaRole: null,
  accessibleName: null,
  box: BOX,
  computedStyles: [],
  node: "1",
  generated: false,
};

/** What a send holds of the paragraph. */
const PICK: CanvasPick = { node: "1", inFile: { marker: 7 }, tagName: "p" };

function element(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...PARAGRAPH, ...overrides };
}

interface Harness {
  readonly host: SandboxBridgeHost;
  readonly sent: Sent[];
  readonly onTextSelection: Mock<
    (selection: CanvasTextSelection | null) => void
  >;
  readonly onPageError: Mock<(error: CanvasPageError) => void>;
  readonly onRelativeLink: Mock<(href: string) => void>;
  readonly onArtifactLink: Mock<
    (link: SandboxArtifactLink, documentSignal: AbortSignal) => void
  >;
  readonly onDoubleClick: Mock<(element: CanvasElement) => void>;
  readonly onShortcut: Mock<(press: SandboxShortcutPress) => void>;
  /** The newest request posted with this method. */
  readonly requestOf: (method: string) => Sent;
}

const hosts: SandboxBridgeHost[] = [];

/** A folder of pages: canvas with these is a commentable html page, not a board. */
const COMMENTABLE_PAGES: SandboxServedPages = {
  treePath: "site",
  onNavigate: () => undefined,
  onPageMissing: () => undefined,
  onPageUnreachable: () => undefined,
};

function createHarness(options: {
  readonly canvas: boolean;
  readonly ready: boolean;
  /** Omitted, the document is one page: a board when `canvas` is set. */
  readonly pages?: SandboxServedPages | null;
}): Harness {
  const sent: Sent[] = [];
  const onTextSelection =
    vi.fn<(selection: CanvasTextSelection | null) => void>();
  const onPageError = vi.fn<(error: CanvasPageError) => void>();
  const onRelativeLink = vi.fn<(href: string) => void>();
  const onArtifactLink =
    vi.fn<(link: SandboxArtifactLink, documentSignal: AbortSignal) => void>();
  const onDoubleClick = vi.fn<(element: CanvasElement) => void>();
  const onShortcut = vi.fn<(press: SandboxShortcutPress) => void>();
  const host = new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: options.canvas,
      nonce: NONCE,
      forwardedShortcuts: [],
      pages: options.pages ?? null,
    },
    hostContext: HOST_CONTEXT,
    hostVersion: "9.9.9",
    post: (message) => {
      if (isSent(message)) sent.push(message);
    },
    events: {
      onStatus: () => undefined,
      onSize: () => undefined,
      onOpenLink: () => Promise.resolve(true),
      onShortcut,
      onRequestTeardown: () => undefined,
      onScrollGesture: () => undefined,
      onWheel: () => undefined,
      onTextSelection,
      onPageError,
      onRelativeLink,
      onArtifactLink,
      onDoubleClick,
    },
    appRequests: null,
  });
  hosts.push(host);
  if (options.ready) {
    host.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: NONCE, height: 120 },
    });
  }
  return {
    host,
    sent,
    onTextSelection,
    onPageError,
    onRelativeLink,
    onArtifactLink,
    onDoubleClick,
    onShortcut,
    requestOf: (method) => {
      const found = sent.filter((message) => message.method === method).at(-1);
      if (found === undefined)
        throw new Error(`no ${method} request was posted`);
      return found;
    },
  };
}

function notification(method: string, params: unknown): Sent {
  return { jsonrpc: "2.0", method, params };
}

function respond(request: Sent, result: unknown): Sent {
  return { jsonrpc: "2.0", id: request.id, result };
}

function canvasRequests(harness: Harness): Sent[] {
  return harness.sent.filter(
    (message) =>
      typeof message.method === "string" &&
      message.method.startsWith("traycer/canvas/"),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose();
  vi.useRealTimers();
});

describe("canvas requests", () => {
  it("posts a hit-test carrying the nonce and resolves the parsed element", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.hitTest({ x: 10, y: 20 });

    const request = harness.requestOf("traycer/canvas/hit-test");
    expect(request).toMatchObject({
      jsonrpc: "2.0",
      method: "traycer/canvas/hit-test",
      params: { x: 10, y: 20, nonce: NONCE },
    });
    harness.host.receive(
      respond(request, { element: element({}), nonce: NONCE }),
    );

    const resolved: CanvasElement | null = await answer;
    expect(resolved).toMatchObject({ marker: 7, tagName: "p", box: BOX });
  });

  it("resolves null for a hit-test that landed on nothing", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.hitTest({ x: 1, y: 1 });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/hit-test"), {
        element: null,
        nonce: NONCE,
      }),
    );
    await expect(answer).resolves.toBeNull();
  });

  it("resolves null for an element that breaks the parser's limits", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.hitTest({ x: 1, y: 1 });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/hit-test"), {
        element: element({ selector: "s".repeat(1001) }),
        nonce: NONCE,
      }),
    );
    await expect(answer).resolves.toBeNull();
  });

  it.each([
    ["NaN x", { x: Number.NaN, y: 0 }],
    ["Infinity y", { x: 0, y: Number.POSITIVE_INFINITY }],
  ])(
    "refuses a hit-test with %s without posting anything",
    async (_label, point) => {
      const harness = createHarness({ canvas: true, ready: true });
      await expect(harness.host.hitTest(point)).resolves.toBeNull();
      expect(canvasRequests(harness)).toEqual([]);
    },
  );

  it("asks for an element box by marker and by tid", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const byMarker = harness.host.elementBox({ marker: 42 });
    const markerRequest = harness.requestOf("traycer/canvas/element-box");
    expect(markerRequest.params).toEqual({ marker: 42, nonce: NONCE });
    harness.host.receive(respond(markerRequest, { box: BOX, nonce: NONCE }));
    await expect(byMarker).resolves.toEqual(BOX);

    const byTid = harness.host.elementBox({ tid: "hero" });
    const tidRequest = harness.requestOf("traycer/canvas/element-box");
    expect(tidRequest.params).toEqual({ tid: "hero", nonce: NONCE });
    harness.host.receive(respond(tidRequest, { box: null, nonce: NONCE }));
    await expect(byTid).resolves.toBeNull();
  });

  it("asks the page to reveal an element and resolves with whether it found one", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const found = harness.host.revealElement({ tid: "hero" });
    const foundRequest = harness.requestOf("traycer/canvas/reveal-element");
    expect(foundRequest.params).toEqual({ tid: "hero", nonce: NONCE });
    harness.host.receive(
      respond(foundRequest, { revealed: true, nonce: NONCE }),
    );
    await expect(found).resolves.toBe(true);

    const missing = harness.host.revealElement({ tid: "gone" });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/reveal-element"), {
        revealed: false,
        nonce: NONCE,
      }),
    );
    await expect(missing).resolves.toBe(false);
  });

  it("resolves null for a malformed box", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.elementBox({ marker: 1 });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/element-box"), {
        box: { ...BOX, width: -4 },
        nonce: NONCE,
      }),
    );
    await expect(answer).resolves.toBeNull();
  });

  it("sets and clears the text selection target, resolving true on the page's answer", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const set = harness.host.setTextSelectionTarget({ tid: "para" });
    const setRequest = harness.requestOf(
      "traycer/canvas/set-text-selection-target",
    );
    expect(setRequest.params).toEqual({
      target: { tid: "para" },
      nonce: NONCE,
    });
    harness.host.receive(respond(setRequest, { nonce: NONCE }));
    await expect(set).resolves.toBe(true);

    const clear = harness.host.setTextSelectionTarget(null);
    const clearRequest = harness.requestOf(
      "traycer/canvas/set-text-selection-target",
    );
    expect(clearRequest.params).toEqual({ target: null, nonce: NONCE });
    harness.host.receive(respond(clearRequest, { nonce: NONCE }));
    await expect(clear).resolves.toBe(true);
  });

  it("resolves false for a target request that is never answered or answered with the wrong nonce", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.setTextSelectionTarget({ marker: 3 });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/set-text-selection-target"), {
        nonce: "other",
      }),
    );
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    await expect(answer).resolves.toBe(false);
  });

  it("asks to describe an element by tid or marker and resolves the parsed element", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const byTid = harness.host.describeElement({ tid: "hero" });
    const tidRequest = harness.requestOf("traycer/canvas/describe-element");
    expect(tidRequest.params).toEqual({ tid: "hero", nonce: NONCE });
    harness.host.receive(
      respond(tidRequest, {
        element: element({ textPreview: "by tid" }),
        nonce: NONCE,
      }),
    );
    await expect(byTid).resolves.toMatchObject({
      marker: 7,
      textPreview: "by tid",
    });

    const byMarker = harness.host.describeElement({ marker: 7 });
    const markerRequest = harness.requestOf("traycer/canvas/describe-element");
    expect(markerRequest.params).toEqual({ marker: 7, nonce: NONCE });
    harness.host.receive(
      respond(markerRequest, { element: null, nonce: NONCE }),
    );
    await expect(byMarker).resolves.toBeNull();
  });

  it("resolves null for a described element that breaks the parser's limits, or never answers", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const malformed = harness.host.describeElement({ tid: "hero" });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/describe-element"), {
        element: element({ textPreview: "p".repeat(201) }),
        nonce: NONCE,
      }),
    );
    await expect(malformed).resolves.toBeNull();

    const silent = harness.host.describeElement({ tid: "hero" });
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    await expect(silent).resolves.toBeNull();
  });

  it("resolves the text snapshot a described element carries", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const snapshot = { content: "ac", nodes: ["a", "c"], textOnly: false };
    const answer = harness.host.describeElement({ tid: "hero" });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/describe-element"), {
        element: element({ textSnapshot: snapshot }),
        nonce: NONCE,
      }),
    );
    await expect(answer).resolves.toMatchObject({ textSnapshot: snapshot });
  });

  it("still describes an element whose text was too big to snapshot", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.describeElement({ tid: "hero" });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/describe-element"), {
        element: element({ textSnapshot: null }),
        nonce: NONCE,
      }),
    );
    const described = await answer;
    expect(described).toMatchObject({ marker: 7 });
    expect(described?.textSnapshot ?? null).toBeNull();
  });

  it("resolves null for a described element with an over-budget snapshot", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.describeElement({ tid: "hero" });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/describe-element"), {
        element: element({
          textSnapshot: {
            content: "a".repeat(65_537),
            nodes: [],
            textOnly: true,
          },
        }),
        nonce: NONCE,
      }),
    );
    await expect(answer).resolves.toBeNull();
  });

  it("does not ask for markup on a hit-test and accepts an answer without it", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.hitTest({ x: 3, y: 4 });
    const request = harness.requestOf("traycer/canvas/hit-test");
    expect(request.params).toEqual({ x: 3, y: 4, nonce: NONCE });
    harness.host.receive(
      respond(request, { element: element({}), nonce: NONCE }),
    );
    await expect(answer).resolves.toMatchObject({ marker: 7 });
  });

  it.each(["edit", "play"] as const)(
    "switches to %s and resolves true on the page's answer",
    async (mode) => {
      const harness = createHarness({ canvas: true, ready: true });
      const answer = harness.host.setMode(mode);
      const request = harness.requestOf("traycer/canvas/set-mode");
      expect(request.params).toEqual({ mode, nonce: NONCE });
      harness.host.receive(respond(request, { nonce: NONCE }));
      await expect(answer).resolves.toBe(true);
    },
  );

  it("tells the page of every picture, however many arrive together", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const image = (index: number, isThere: boolean) => ({
      src: `picture-${index}`,
      words: "Image unavailable",
      isThere,
    });
    const requests = () =>
      harness.sent.filter(
        ({ method }) => method === "traycer/canvas/show-images",
      );
    for (let index = 0; index < 64; index++)
      harness.host.showImages([image(index, false)]);
    harness.host.showImages([image(63, true)]);
    expect(requests()).toHaveLength(1);
    expect(requests()[0].params).toEqual({
      images: [image(0, false)],
      nonce: NONCE,
    });

    harness.host.receive(respond(requests()[0], { nonce: NONCE }));
    await vi.advanceTimersByTimeAsync(0);
    expect(requests()).toHaveLength(2);
    // The latest state of each, and once.
    expect(requests()[1].params).toEqual({
      images: [
        ...Array.from({ length: 62 }, (_, index) => image(index + 1, false)),
        image(63, true),
      ],
      nonce: NONCE,
    });

    // One lost answer does not hold up the next message for good.
    harness.host.receive(respond(harness.requestOf("ping"), {}));
    harness.host.showImages([image(1, true)]);
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    expect(requests()).toHaveLength(3);
  });

  it("keeps the pictures while other requests use up the limit", () => {
    const harness = createHarness({ canvas: true, ready: true });
    const sentFor = (method: string) =>
      harness.sent.filter((sent) => sent.method === `traycer/canvas/${method}`);
    for (let index = 0; index < 32; index++)
      void harness.host.hitTest({ x: index, y: 1 });
    const image = { src: "picture", words: "Image unavailable", isThere: true };
    harness.host.showImages([image]);
    expect(sentFor("hit-test")).toHaveLength(32);
    expect(sentFor("show-images")).toHaveLength(0);

    harness.host.receive(respond(sentFor("hit-test")[0], { nonce: NONCE }));
    expect(sentFor("show-images").map(({ params }) => params)).toEqual([
      { images: [image], nonce: NONCE },
    ]);
  });

  it("ignores an answer with the wrong or missing nonce, then times out", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.hitTest({ x: 1, y: 1 });
    const request = harness.requestOf("traycer/canvas/hit-test");
    let settled = false;
    void answer.then(() => {
      settled = true;
    });

    harness.host.receive(
      respond(request, { element: element({}), nonce: "other" }),
    );
    harness.host.receive(respond(request, { element: element({}) }));
    harness.host.receive({
      jsonrpc: "2.0",
      id: request.id,
      result: "nonsense",
    });
    harness.host.receive({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -1, message: "x" },
    });
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toBeNull();
  });

  it("times out a set-mode that is never answered as false", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const answer = harness.host.setMode("play");
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    await expect(answer).resolves.toBe(false);
  });

  it("answers only the matching request and consumes an answer once", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const first = harness.host.elementBox({ marker: 1 });
    const firstRequest = harness.requestOf("traycer/canvas/element-box");
    const second = harness.host.elementBox({ marker: 2 });
    const secondRequest = harness.requestOf("traycer/canvas/element-box");
    expect(secondRequest.id).not.toBe(firstRequest.id);

    harness.host.receive(respond(secondRequest, { box: BOX, nonce: NONCE }));
    await expect(second).resolves.toEqual(BOX);
    // A replay of the same id must not reach the first request.
    harness.host.receive(respond(secondRequest, { box: BOX, nonce: NONCE }));
    harness.host.receive(
      respond(firstRequest, { box: { ...BOX, x: 99 }, nonce: NONCE }),
    );
    await expect(first).resolves.toMatchObject({ x: 99 });
  });

  it("caps the requests in flight, answering the overflow null at once", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    for (let index = 0; index < 32; index += 1) {
      void harness.host.elementBox({ marker: index });
    }
    expect(canvasRequests(harness)).toHaveLength(32);
    await expect(harness.host.elementBox({ marker: 99 })).resolves.toBeNull();
    expect(canvasRequests(harness)).toHaveLength(32);
  });

  it("tells a page to stop watching while it owes every answer it may", () => {
    const harness = createHarness({ canvas: true, ready: true });
    for (let index = 0; index < 32; index += 1) {
      void harness.host.elementBox({ marker: index });
    }

    harness.host.stopWatchingSight();

    expect(canvasRequests(harness).slice(32)).toEqual([
      notification("traycer/canvas/stop-watching-sight", { nonce: NONCE }),
    ]);
    // A watch asked for once there is room reaches the page after the stop.
    harness.host.receive(
      respond(canvasRequests(harness)[0], { box: BOX, nonce: NONCE }),
    );
    void harness.host.watchElementPlace({ tid: "row" });
    expect(canvasRequests(harness).slice(32)).toMatchObject([
      { method: "traycer/canvas/stop-watching-sight" },
      { method: "traycer/canvas/element-box" },
    ]);
  });

  it("settles every request in flight when the host is disposed", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const box = harness.host.elementBox({ marker: 1 });
    const mode = harness.host.setMode("play");
    harness.host.dispose();
    await expect(box).resolves.toBeNull();
    await expect(mode).resolves.toBe(false);
  });

  it("sends nothing before the page proves its nonce", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    await expect(harness.host.hitTest({ x: 1, y: 1 })).resolves.toBeNull();
    await expect(harness.host.elementBox({ marker: 1 })).resolves.toBeNull();
    await expect(
      harness.host.describeElement({ tid: "t" }),
    ).resolves.toBeNull();
    await expect(
      harness.host.setTextSelectionTarget({ tid: "t" }),
    ).resolves.toBe(false);
    await expect(harness.host.setMode("edit")).resolves.toBe(false);
    expect(canvasRequests(harness)).toEqual([]);
  });

  it("sends nothing from a served page that is not a canvas", async () => {
    const harness = createHarness({ canvas: false, ready: true });
    await expect(harness.host.hitTest({ x: 1, y: 1 })).resolves.toBeNull();
    await expect(harness.host.elementBox({ marker: 1 })).resolves.toBeNull();
    await expect(
      harness.host.describeElement({ tid: "t" }),
    ).resolves.toBeNull();
    await expect(harness.host.setTextSelectionTarget(null)).resolves.toBe(
      false,
    );
    await expect(harness.host.setMode("play")).resolves.toBe(false);
    expect(canvasRequests(harness)).toEqual([]);
  });
});

describe("a query navigation", () => {
  const PAGE = "https://board.test/boards/a.html";

  function ready(harness: Harness, url: string): void {
    harness.host.receive(
      notification("traycer/notifications/document-ready", {
        nonce: NONCE,
        height: 120,
        url,
      }),
    );
  }

  /** A board that is there, asked for itself under a query. */
  function askForAnother(): {
    readonly harness: Harness;
    readonly asked: Promise<boolean>;
  } {
    const harness = createHarness({ canvas: true, ready: false });
    ready(harness, PAGE);
    harness.host.frameLoaded();
    expect(harness.host.isBeingReplaced()).toBe(false);
    const asked = harness.host.navigateCanvas({ search: "?tab=2", hash: "" });
    return { harness, asked };
  }

  it("has the page replaced from the asking until the new one says it is ready", async () => {
    const { harness, asked } = askForAnother();
    expect(harness.host.isBeingReplaced()).toBe(true);

    // A page answers before it goes.
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/navigate"), { nonce: NONCE }),
    );
    await expect(asked).resolves.toBe(true);
    expect(harness.host.isBeingReplaced()).toBe(true);

    // The frame has it, and it may be on screen, but it has not spoken.
    harness.host.frameLoaded();
    expect(harness.host.isBeingReplaced()).toBe(true);

    ready(harness, `${PAGE}?tab=2`);
    expect(harness.host.isBeingReplaced()).toBe(false);
  });

  it("leaves the page in place when the page declines it", async () => {
    const { harness } = askForAnother();

    // A page declines by not answering.
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);

    expect(harness.host.isBeingReplaced()).toBe(false);
  });
});

describe("an element's drawing", () => {
  const BEHIND = { backdrop: "rgb(1, 2, 3)", colorScheme: "dark" } as const;

  /** A drawing asked for, and the question the page got. */
  function askToDraw(target: CanvasPick) {
    const harness = createHarness({ canvas: true, ready: true });
    const drawing = harness.host.drawElement(target, BEHIND);
    const question = harness.requestOf("traycer/canvas/draw-element");
    return { harness, drawing, question };
  }

  it("asks for the picked element by its node, and by what names it in the file where something does", () => {
    expect(
      askToDraw({ ...PICK, inFile: { tid: "hero" } }).question.params,
    ).toEqual({
      node: "1",
      tid: "hero",
      tagName: "p",
      ...BEHIND,
      nonce: NONCE,
    });
    expect(askToDraw({ ...PICK, inFile: null }).question.params).toEqual({
      node: "1",
      tagName: "p",
      ...BEHIND,
      nonce: NONCE,
    });
  });

  /** An answer that counts how often it is written out as text. */
  function counted(result: Record<string, unknown>) {
    const written = vi.fn(() => "written");
    return { written, result: { ...result, extra: { toJSON: written } } };
  }

  it("takes a picture up to its own limit, which is past what a page may otherwise say", async () => {
    const picture = "A".repeat(CANVAS_PICTURE.maxChars);
    const { harness, drawing, question } = askToDraw(PICK);
    harness.host.receive(
      respond(question, { picture, box: BOX, nonce: NONCE }),
    );
    await expect(drawing).resolves.toEqual({ picture, box: BOX });

    const long = "A".repeat(MAX_INBOUND_MESSAGE_BYTES);
    const box = harness.host.elementBox({ marker: 7 });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/element-box"), {
        box: BOX,
        padding: long,
        nonce: NONCE,
      }),
    );
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    await expect(box).resolves.toBeNull();
  });

  it("gives none at once for a picture past its limit", async () => {
    const picture = "A".repeat(CANVAS_PICTURE.maxChars + 1);
    const { harness, drawing, question } = askToDraw(PICK);

    harness.host.receive(
      respond(question, { picture, box: BOX, nonce: NONCE }),
    );

    await expect(drawing).resolves.toBeNull();
  });

  it.each<readonly [string, unknown]>([
    ["no box", undefined],
    ["a box with no height", { x: BOX.x, y: BOX.y, width: BOX.width }],
    ["a box with a number that is none", { ...BOX, x: Number.NaN }],
    ["a box of negative width", { ...BOX, width: -1 }],
    ["a box of negative height", { ...BOX, height: -1 }],
  ])("gives none for a picture that comes with %s", async (_, box) => {
    const { harness, drawing, question } = askToDraw(PICK);

    harness.host.receive(
      respond(question, { picture: "AAAA", box, nonce: NONCE }),
    );

    await expect(drawing).resolves.toBeNull();
  });

  it("never writes a picture's answer out as text, as it does every other answer", async () => {
    const { harness, drawing, question } = askToDraw(PICK);
    const picture = counted({ picture: "AAAA", box: BOX, nonce: NONCE });
    harness.host.receive(respond(question, picture.result));
    await expect(drawing).resolves.toEqual({ picture: "AAAA", box: BOX });

    const box = harness.host.elementBox({ marker: 7 });
    const other = counted({ box: BOX, nonce: NONCE });
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/element-box"), other.result),
    );
    await expect(box).resolves.toEqual(BOX);

    expect(picture.written).not.toHaveBeenCalled();
    expect(other.written).toHaveBeenCalled();
  });

  it("leaves its question open for an answer under another nonce", async () => {
    const { harness, drawing, question } = askToDraw(PICK);

    harness.host.receive(
      respond(question, { picture: "forged", nonce: "not-the-nonce" }),
    );
    harness.host.receive(
      respond(question, { picture: "AAAA", box: BOX, nonce: NONCE }),
    );

    await expect(drawing).resolves.toEqual({ picture: "AAAA", box: BOX });
  });

  it("drops a second answer and a late one unread, and answers the next question", async () => {
    const first = askToDraw(PICK);
    const { harness } = first;
    harness.host.receive(
      respond(first.question, { picture: "AAAA", box: BOX, nonce: NONCE }),
    );
    const second = counted({ picture: "BBBB", box: BOX, nonce: NONCE });
    harness.host.receive(respond(first.question, second.result));
    await expect(first.drawing).resolves.toEqual({ picture: "AAAA", box: BOX });

    const unanswered = harness.host.drawElement(PICK, BEHIND);
    const unansweredQuestion = harness.requestOf("traycer/canvas/draw-element");
    await vi.advanceTimersByTimeAsync(CANVAS_PICTURE.timeoutMs);
    await expect(unanswered).resolves.toBeNull();
    const late = counted({ picture: "CCCC", box: BOX, nonce: NONCE });
    harness.host.receive(respond(unansweredQuestion, late.result));

    const next = harness.host.drawElement(PICK, BEHIND);
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/draw-element"), {
        picture: "DDDD",
        box: BOX,
        nonce: NONCE,
      }),
    );
    await expect(next).resolves.toEqual({ picture: "DDDD", box: BOX });
    expect(second.written).not.toHaveBeenCalled();
    expect(late.written).not.toHaveBeenCalled();
  });

  it("is given up on when it has not come in half a second", async () => {
    const { drawing } = askToDraw(PICK);
    const settled = vi.fn<(drawn: DrawnElement | null) => void>();
    void drawing.then(settled);

    await vi.advanceTimersByTimeAsync(499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe("canvas text gestures", () => {
  const START = { x: 10, y: 12 };
  const END = { x: 80, y: 14 };

  it("posts a text-range drag between two points and resolves true on the page's answer", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const selected = harness.host.selectTextRange({ start: START, end: END });
    const request = harness.requestOf("traycer/canvas/select-text-range");
    expect(request.params).toEqual({ start: START, end: END, nonce: NONCE });
    harness.host.receive(respond(request, { nonce: NONCE }));

    await expect(selected).resolves.toBe(true);
  });

  it("posts a retype at a point and resolves true on the page's answer", async () => {
    const harness = createHarness({ canvas: true, ready: true });

    const retyped = harness.host.retypeAt(START);
    const request = harness.requestOf("traycer/canvas/retype-at");
    expect(request.params).toEqual({ ...START, nonce: NONCE });
    harness.host.receive(respond(request, { nonce: NONCE }));

    await expect(retyped).resolves.toBe(true);
  });

  it("resolves false when the page never answers or answers with the wrong nonce", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    const selected = harness.host.selectTextRange({ start: START, end: END });
    const retyped = harness.host.retypeAt(START);
    harness.host.receive(
      respond(harness.requestOf("traycer/canvas/select-text-range"), {
        nonce: "other",
      }),
    );
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);

    await expect(selected).resolves.toBe(false);
    await expect(retyped).resolves.toBe(false);
  });

  it.each([
    ["before the page proves its nonce", { canvas: true, ready: false }],
    ["from a served page that is not a canvas", { canvas: false, ready: true }],
  ])("sends nothing %s", async (_label, options) => {
    const harness = createHarness(options);

    await expect(
      harness.host.selectTextRange({ start: START, end: END }),
    ).resolves.toBe(false);
    await expect(harness.host.retypeAt(START)).resolves.toBe(false);
    expect(canvasRequests(harness)).toEqual([]);
  });
});

describe("canvas notifications", () => {
  const selectionParams = (overrides: Record<string, unknown>) => ({
    element: element({}),
    start: 1,
    end: 4,
    quote: "abc",
    rects: [BOX],
    nonce: NONCE,
    ...overrides,
  });

  it("delivers a text selection", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/text-selection", selectionParams({})),
    );
    expect(harness.onTextSelection).toHaveBeenCalledOnce();
    expect(harness.onTextSelection.mock.calls[0][0]).toMatchObject({
      start: 1,
      end: 4,
      quote: "abc",
      rects: [BOX],
      element: { marker: 7 },
    });
  });

  it("delivers a cleared selection as null", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/text-selection", {
        selection: null,
        nonce: NONCE,
      }),
    );
    expect(harness.onTextSelection).toHaveBeenCalledOnce();
    expect(harness.onTextSelection).toHaveBeenCalledWith(null);
  });

  it.each([
    ["a wrong nonce", { selection: null, nonce: "other" }],
    ["no nonce", { selection: null }],
  ])("drops a cleared selection with %s", (_label, params) => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(notification("traycer/canvas/text-selection", params));
    expect(harness.onTextSelection).not.toHaveBeenCalled();
  });

  it("drops a cleared selection from a page that is not a canvas or not ready", () => {
    for (const options of [
      { canvas: false, ready: true },
      { canvas: true, ready: false },
    ]) {
      const harness = createHarness(options);
      harness.host.receive(
        notification("traycer/canvas/text-selection", {
          selection: null,
          nonce: NONCE,
        }),
      );
      expect(harness.onTextSelection).not.toHaveBeenCalled();
    }
  });

  it("delivers a page error", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/page-error", {
        message: "boom",
        stack: null,
        nonce: NONCE,
      }),
    );
    expect(harness.onPageError).toHaveBeenCalledWith({
      message: "boom",
      stack: null,
    });
  });

  it("delivers a relative link", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "next.html#part",
        nonce: NONCE,
      }),
    );
    expect(harness.onRelativeLink).toHaveBeenCalledWith("next.html#part");
  });

  const WRONG_NONCE = { nonce: "other" };
  const NO_NONCE = { nonce: undefined };
  it.each([
    ["a wrong nonce", WRONG_NONCE],
    ["no nonce", NO_NONCE],
  ])("drops every canvas notification with %s", (_label, nonce) => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/text-selection", selectionParams(nonce)),
    );
    harness.host.receive(
      notification("traycer/canvas/page-error", {
        message: "m",
        stack: null,
        ...nonce,
      }),
    );
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        ...nonce,
      }),
    );
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onPageError).not.toHaveBeenCalled();
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
  });

  it("drops malformed payloads even with the right nonce", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification(
        "traycer/canvas/text-selection",
        selectionParams({ end: 0 }),
      ),
    );
    harness.host.receive(
      notification("traycer/canvas/page-error", {
        message: "m".repeat(2001),
        stack: null,
        nonce: NONCE,
      }),
    );
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a".repeat(8193),
        nonce: NONCE,
      }),
    );
    harness.host.receive(notification("traycer/canvas/relative-link", [NONCE]));
    harness.host.receive(notification("traycer/canvas/relative-link", NONCE));
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onPageError).not.toHaveBeenCalled();
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
  });

  it("drops an unknown canvas method", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      notification("traycer/canvas/anything-else", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
    expect(harness.host.status).toBe("ready");
  });

  it("drops canvas notifications from a page that is not a canvas", () => {
    const harness = createHarness({ canvas: false, ready: true });
    harness.host.receive(
      notification("traycer/canvas/text-selection", selectionParams({})),
    );
    harness.host.receive(
      notification("traycer/canvas/page-error", {
        message: "m",
        stack: null,
        nonce: NONCE,
      }),
    );
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onPageError).not.toHaveBeenCalled();
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
  });

  it("drops canvas notifications before the page is ready", () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(
      notification("traycer/canvas/text-selection", selectionParams({})),
    );
    harness.host.receive(
      notification("traycer/canvas/page-error", {
        message: "m",
        stack: null,
        nonce: NONCE,
      }),
    );
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onPageError).not.toHaveBeenCalled();
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
  });

  it("does not require the optional listeners", () => {
    const host = new SandboxBridgeHost({
      document: {
        kind: "served",
        canvas: true,
        nonce: NONCE,
        forwardedShortcuts: [],
        pages: null,
      },
      hostContext: HOST_CONTEXT,
      hostVersion: "9.9.9",
      post: () => undefined,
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
    hosts.push(host);
    host.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: NONCE, height: 120 },
    });
    host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    expect(host.status).toBe("ready");
  });
});

describe("canvas Escape", () => {
  const press = (overrides: Record<string, unknown>) =>
    notification("traycer/notifications/shortcut", {
      key: "Escape",
      code: "Escape",
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
      nonce: NONCE,
      ...overrides,
    });

  it("forwards a bare Escape from the proven canvas page", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(press({}));
    expect(harness.onShortcut).toHaveBeenCalledWith({
      key: "Escape",
      code: "Escape",
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
  });

  it.each([
    ["a wrong nonce", { nonce: "other" }],
    ["no nonce", { nonce: undefined }],
    ["Shift held", { shift: true }],
    ["Ctrl held", { ctrl: true }],
    ["Meta held", { meta: true }],
    ["Alt held", { alt: true }],
    ["another key", { key: "a", code: "KeyA" }],
  ])("drops an Escape press with %s", (_label, overrides) => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(press(overrides));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });

  it("drops Escape from a served page that is not a canvas", () => {
    const harness = createHarness({ canvas: false, ready: true });
    harness.host.receive(press({}));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });

  it("drops Escape before the page proved its nonce", () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(press({}));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });
});

describe("canvas fullscreen arrows", () => {
  const press = (overrides: Record<string, unknown>) =>
    notification("traycer/notifications/shortcut", {
      key: "ArrowRight",
      code: "ArrowRight",
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
      nonce: NONCE,
      ...overrides,
    });
  const fullscreen = (harness: Harness): void => {
    harness.host.updateHostContext({
      ...HOST_CONTEXT,
      displayMode: "fullscreen",
      availableDisplayModes: ["inline", "fullscreen"],
    });
  };

  it.each([["ArrowLeft"], ["ArrowRight"]])(
    "forwards a bare %s from the proven canvas page while fullscreen",
    (code) => {
      const harness = createHarness({ canvas: true, ready: true });
      fullscreen(harness);
      harness.host.receive(press({ key: code, code }));
      expect(harness.onShortcut).toHaveBeenCalledWith({
        key: code,
        code,
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
      });
    },
  );

  it("drops the arrow from an inline board, whose arrows belong to its page", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(press({}));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong nonce", { nonce: "other" }],
    ["Shift held", { shift: true }],
    ["Alt held", { alt: true }],
    ["ArrowUp", { key: "ArrowUp", code: "ArrowUp" }],
  ])("drops an arrow press with %s", (_label, overrides) => {
    const harness = createHarness({ canvas: true, ready: true });
    fullscreen(harness);
    harness.host.receive(press(overrides));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });

  it("drops the arrow from a fullscreen page that is not a canvas", () => {
    const harness = createHarness({ canvas: false, ready: true });
    fullscreen(harness);
    harness.host.receive(press({}));
    expect(harness.onShortcut).not.toHaveBeenCalled();
  });
});

describe("canvas page errors outside a healthy ready page", () => {
  const EARLY_ERROR = "traycer/notifications/early-error";
  const DOCUMENT_READY = "traycer/notifications/document-ready";
  const pageError = (overrides: Record<string, unknown>) =>
    notification("traycer/canvas/page-error", {
      message: "boom",
      stack: "at x",
      nonce: NONCE,
      ...overrides,
    });
  const documentReady = (nonce: string, height: number) =>
    notification(DOCUMENT_READY, { nonce, height });

  /** Every other canvas channel stays shut on a crashed page. */
  async function expectOtherChannelsShut(harness: Harness): Promise<void> {
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    harness.host.receive(
      notification("traycer/canvas/text-selection", {
        selection: null,
        nonce: NONCE,
      }),
    );
    harness.host.receive(
      notification("traycer/notifications/shortcut", {
        key: "Escape",
        code: "Escape",
        ctrl: false,
        meta: false,
        alt: false,
        shift: false,
        nonce: NONCE,
      }),
    );
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onShortcut).not.toHaveBeenCalled();
    await expect(harness.host.hitTest({ x: 1, y: 1 })).resolves.toBeNull();
    await expect(harness.host.setMode("play")).resolves.toBe(false);
  }

  it("delivers a page error after an early error left a tiny page marked crashed", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(notification(EARLY_ERROR, { message: "early" }));
    harness.host.receive(documentReady(NONCE, 10));
    expect(harness.host.status).toBe("crashed");

    harness.host.receive(pageError({}));
    expect(harness.onPageError).toHaveBeenCalledWith({
      message: "boom",
      stack: "at x",
    });
    await expectOtherChannelsShut(harness);
  });

  it("delivers a page error after the liveness ping went unanswered", async () => {
    const harness = createHarness({ canvas: true, ready: true });
    await vi.advanceTimersByTimeAsync(PING_TIMEOUT_MS);
    expect(harness.host.status).toBe("crashed");

    harness.host.receive(pageError({}));
    expect(harness.onPageError).toHaveBeenCalledOnce();
    await expectOtherChannelsShut(harness);
  });

  it("opens a board whose valid proof follows the load watchdog", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    expect(harness.host.status).toBe("crashed");

    // Not yet proven: the page has shown nothing that earns a pill.
    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();

    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("ready");
    harness.host.receive(pageError({ message: "late" }));
    expect(harness.onPageError).toHaveBeenCalledOnce();
    expect(harness.onPageError).toHaveBeenCalledWith({
      message: "late",
      stack: "at x",
    });
  });

  it("does not count a break against a board that follows a link with a query", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(
      notification("traycer/notifications/document-ready", {
        nonce: NONCE,
        height: 120,
        url: "https://board.test/boards/a.html",
      }),
    );
    harness.host.frameLoaded();
    void harness.host.navigateCanvas({ search: "?tab=2", hash: "" });
    harness.host.setConnectionAway(true);
    harness.host.frameLoaded();
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS * 2);
    expect(harness.host.status).toBe("loading");

    harness.host.setConnectionAway(false);
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    expect(harness.host.status).toBe("crashed");
  });

  it("keeps a board crashed whose late proof follows an early error and draws nothing", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(notification(EARLY_ERROR, { message: "early" }));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    harness.host.receive(documentReady(NONCE, 10));
    expect(harness.host.status).toBe("crashed");
    await expectOtherChannelsShut(harness);
  });

  it("drops a page error from a document that never proved itself", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS);
    expect(harness.host.status).toBe("crashed");
    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();
  });

  it("drops a page error after a proof with the wrong nonce was rejected", () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive(documentReady("other", 120));
    expect(harness.host.status).toBe("disposed");

    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();
  });

  it("drops a page error after a repeated proof was rejected", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(documentReady(NONCE, 120));
    expect(harness.host.status).toBe("disposed");

    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong nonce", { nonce: "other" }],
    ["no nonce", { nonce: undefined }],
  ])(
    "drops a page error with %s even on a crashed proven page",
    (_label, overrides) => {
      const harness = createHarness({ canvas: true, ready: false });
      harness.host.receive(notification(EARLY_ERROR, { message: "early" }));
      harness.host.receive(documentReady(NONCE, 10));
      expect(harness.host.status).toBe("crashed");

      harness.host.receive(pageError(overrides));
      expect(harness.onPageError).not.toHaveBeenCalled();
    },
  );

  it("drops a page error from a crashed page that is not a canvas", () => {
    const harness = createHarness({ canvas: false, ready: false });
    harness.host.receive(notification(EARLY_ERROR, { message: "early" }));
    harness.host.receive(documentReady(NONCE, 10));
    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();
  });

  it("drops a page error once the host is disposed", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.dispose();
    harness.host.receive(pageError({}));
    expect(harness.onPageError).not.toHaveBeenCalled();
  });
});

describe("canvas double-click", () => {
  const DOUBLE_CLICK = "traycer/canvas/double-click";
  const doubleClick = (overrides: Record<string, unknown>): Sent =>
    notification(DOUBLE_CLICK, {
      element: element({}),
      nonce: NONCE,
      ...overrides,
    });

  it("delivers the element the page reported", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      doubleClick({ element: element({ marker: 9, textPreview: "title" }) }),
    );
    expect(harness.onDoubleClick).toHaveBeenCalledOnce();
    expect(harness.onDoubleClick.mock.calls[0][0]).toMatchObject({
      marker: 9,
      textPreview: "title",
      box: BOX,
    });
  });

  it("delivers the text snapshot a double-click carries", () => {
    const harness = createHarness({ canvas: true, ready: true });
    const snapshot = { content: "Welcome", nodes: ["Welcome"], textOnly: true };
    harness.host.receive(
      doubleClick({ element: element({ textSnapshot: snapshot }) }),
    );
    expect(harness.onDoubleClick.mock.calls[0][0]).toMatchObject({
      textSnapshot: snapshot,
    });
  });

  it("drops a double-click whose snapshot breaks the budget", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(
      doubleClick({
        element: element({
          textSnapshot: {
            content: "a".repeat(65_537),
            nodes: [],
            textOnly: true,
          },
        }),
      }),
    );
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
  });

  it("delivers each double-click separately", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(doubleClick({ element: element({ marker: 1 }) }));
    harness.host.receive(doubleClick({ element: element({ marker: 2 }) }));
    expect(
      harness.onDoubleClick.mock.calls.map(([found]) => found.marker),
    ).toEqual([1, 2]);
  });

  it.each([
    ["a wrong nonce", { nonce: "other" }],
    ["no nonce", { nonce: undefined }],
  ])("drops a double-click with %s", (_label, nonce) => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(doubleClick(nonce));
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
  });

  it.each([
    ["a page that is not a canvas", { canvas: false, ready: true }],
    ["a page that has not proved its nonce", { canvas: true, ready: false }],
  ])("drops a double-click from %s", (_label, options) => {
    const harness = createHarness(options);
    harness.host.receive(doubleClick({}));
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
  });

  it("drops a double-click once the host is disposed", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.dispose();
    harness.host.receive(doubleClick({}));
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
  });

  it.each([
    ["no element", { element: undefined }],
    ["a null element", { element: null }],
    [
      "an element over a parser limit",
      { element: element({ selector: "s".repeat(1001) }) },
    ],
    [
      "an element claiming to be generated",
      { element: element({ generated: true }) },
    ],
    ["a string element", { element: "p" }],
  ])("drops a double-click carrying %s", (_label, overrides) => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(doubleClick(overrides));
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
    expect(harness.host.status).toBe("ready");
  });

  it("drops params that are not a record", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(notification(DOUBLE_CLICK, [NONCE]));
    harness.host.receive(notification(DOUBLE_CLICK, NONCE));
    harness.host.receive(notification(DOUBLE_CLICK, null));
    expect(harness.onDoubleClick).not.toHaveBeenCalled();
  });

  it("does not turn a double-click into a selection, error or link", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(doubleClick({}));
    expect(harness.onTextSelection).not.toHaveBeenCalled();
    expect(harness.onPageError).not.toHaveBeenCalled();
    expect(harness.onRelativeLink).not.toHaveBeenCalled();
  });

  it("keeps delivering the other notifications after a double-click", () => {
    const harness = createHarness({ canvas: true, ready: true });
    harness.host.receive(doubleClick({}));
    harness.host.receive(
      notification("traycer/canvas/relative-link", {
        href: "a.html",
        nonce: NONCE,
      }),
    );
    expect(harness.onRelativeLink).toHaveBeenCalledWith("a.html");
  });
});

// A plain HTML page never sends `initialized`, so the queueing `notify` would
// hold its zoom state forever; the view message goes out once readiness is
// proven instead.
describe("html view state", () => {
  function viewMessages(harness: Harness): Sent[] {
    return harness.sent.filter(
      (message) => message.method === "traycer/html/view",
    );
  }

  it("reaches a plain page as soon as it is ready, without an initialized handshake", () => {
    const harness = createHarness({ canvas: false, ready: true });

    harness.host.setHtmlView({ enabled: true, scale: 1.5, commenting: false });

    expect(viewMessages(harness)).toEqual([
      {
        jsonrpc: "2.0",
        method: "traycer/html/view",
        params: { enabled: true, scale: 1.5, commenting: false },
      },
    ]);
  });

  it("reaches a commentable html page, which a board would have refused", () => {
    const harness = createHarness({
      canvas: true,
      ready: true,
      pages: COMMENTABLE_PAGES,
    });

    harness.host.setHtmlView({ enabled: true, scale: 1.25, commenting: true });

    expect(viewMessages(harness)).toEqual([
      {
        jsonrpc: "2.0",
        method: "traycer/html/view",
        params: { enabled: true, scale: 1.25, commenting: true },
      },
    ]);
  });

  it("is dropped, not queued, before the page has proven itself", () => {
    const harness = createHarness({ canvas: false, ready: false });

    harness.host.setHtmlView({ enabled: true, scale: 2, commenting: false });
    harness.host.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: NONCE, height: 120 },
    });

    expect(viewMessages(harness)).toEqual([]);
  });

  it("is never sent to a canvas board", () => {
    const harness = createHarness({ canvas: true, ready: true });

    harness.host.setHtmlView({ enabled: true, scale: 1.5, commenting: false });

    expect(viewMessages(harness)).toEqual([]);
  });
});

describe("page activity from a commentable html page", () => {
  function commentable(ready: boolean): Harness {
    return createHarness({
      canvas: true,
      ready,
      pages: COMMENTABLE_PAGES,
    });
  }

  function listen(harness: Harness): CanvasPageActivity[] {
    const heard: CanvasPageActivity[] = [];
    harness.host.onPageActivity((activity) => {
      heard.push(activity);
    });
    return heard;
  }

  function edit(harness: Harness): void {
    void harness.host.setMode("edit");
  }

  function hover(marker: number): Sent {
    return notification("traycer/canvas/hover", {
      nonce: NONCE,
      element: element({ marker }),
    });
  }

  it("delivers the newest of each kind once the frame runs, and nothing before", () => {
    const harness = commentable(true);
    edit(harness);
    const heard = listen(harness);

    harness.host.receive(hover(1));
    harness.host.receive(hover(2));
    harness.host.receive(
      notification("traycer/canvas/pick", { nonce: NONCE, x: 12, y: 34 }),
    );
    harness.host.receive(
      notification("traycer/canvas/layout", { nonce: NONCE }),
    );

    expect(heard).toEqual([]);
    vi.advanceTimersToNextFrame();

    expect(heard.map((activity) => activity.kind)).toEqual([
      "hover",
      "pick",
      "layout",
    ]);
    expect(heard[0]).toMatchObject({ kind: "hover", element: { marker: 2 } });
    expect(heard[1]).toEqual({ kind: "pick", x: 12, y: 34 });
    expect(heard[2]).toEqual({ kind: "layout" });
  });

  it.each([
    {
      page: "a canvas board",
      make: () => createHarness({ canvas: true, ready: true }),
    },
    { page: "a page the app has for reading", make: () => commentable(true) },
  ])("hears of a change of sight from $page, and of no layout", ({ make }) => {
    const harness = make();
    const heard = listen(harness);

    harness.host.receive(
      notification("traycer/canvas/sight", { nonce: NONCE }),
    );
    harness.host.receive(
      notification("traycer/canvas/layout", { nonce: NONCE }),
    );
    vi.advanceTimersToNextFrame();

    expect(heard).toEqual([{ kind: "sight" }]);
  });

  it("drops a board's reports even after the app asked it to edit", () => {
    const harness = createHarness({ canvas: true, ready: true });
    edit(harness);
    const heard = listen(harness);

    harness.host.receive(hover(7));
    harness.host.receive(
      notification("traycer/canvas/pick", { nonce: NONCE, x: 1, y: 2 }),
    );
    harness.host.receive(
      notification("traycer/canvas/layout", { nonce: NONCE }),
    );
    vi.advanceTimersToNextFrame();

    expect(heard).toEqual([]);
  });

  it("drops a report before the page has proven its nonce, and one carrying another nonce", () => {
    const unproven = commentable(false);
    edit(unproven);
    const unprovenHeard = listen(unproven);
    unproven.host.receive(hover(7));
    vi.advanceTimersToNextFrame();
    expect(unprovenHeard).toEqual([]);

    const harness = commentable(true);
    edit(harness);
    const heard = listen(harness);
    harness.host.receive(
      notification("traycer/canvas/pick", { nonce: "other-nonce", x: 1, y: 2 }),
    );
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([]);
  });

  it("drops reports while the page is for reading", () => {
    const harness = commentable(true);
    const heard = listen(harness);

    harness.host.receive(hover(6));
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([]);
  });

  it("cancels a queued report when leaving Edit and accepts a later Edit pick", () => {
    const harness = commentable(true);
    const heard = listen(harness);
    edit(harness);
    harness.host.receive(hover(7));
    void harness.host.setMode("play");
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([]);

    edit(harness);
    harness.host.receive(
      notification("traycer/canvas/pick", { nonce: NONCE, x: 8, y: 9 }),
    );
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([{ kind: "pick", x: 8, y: 9 }]);
  });

  it("drops a queued report when the frame moves to another page", () => {
    const harness = commentable(true);
    edit(harness);
    const heard = listen(harness);
    harness.host.receive(hover(7));

    // The entry page's ready ran ahead of its load. The next load begins
    // the page after it, and that page has not been asked to edit.
    harness.host.frameLoaded();
    harness.host.frameLoaded();
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([]);

    harness.host.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: NONCE, height: 80 },
    });
    edit(harness);
    harness.host.receive(
      notification("traycer/canvas/pick", { nonce: NONCE, x: 3, y: 4 }),
    );
    vi.advanceTimersToNextFrame();
    expect(heard).toEqual([{ kind: "pick", x: 3, y: 4 }]);
  });

  it("treats a zoom report as a layout move while the page is being commented on", () => {
    const harness = commentable(true);
    edit(harness);
    const heard = listen(harness);

    harness.host.receive(
      notification("traycer/notifications/html-view", { scale: 1.5 }),
    );
    vi.advanceTimersToNextFrame();

    expect(heard).toEqual([{ kind: "layout" }]);
  });
});

describe("artifact links from a served html artifact page", () => {
  const PAGE = "traycer-artifact://artifact-a1--m1/a/b/index.html";
  const link = (overrides: Record<string, unknown>): Sent =>
    notification("traycer/notifications/artifact-link", {
      nonce: NONCE,
      href: "../sibling/index.html",
      page: PAGE,
      ...overrides,
    });
  function htmlPage(ready: boolean): Harness {
    return createHarness({ canvas: false, ready, pages: COMMENTABLE_PAGES });
  }

  it("delivers the authored href with the clicked page's path from the tree root", () => {
    const harness = htmlPage(true);

    harness.host.receive(link({}));

    expect(harness.onArtifactLink).toHaveBeenCalledExactlyOnceWith(
      {
        href: "../sibling/index.html",
        pagePath: "a/b/index.html",
        pageUrl: PAGE,
      },
      expect.any(AbortSignal),
    );
  });

  it("hands each report its document's signal: aborted when the next document begins, the new document's live until disposal", () => {
    const harness = htmlPage(true);
    harness.host.receive(link({}));
    const first = harness.onArtifactLink.mock.calls[0][1];

    // The frame's load of the document already proven does not end it.
    harness.host.frameLoaded();
    expect(first.aborted).toBe(false);
    // A further load is the next document.
    harness.host.frameLoaded();
    expect(first.aborted).toBe(true);

    harness.host.receive(
      notification("traycer/notifications/document-ready", {
        nonce: NONCE,
        height: 10,
      }),
    );
    harness.host.receive(link({}));
    const second = harness.onArtifactLink.mock.calls[1][1];
    expect(second).not.toBe(first);
    expect(second.aborted).toBe(false);

    harness.host.dispose();
    expect(second.aborted).toBe(true);
    expect(first.aborted).toBe(true);
  });

  it.each([
    ["a wrong nonce", { nonce: "other" }],
    ["no nonce", { nonce: undefined }],
    ["an over-long href", { href: "a".repeat(8193) }],
    ["a non-string href", { href: 7 }],
    [
      "a page that is not an artifact address",
      { page: "https://example.com/" },
    ],
    ["no page", { page: undefined }],
  ])("drops a report with %s", (_label, overrides) => {
    const harness = htmlPage(true);

    harness.host.receive(link(overrides));

    expect(harness.onArtifactLink).not.toHaveBeenCalled();
  });

  it("drops a report before the page has proven itself", () => {
    const harness = htmlPage(false);

    harness.host.receive(link({}));

    expect(harness.onArtifactLink).not.toHaveBeenCalled();
  });

  it("drops a report from a page that proved itself but is marked crashed", () => {
    const harness = createHarness({
      canvas: false,
      ready: false,
      pages: COMMENTABLE_PAGES,
    });
    harness.host.receive(
      notification("traycer/notifications/early-error", { message: "early" }),
    );
    harness.host.receive(
      notification("traycer/notifications/document-ready", {
        nonce: NONCE,
        height: 10,
      }),
    );
    expect(harness.host.status).toBe("crashed");

    harness.host.receive(link({}));

    expect(harness.onArtifactLink).not.toHaveBeenCalled();
  });

  it("drops a report from a canvas board, which reports its own links", () => {
    const harness = createHarness({ canvas: true, ready: true });

    harness.host.receive(link({}));

    expect(harness.onArtifactLink).not.toHaveBeenCalled();
  });
});

describe("canvas navigation on a WebView without URL.canParse", () => {
  it("answers false, without throwing, for a malformed document URL", async () => {
    const harness = createHarness({ canvas: true, ready: false });
    harness.host.receive({
      jsonrpc: "2.0",
      method: "traycer/notifications/document-ready",
      params: { nonce: NONCE, height: 120, url: "not a url" },
    });
    const restoreCanParse = removeUrlCanParse();
    try {
      await expect(
        harness.host.navigateCanvas({ search: "?page=2", hash: "" }),
      ).resolves.toBe(false);
    } finally {
      restoreCanParse();
    }
  });
});
