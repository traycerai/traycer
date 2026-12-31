import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SandboxFrame,
  type SandboxFrameProps,
  type SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import {
  LOAD_TIMEOUT_MS,
  PING_TIMEOUT_MS,
  SANDBOX_SCROLL_GESTURE_EVENT,
  type SandboxBridgeHost,
} from "@/lib/sandbox/bridge-host";
import { ReturnToVideoTileContext } from "@/components/epic-canvas/renderers/return-to-video-tile-context";
import { pictureInPictureTakenOver } from "@/lib/picture-in-picture-return";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  advance,
  flush,
  iframesIn,
  installServedPageHooks,
  onScreen,
  pageIn,
  readSpan,
  runnerHost,
  type ServedPage,
  waitingFrameIn,
} from "./served-page-test-support";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

installServedPageHooks();

const resolveOutsideReference = () => null;

const sources = new Map<number, SandboxSource>();

/** One object per revision: a rerender without a new revision is no reload. */
function artifactSource(revision: number): SandboxSource {
  const known = sources.get(revision);
  if (known !== undefined) return known;
  const source: SandboxSource = {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: "index.html",
    manifest: {
      files: {
        "index.html": {
          sha256: `rev-${revision}`,
          byteLength: 0,
          mediaType: "text/html",
          status: "published",
        },
      },
    },
    readSpan,
    resolveOutsideReference,
  };
  sources.set(revision, source);
  return source;
}

type Retain = NonNullable<SandboxFrameProps["retainWhileReloading"]>;
const primed: Retain = () => Promise.resolve(true);

interface Caller {
  /** Everything the frame handed outward, in order. */
  readonly log: unknown[];
  readonly bridges: (SandboxBridgeHost | null)[];
  readonly refs: (HTMLIFrameElement | null)[];
  readonly props: Omit<
    SandboxFrameProps,
    "source" | "title" | "retainWhileReloading"
  >;
}

function caller(): Caller {
  const log: unknown[] = [];
  const bridges: (SandboxBridgeHost | null)[] = [];
  const refs: (HTMLIFrameElement | null)[] = [];
  return {
    log,
    bridges,
    refs,
    props: {
      kind: "page",
      appName: null,
      networkPolicy: "https-only",
      appCsp: null,
      permissions: [],
      appRequests: null,
      className: "",
      height: null,
      displayMode: "inline",
      pageNavigation: null,
      onRequestTeardown: () => log.push("teardown"),
      onStatus: (status) => log.push(`status:${status}`),
      onSize: (size) => log.push({ size }),
      onPageError: (error) => log.push({ pageError: error.message }),
      onSource: (source) =>
        log.push(
          source?.kind === "artifact"
            ? `source:${source.manifest.files["index.html"].sha256}`
            : "source:null",
        ),
      onBridge: (bridge) => {
        bridges.push(bridge);
        log.push(bridge === null ? "bridge:null" : "bridge");
      },
      ref: (node) => {
        refs.push(node);
        log.push(node === null ? "ref:null" : "ref");
      },
      onDoubleClick: () => log.push("double-click"),
      onTextSelection: () => log.push("text-selection"),
      onCanvasZoom: () => log.push("zoom"),
      onCanvasPan: () => log.push("pan"),
      onRelativeLink: (href) => log.push(`link:${href}`),
      onFileUnavailable: (src) => log.push(`missing:${src.split("/").at(-1)}`),
    },
  };
}

interface FrameSpec {
  readonly title: string;
  readonly revision: number;
  readonly caller: Caller;
  readonly retain: Retain | undefined;
}

function setup(initial: readonly FrameSpec[]) {
  const host = runnerHost();
  const tree = (frames: readonly FrameSpec[]) => (
    <RunnerHostContext.Provider value={host}>
      {frames.map((frame) => (
        <div key={frame.title} data-testid={frame.title}>
          <ReturnToVideoTileContext
            value={() => frame.caller.log.push("return-to-video")}
          >
            <SandboxFrame
              {...frame.caller.props}
              title={frame.title}
              source={artifactSource(frame.revision)}
              retainWhileReloading={frame.retain}
            />
          </ReturnToVideoTileContext>
        </div>
      ))}
    </RunnerHostContext.Provider>
  );
  const view = render(tree(initial));
  return {
    host,
    show: async (frames: readonly FrameSpec[]): Promise<void> => {
      view.rerender(tree(frames));
      await flush();
    },
  };
}

const container = (title: string): HTMLElement => screen.getByTestId(title);
const iframes = (title: string) => iframesIn(container(title));
const waitingFrame = (title: string) => waitingFrameIn(container(title));

const TITLE = "Board";

async function mountBoard(retain: Retain | undefined) {
  const owner = caller();
  const spec = (revision: number, next: Retain | undefined): FrameSpec => ({
    title: TITLE,
    revision,
    caller: owner,
    retain: next,
  });
  const view = setup([spec(1, retain)]);
  await flush();
  const first = pageIn(onScreen(TITLE));
  await first.serve();
  return {
    host: view.host,
    owner,
    first,
    unmount: (): Promise<void> => view.show([]),
    reload: (revision: number): Promise<void> =>
      view.show([spec(revision, retain)]),
  };
}

/**
 * Mounts one served board per title, one at a time so that each `pageIn` plays
 * the mount it was called for.
 */
async function mountServedBoards(titles: readonly string[]) {
  const callers = titles.map(() => caller());
  const specs = (revisions: readonly number[]): FrameSpec[] =>
    revisions.map((revision, index) => ({
      title: titles[index],
      revision,
      caller: callers[index],
      retain: primed,
    }));
  const view = setup([]);
  const pages: ServedPage[] = [];
  for (const [index, title] of titles.entries()) {
    await view.show(specs(titles.slice(0, index + 1).map(() => 1)));
    const page = pageIn(onScreen(title));
    await page.serve();
    pages.push(page);
  }
  return {
    pages,
    show: (revisions: readonly number[]): Promise<void> =>
      view.show(specs(revisions)),
  };
}

type OnCommit = (revision: number, ask: (next: number) => void) => void;

interface PressedOwner {
  readonly retain: Retain | undefined;
  /** What it does in the commit of each revision. */
  readonly onCommit: OnCommit;
}
const nothingMore: OnCommit = () => undefined;

/** A board whose owner a press has load its next revision, as Retry does. */
function PressedBoard({
  owner,
  retain,
  onCommit,
}: PressedOwner & { readonly owner: Caller }) {
  const [revision, setRevision] = useState(1);
  // The frame claims a reload in a layout effect, and its owner's run in the
  // same commit.
  useLayoutEffect(() => {
    onCommit(revision, setRevision);
  }, [onCommit, revision]);
  return (
    <div data-testid={TITLE}>
      <button onClick={() => setRevision((current) => current + 1)}>
        Next revision
      </button>
      <SandboxFrame
        {...owner.props}
        title={TITLE}
        source={artifactSource(revision)}
        retainWhileReloading={retain}
      />
    </div>
  );
}

/**
 * Serves a `PressedBoard`. Only a press shows what can hold a reload up: React
 * draws it ahead of what the page's messages asked for, as it does not a
 * `rerender`.
 */
async function mountPressedBoard(pressed: PressedOwner) {
  const owner = caller();
  render(
    <RunnerHostContext.Provider value={runnerHost()}>
      <PressedBoard owner={owner} {...pressed} />
    </RunnerHostContext.Provider>,
  );
  await flush();
  const first = pageIn(onScreen(TITLE));
  await first.serve();
  return {
    owner,
    first,
    press: (): void => {
      fireEvent.click(screen.getByRole("button", { name: "Next revision" }));
    },
  };
}

/** Serves the page that waits, and has it take the screen and paint. */
async function takeOver(): Promise<void> {
  const next = pageIn(waitingFrame(TITLE));
  await next.serve();
  next.painted();
}

/** The one page left, which is the one of this revision. */
function expectOnlyPageOf(owner: Caller, revision: number): void {
  expect(iframes(TITLE)).toEqual([onScreen(TITLE)]);
  expect(
    owner.log
      .filter(
        (entry) => typeof entry === "string" && entry.startsWith("source:"),
      )
      .at(-1),
  ).toBe(`source:rev-${revision}`);
}

const CANVAS_ELEMENT = {
  marker: 1,
  tid: null,
  tagName: "p",
  selector: "p",
  elementId: null,
  classNames: [],
  textPreview: "hello",
  ariaRole: null,
  accessibleName: null,
  box: { x: 0, y: 0, width: 10, height: 10 },
  computedStyles: [],
  generated: false,
};

/** One of everything a proven page can report to the frame's caller. */
function reportEverything(page: ServedPage): void {
  page.miss("plan.png");
  page.notify("ui/notifications/size-changed", { width: 30, height: 40 });
  page.notify("traycer/canvas/page-error", { message: "boom", stack: null });
  page.notify("traycer/canvas/text-selection", { selection: null });
  page.notify("traycer/canvas/double-click", { element: CANVAS_ELEMENT });
  page.notify("traycer/canvas/zoom", { delta: 10, x: 1, y: 2 });
  page.notify("traycer/canvas/pan", { dx: 3, dy: 4 });
  page.notify("traycer/canvas/relative-link", { href: "next.html" });
  page.notify("traycer/notifications/wheel", { deltaX: 0, deltaY: 20 });
  page.notify("traycer/notifications/scroll-gesture", {
    direction: "toward-end",
  });
  page.notify("ui/notifications/request-teardown", {});
  // A forwarded chord is replayed only for the frame that has the keyboard.
  act(() => page.iframe.focus());
  page.notify("traycer/notifications/shortcut", {
    key: "Escape",
    code: "Escape",
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  });
  page.notify("traycer/notifications/picture-in-picture-entered", {});
  page.notify("traycer/notifications/picture-in-picture-left", {});
  // Last: the confirm it opens would take the chord above as its own Escape.
  page.send({
    jsonrpc: "2.0",
    id: "link-1",
    method: "ui/open-link",
    params: { url: "https://example.invalid/docs" },
  });
}

function appInput(): HTMLInputElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

/** jsdom's `blur()` does nothing on an iframe; a browser's moves to the body. */
function blurAsABrowserDoes(frame: HTMLIFrameElement): void {
  vi.spyOn(frame, "blur").mockImplementation(() => {
    const passing = appInput();
    passing.focus();
    passing.remove();
  });
}

/** The frame takes the keyboard the way a page does: the app's window blurs. */
function takeFocus(frame: HTMLIFrameElement): void {
  act(() => {
    frame.focus();
    window.dispatchEvent(new FocusEvent("blur"));
  });
}

/** Watches the keyboard being handed to `frame`, which jsdom would not show. */
function windowFocusOf(frame: HTMLIFrameElement) {
  const frameWindow = frame.contentWindow;
  if (frameWindow === null) throw new Error("the frame has no window");
  return vi.spyOn(frameWindow, "focus").mockImplementation(() => undefined);
}

/** A frame of the app that the person can type in. */
function frameOnScreen() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  return { frame, focused: windowFocusOf(frame) };
}

/** Two boards whose replacements both wait for as long as the test runs. */
async function mountTwoWaiting() {
  const boards = await mountServedBoards(["A", "B"]);
  await boards.show([2, 2]);
  const first = waitingFrame("A");
  const second = waitingFrame("B");
  return {
    first,
    second,
    focused: [windowFocusOf(first), windowFocusOf(second)],
  };
}

describe("<SandboxFrame /> reload keeping the old page", () => {
  afterEach(() => {
    for (const added of document.querySelectorAll("body > :is(input, iframe)"))
      added.remove();
  });

  it("keeps the old page on screen until the replacement is ready, then presents the element that waited", async () => {
    const { first, reload } = await mountBoard(primed);

    await reload(2);
    expect(onScreen(TITLE)).toBe(first.iframe);
    const next = pageIn(waitingFrame(TITLE));

    next.load();
    await flush();
    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(iframes(TITLE)).toHaveLength(2);

    next.ready();
    await flush();
    expect(onScreen(TITLE)).toBe(next.iframe);
    next.painted();
    expect(iframes(TITLE)).toEqual([next.iframe]);
    expect(first.iframe.isConnected).toBe(false);
  });

  it("covers the new page with the old one, inert and unnamed, until the new one has painted", async () => {
    const { owner, first, reload } = await mountBoard(primed);
    const oldBridge = owner.bridges.at(-1);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();

    // The old one last in the order of the DOM would cover nothing.
    expect(iframes(TITLE)).toEqual([first.iframe, next.iframe]);
    expect(first.iframe.hasAttribute("inert")).toBe(true);
    expect(first.iframe.hasAttribute("title")).toBe(false);
    expect(first.iframe.classList.contains("invisible")).toBe(false);
    expect(first.iframe.classList.contains("absolute")).toBe(true);
    expect(next.iframe.hasAttribute("inert")).toBe(false);
    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(owner.refs.at(-1)).toBe(next.iframe);
    expect(owner.bridges.at(-1)).not.toBeNull();
    expect(owner.bridges.at(-1)).not.toBe(oldBridge);

    next.painted();

    expect(iframes(TITLE)).toEqual([next.iframe]);
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it.each(["the old page", "an app field"] as const)(
    "with the keyboard in %s, only a page that is leaving gives it up",
    async (had) => {
      const { first, reload } = await mountBoard(primed);
      const input = appInput();
      blurAsABrowserDoes(first.iframe);
      act(() => (had === "the old page" ? first.iframe : input).focus());
      await reload(2);
      const next = pageIn(waitingFrame(TITLE));
      await next.serve();

      expect(iframes(TITLE)).toEqual([first.iframe, next.iframe]);
      expect(document.activeElement).toBe(
        had === "the old page" ? document.body : input,
      );
    },
  );

  it("uncovers a page that never reports a paint after a second, and not before", async () => {
    const { first, reload } = await mountBoard(primed);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();

    await advance(999);
    expect(iframes(TITLE)).toEqual([first.iframe, next.iframe]);

    await advance(1);
    expect(iframes(TITLE)).toEqual([next.iframe]);
  });

  it("uncovers at once a page that painted while it waited", async () => {
    const { reload } = await mountBoard(primed);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    // Proven, and painted before the answer that lets it take the screen.
    next.open();
    next.painted();
    await flush();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(iframes(TITLE)).toEqual([next.iframe]);
  });

  it("lets nothing from the leaving page reach the caller, not even a paint", async () => {
    const { owner, first, reload } = await mountBoard(primed);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();
    const gestures: EventTarget[] = [];
    container(TITLE).addEventListener(SANDBOX_SCROLL_GESTURE_EVENT, (event) => {
      if (event.target !== null) gestures.push(event.target);
    });
    const before = owner.log.length;

    reportEverything(first);
    first.painted();
    // A load it was not asked for, which the page on screen reports.
    first.load();
    await flush();

    expect(iframes(TITLE)).toEqual([first.iframe, next.iframe]);
    expect(owner.log.slice(before)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gestures).toEqual([]);

    next.painted();
    await flush();

    expect(first.iframe.isConnected).toBe(false);
    expect(owner.log.slice(before)).toEqual([]);
  });

  it.each(["the paint", "the limit"] as const)(
    "holds a further edit's page back until %s, under one old page at most",
    async (uncovered) => {
      const { first, reload } = await mountBoard(primed);
      await reload(2);
      const second = pageIn(waitingFrame(TITLE));
      await second.serve();

      await reload(3);
      const newest = iframes(TITLE)[2];
      const third = pageIn(newest);
      await third.serve();
      await advance(999);

      expect(iframes(TITLE)).toEqual([first.iframe, second.iframe, newest]);
      expect(onScreen(TITLE)).toBe(second.iframe);

      if (uncovered === "the paint") second.painted();
      else await advance(1);
      await flush();

      expect(onScreen(TITLE)).toBe(newest);
      expect(iframes(TITLE)).toEqual([second.iframe, newest]);

      if (uncovered === "the paint") third.painted();
      else await advance(1_000);

      expect(iframes(TITLE)).toEqual([newest]);
    },
  );

  it.each<{
    readonly name: string;
    readonly retain: Retain;
    readonly drive: (page: ServedPage) => Promise<void>;
  }>([
    {
      name: "never loads",
      retain: primed,
      drive: () => Promise.resolve(),
    },
    {
      name: "is ready but never loaded",
      retain: primed,
      drive: async (page) => {
        page.ready();
        await flush();
      },
    },
    {
      name: "is loaded and ready but could not be primed",
      retain: () => Promise.resolve(false),
      drive: (page) => page.serve(),
    },
  ])("does not swap while the replacement $name", async ({ retain, drive }) => {
    const { owner, first, reload } = await mountBoard(retain);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    const before = owner.log.length;

    await drive(next);
    await advance(LOAD_TIMEOUT_MS * 40);

    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(waitingFrame(TITLE)).toBe(next.iframe);
    expect(owner.log.slice(before)).toEqual([]);
  });

  it("asks a replacement that could not be primed again, and presents it then", async () => {
    let asks = 0;
    const { first, reload } = await mountBoard(() => {
      asks += 1;
      return Promise.resolve(asks > 1);
    });
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));

    await next.serve();
    expect(onScreen(TITLE)).toBe(first.iframe);

    await advance(1_000);
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it("presents a replacement that crashed, and says so after handing over its bridge", async () => {
    const { owner, reload } = await mountBoard(primed);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    const before = owner.log.length;

    next.crash();
    await flush();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(iframes(TITLE)).toEqual([next.iframe]);
    expect(owner.log.slice(before)).toEqual([
      "source:null",
      "ref:null",
      "bridge:null",
      "source:rev-2",
      "ref",
      "bridge",
      "status:crashed",
    ]);
  });

  it("uncovers at once a page that crashes while it is still covered", async () => {
    const { owner, reload } = await mountBoard(primed);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();
    expect(iframes(TITLE)).toHaveLength(2);

    // A load the page was not asked for.
    next.load();
    await flush();

    expect(owner.log).toContain("status:crashed");
    expect(iframes(TITLE)).toEqual([next.iframe]);
  });

  it("drops the old page and reloads in place when a covered page crashes with a further edit waiting", async () => {
    const { first, reload } = await mountBoard(primed);
    await reload(2);
    const second = pageIn(waitingFrame(TITLE));
    await second.serve();
    await reload(3);
    const third = iframes(TITLE)[2];

    // A load the page was not asked for.
    second.load();
    await flush();

    for (const gone of [first.iframe, second.iframe, third])
      expect(gone.isConnected).toBe(false);
    expect(iframes(TITLE)).toEqual([onScreen(TITLE)]);
  });

  it("takes a page that is turned away as its replacement takes its place off the screen at once", async () => {
    const accepted = Promise.withResolvers<boolean>();
    const { owner, first, reload } = await mountBoard(() => accepted.promise);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();
    const before = owner.log.length;

    await act(async () => {
      accepted.resolve(true);
      // The waiting frame hears first, so what follows joins the update that
      // swaps the pages.
      await accepted.promise;
      expect(onScreen(TITLE)).toBe(first.iframe);
      first.load();
    });

    // No time has passed, so the limit on a covering page has not run.
    expect(owner.log.slice(before)).toContain("status:crashed");
    expect(iframes(TITLE)).toEqual([next.iframe]);
  });

  it("lets nothing from the waiting page reach the caller", async () => {
    const pending: Retain = () => new Promise<boolean>(() => undefined);
    const { owner, first, reload } = await mountBoard(pending);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    const before = owner.log.length;
    const bridge = owner.bridges.at(-1);
    const gestures: EventTarget[] = [];
    screen
      .getByTestId(TITLE)
      .addEventListener(SANDBOX_SCROLL_GESTURE_EVENT, (event) => {
        if (event.target !== null) gestures.push(event.target);
      });
    await next.serve();
    const replayed = (event: KeyboardEvent): void => {
      owner.log.push(`key:${event.key}`);
    };
    window.addEventListener("keydown", replayed, true);

    reportEverything(next);
    await flush();

    expect(owner.log.slice(before)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gestures).toEqual([]);
    expect(owner.refs.at(-1)).toBe(first.iframe);
    expect(owner.bridges.at(-1)).toBe(bridge);
    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(pictureInPictureTakenOver()).toBe(false);

    // The same messages from the page on screen do get through.
    reportEverything(first);
    await flush();
    expect(owner.log.slice(before)).toEqual([
      "missing:plan.png",
      { size: { width: 30, height: 40 } },
      { pageError: "boom" },
      "text-selection",
      "double-click",
      "zoom",
      "pan",
      "link:next.html",
      "teardown",
      "key:Escape",
      "return-to-video",
    ]);
    expect(pictureInPictureTakenOver()).toBe(true);
    expect(gestures).toEqual([first.iframe, first.iframe]);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    window.removeEventListener("keydown", replayed, true);
  });

  it("hands over source, frame, bridge and what the waiting page reported, in order and once", async () => {
    const answer: { resolve: (value: boolean) => void } = {
      resolve: () => undefined,
    };
    const { owner, reload } = await mountBoard(
      () =>
        new Promise<boolean>((resolve) => {
          answer.resolve = resolve;
        }),
    );
    const oldBridge = owner.bridges.at(-1);
    await reload(2);
    const next = pageIn(waitingFrame(TITLE));
    await next.serve();
    next.notify("ui/notifications/size-changed", { width: 1, height: 2 });
    next.notify("ui/notifications/size-changed", { width: 30, height: 40 });
    next.notify("traycer/canvas/page-error", { message: "boom", stack: null });
    for (const path of ["plan.png", "icon.png", "plan.png"]) next.miss(path);
    const before = owner.log.length;

    await act(async () => {
      answer.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    // The sign of life asked of a page as it comes on screen.
    next.answer();
    await advance(LOAD_TIMEOUT_MS);

    expect(owner.log.slice(before)).toEqual([
      "source:null",
      "ref:null",
      "bridge:null",
      "source:rev-2",
      "ref",
      "bridge",
      "status:ready",
      { size: { width: 30, height: 40 } },
      { pageError: "boom" },
      "missing:plan.png",
      "missing:icon.png",
    ]);
    expect(owner.refs.at(-1)).toBe(next.iframe);
    expect(owner.bridges.at(-1)).not.toBeNull();
    expect(owner.bridges.at(-1)).not.toBe(oldBridge);
  });

  it("keeps at most four old pages at once, and gives a finished one's place to the next", async () => {
    const titles = ["One", "Two", "Three", "Four", "Five"];
    const { show } = await mountServedBoards(titles);
    const firsts = titles.map((title) => onScreen(title));

    // Four reload one at a time, so each newest mount is the one just asked for.
    const revisions = [1, 1, 1, 1, 1];
    const replacements: ServedPage[] = [];
    for (const index of [0, 1, 2, 3]) {
      revisions[index] = 2;
      await show(revisions);
      expect(onScreen(titles[index])).toBe(firsts[index]);
      replacements.push(pageIn(waitingFrame(titles[index])));
    }

    revisions[4] = 2;
    await show(revisions);
    expect(firsts[4].isConnected).toBe(false);
    expect(iframes("Five")).toHaveLength(1);
    const fifth = onScreen("Five");
    await pageIn(fifth).serve();

    await replacements[0].serve();
    expect(onScreen("One")).toBe(replacements[0].iframe);
    replacements[0].painted();

    revisions[4] = 3;
    await show(revisions);
    expect(onScreen("Five")).toBe(fifth);
    waitingFrame("Five");
  });

  it("counts a page that is leaving among the four", async () => {
    const titles = ["One", "Two", "Three", "Four", "Five"];
    const { pages, show } = await mountServedBoards(titles);
    await show([2, 1, 1, 1, 1]);
    const replacement = pageIn(waitingFrame("One"));
    await replacement.serve();
    expect(iframes("One")).toEqual([pages[0].iframe, replacement.iframe]);

    await show([2, 2, 2, 2, 1]);
    for (const title of titles.slice(1, 4)) waitingFrame(title);
    await show([2, 2, 2, 2, 2]);

    expect(pages[4].iframe.isConnected).toBe(false);
    const fifth = onScreen("Five");
    expect(iframes("Five")).toEqual([fifth]);

    await pageIn(fifth).serve();
    replacement.painted();
    await show([2, 2, 2, 2, 3]);

    expect(onScreen("Five")).toBe(fifth);
    waitingFrame("Five");
  });

  it("leaves no timer and gives back its place when unmounted while a page is leaving", async () => {
    const { reload } = await mountBoard(primed);
    await reload(2);
    await pageIn(waitingFrame(TITLE)).serve();
    expect(iframes(TITLE)).toHaveLength(2);

    // Unmounts without moving the clock, which would run what is due.
    cleanup();

    expect(vi.getTimerCount()).toBe(0);
    const titles = ["One", "Two", "Three", "Four"];
    const { show } = await mountServedBoards(titles);
    await show([2, 2, 2, 2]);
    for (const title of titles) waitingFrame(title);
  });

  it("gives back the place of a frame whose page on screen crashed during an overlap", async () => {
    const titles = ["One", "Two", "Three", "Four", "Five"];
    const { pages, show } = await mountServedBoards(titles);
    await show([2, 2, 2, 2, 1]);
    for (const title of titles.slice(0, 4)) waitingFrame(title);

    // A load the page was not asked for.
    pages[0].load();
    await flush();
    await show([2, 2, 2, 2, 2]);

    expect(onScreen("Five")).toBe(pages[4].iframe);
    waitingFrame("Five");
  });

  it("gives back the place of a frame unmounted during an overlap", async () => {
    const titles = ["One", "Two", "Three", "Four"];
    const { show } = await mountServedBoards(titles);
    await show([2, 2, 2, 2]);
    for (const title of titles) waitingFrame(title);

    await show([]);
    const later = await mountServedBoards(["Later"]);
    const first = onScreen("Later");
    await later.show([2]);

    expect(onScreen("Later")).toBe(first);
    waitingFrame("Later");
  });

  it("replaces a page that has not reported ready in place", async () => {
    const owner = caller();
    const spec = (revision: number): FrameSpec => ({
      title: TITLE,
      revision,
      caller: owner,
      retain: primed,
    });
    const view = setup([spec(1)]);
    await flush();
    const first = onScreen(TITLE);
    pageIn(first).load();

    await view.show([spec(2)]);

    expect(first.isConnected).toBe(false);
    expect(iframes(TITLE)).toEqual([onScreen(TITLE)]);
  });

  it("relays no press for the waiting frame taking the focus, and one for the frame on screen", async () => {
    const { first, reload } = await mountBoard(primed);
    await reload(2);
    const waiting = waitingFrame(TITLE);
    let presses = 0;
    container(TITLE).addEventListener("pointerdown", () => {
      presses += 1;
    });

    act(() => waiting.focus());
    act(() => {
      window.dispatchEvent(new FocusEvent("blur"));
    });
    expect(document.activeElement).toBe(waiting);
    expect(presses).toBe(0);

    act(() => first.iframe.focus());
    presses = 0;
    act(() => {
      window.dispatchEvent(new FocusEvent("blur"));
    });
    expect(presses).toBe(1);
  });

  /** A board whose replacement waits for as long as the test runs. */
  async function mountWaiting() {
    const board = await mountBoard(() => new Promise<boolean>(() => undefined));
    await board.reload(2);
    return { ...board, waiting: waitingFrame(TITLE) };
  }

  it("gives the focus back to the app field the waiting page took it from, once per take", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());
    const refocused = vi.spyOn(input, "focus");

    for (let take = 1; take <= 3; take += 1) {
      takeFocus(waiting);
      await advance(0);
      expect(document.activeElement).toBe(input);
      expect(refocused).toHaveBeenCalledTimes(take);
    }

    await advance(10_000);
    expect(refocused).toHaveBeenCalledTimes(3);
  });

  it("leaves the focus on nothing when nothing had it, not on a field left earlier", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());
    act(() => input.blur());
    // Left in an earlier task than the take.
    await advance(0);
    blurAsABrowserDoes(waiting);

    takeFocus(waiting);
    await advance(0);

    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus on nothing when the field that had it is gone", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());

    blurAsABrowserDoes(waiting);

    takeFocus(waiting);
    input.remove();
    await advance(0);

    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus the page on screen took where it is", async () => {
    const { first } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());

    takeFocus(first.iframe);
    await advance(0);

    expect(document.activeElement).toBe(first.iframe);
  });

  it.each([
    { began: "an app field", inOtherFrameAtStart: false },
    { began: "that frame, then an app field", inOtherFrameAtStart: true },
  ])(
    "takes the keyboard back for another frame it went into after a wait that began in $began",
    async ({ inOtherFrameAtStart }) => {
      const { frame: other, focused } = frameOnScreen();
      const input = appInput();
      const { reload } = await mountBoard(
        () => new Promise<boolean>(() => undefined),
      );
      act(() => (inOtherFrameAtStart ? other : input).focus());
      await reload(2);
      const waiting = waitingFrame(TITLE);
      if (inOtherFrameAtStart) {
        act(() => input.focus());
        // Long enough for the check begun with the wait to end.
        await advance(100);
      }
      takeFocus(other);

      // Frame to frame: the app's window hears nothing of it.
      act(() => waiting.focus());
      await advance(100);

      expect(focused).toHaveBeenCalled();
    },
  );

  it("gives the focus back only after a moment to a page that has taken it 50 times", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());
    const refocused = vi.spyOn(input, "focus");

    for (let take = 1; take <= 50; take += 1) {
      takeFocus(waiting);
      await advance(0);
      expect(refocused).toHaveBeenCalledTimes(take);
    }

    for (let take = 51; take <= 53; take += 1) {
      takeFocus(waiting);
      await advance(0);
      expect(document.activeElement).toBe(waiting);
      await advance(100);
      expect(document.activeElement).toBe(input);
      expect(refocused).toHaveBeenCalledTimes(take);
    }
  });

  it.each(["an app field", "nothing"] as const)(
    "gives the focus back to %s after one waiting page took it from another",
    async (had) => {
      const { first, second, focused } = await mountTwoWaiting();
      blurAsABrowserDoes(first);
      blurAsABrowserDoes(second);
      const input = appInput();
      if (had === "an app field") act(() => input.focus());
      const holder = had === "an app field" ? input : document.body;

      takeFocus(first);
      // Frame to frame, before the focus could be given back.
      act(() => second.focus());
      await advance(100);
      expect(document.activeElement).toBe(holder);

      await advance(1_000);
      for (const spy of focused) expect(spy).not.toHaveBeenCalled();
    },
  );

  it("hands the keyboard back to the frame on screen that had it, whichever waiting page takes it", async () => {
    const other = frameOnScreen();
    act(() => other.frame.focus());
    const { first, second, focused } = await mountTwoWaiting();

    for (const taker of [first, second]) {
      other.focused.mockClear();
      act(() => taker.focus());
      await advance(100);
      expect(other.focused).toHaveBeenCalled();
    }

    for (const spy of focused) expect(spy).not.toHaveBeenCalled();
  });

  it("hands the keyboard to a frame on screen that got it after a waiting page had taken it", async () => {
    const { waiting } = await mountWaiting();
    const other = frameOnScreen();
    const input = appInput();
    act(() => input.focus());

    takeFocus(waiting);
    act(() => other.frame.focus());
    await advance(100);
    act(() => waiting.focus());
    await advance(100);

    expect(other.focused).toHaveBeenCalled();
  });

  it("leaves the focus on nothing when the field that had it can no longer take it", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());
    blurAsABrowserDoes(waiting);

    takeFocus(waiting);
    input.disabled = true;
    await advance(0);

    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus on the page that took the screen as its focus was to be returned", async () => {
    const owner = caller();
    let focusOnReady = false;
    const focusing: Caller = {
      ...owner,
      props: {
        ...owner.props,
        onStatus: (status) => {
          if (!focusOnReady || status !== "ready") return;
          owner.refs.at(-1)?.focus();
          // The browser may run a due timer before the frame's waiting ends.
          vi.advanceTimersByTime(0);
        },
      },
    };
    const swap: ((value: boolean) => void)[] = [];
    const spec = (revision: number): FrameSpec => ({
      title: TITLE,
      revision,
      caller: focusing,
      retain: () =>
        new Promise<boolean>((resolve) => {
          swap.push(resolve);
        }),
    });
    const view = setup([spec(1)]);
    await flush();
    await pageIn(onScreen(TITLE)).serve();
    await view.show([spec(2)]);
    const next = pageIn(waitingFrame(TITLE));
    next.open();
    await flush();
    const input = appInput();
    act(() => input.focus());
    focusOnReady = true;

    takeFocus(next.iframe);
    await act(async () => {
      swap.at(-1)?.(true);
      await Promise.resolve();
    });
    expect(onScreen(TITLE)).toBe(next.iframe);
    await advance(0);

    expect(document.activeElement).toBe(next.iframe);
  });

  it("leaves no timer behind when unmounted as the focus was to be returned", async () => {
    const { waiting } = await mountWaiting();
    const input = appInput();
    act(() => input.focus());
    // jsdom's own timer for a focused input.
    await advance(0);

    takeFocus(waiting);
    // Unmounts without moving the clock, which would run what is due.
    cleanup();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the keyboard on the new page when the caller focuses it at the swap", async () => {
    const owner = caller();
    let focusOnReady = false;
    const focusing: Caller = {
      ...owner,
      props: {
        ...owner.props,
        onStatus: (status) => {
          if (!focusOnReady || status !== "ready") return;
          owner.refs.at(-1)?.focus();
          // The browser blurs the app's window within the same call.
          window.dispatchEvent(new FocusEvent("blur"));
        },
      },
    };
    const spec = (revision: number): FrameSpec => ({
      title: TITLE,
      revision,
      caller: focusing,
      retain: primed,
    });
    const view = setup([spec(1)]);
    await flush();
    await pageIn(onScreen(TITLE)).serve();
    await view.show([spec(2)]);
    const next = pageIn(waitingFrame(TITLE));
    // So that a return of the focus would show.
    blurAsABrowserDoes(next.iframe);
    focusOnReady = true;

    await next.serve();
    await advance(1_000);

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(document.activeElement).toBe(next.iframe);
  });

  it.each(["the swap", "unmounting", "an app field takes the focus"] as const)(
    "takes the keyboard back for a focused page on screen, until %s",
    async (end) => {
      const swap: ((value: boolean) => void)[] = [];
      const { first, reload, unmount } = await mountBoard(
        () =>
          new Promise<boolean>((resolve) => {
            swap.push(resolve);
          }),
      );
      const frameWindow = first.iframe.contentWindow;
      if (frameWindow === null) throw new Error("the frame has no window");
      // Kept past the frame's removal, so a check left running is still seen.
      Object.defineProperty(first.iframe, "contentWindow", {
        value: frameWindow,
      });
      const focused = vi
        .spyOn(frameWindow, "focus")
        .mockImplementation(() => undefined);
      act(() => first.iframe.focus());
      await reload(2);
      const next = pageIn(waitingFrame(TITLE));

      // Frame to frame: the app's window hears nothing of it.
      act(() => next.iframe.focus());
      await advance(100);
      expect(focused).toHaveBeenCalled();

      if (end === "the swap") {
        await next.serve();
        await act(async () => {
          swap.at(-1)?.(true);
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(onScreen(TITLE)).toBe(next.iframe);
      } else if (end === "unmounting") {
        await unmount();
        // With nothing focused, a check left running would call nothing.
        expect(vi.getTimerCount()).toBe(0);
      } else {
        const input = appInput();
        act(() => input.focus());
        takeFocus(next.iframe);
        await advance(0);
        expect(document.activeElement).toBe(input);
      }
      focused.mockClear();
      await advance(1_000);

      expect(focused).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "answers", answers: true },
    { name: "stays silent", answers: false },
  ])(
    "checks a replacement's health only once it is on screen, where it $name",
    async ({ answers }) => {
      const swap: ((value: boolean) => void)[] = [];
      const { owner, first, reload } = await mountBoard(
        () =>
          new Promise<boolean>((resolve) => {
            swap.push(resolve);
          }),
      );
      await reload(2);
      const next = pageIn(waitingFrame(TITLE));
      const before = owner.log.length;
      next.open();
      await flush();

      await advance(PING_TIMEOUT_MS * 3);
      expect(onScreen(TITLE)).toBe(first.iframe);
      expect(owner.log.slice(before)).toEqual([]);

      const sent = next.requests.length;
      await act(async () => {
        swap.at(-1)?.(true);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(onScreen(TITLE)).toBe(next.iframe);
      const pings = next.requests
        .slice(sent)
        .filter(({ method }) => method === "ping");
      expect(pings).toHaveLength(1);
      if (answers) next.reply(pings[0].id);

      await advance(PING_TIMEOUT_MS - 1);
      expect(owner.log).not.toContain("status:crashed");
      await advance(1);
      expect(owner.log.includes("status:crashed")).toBe(!answers);
    },
  );

  it("reports a failed replacement registration as unreachable", async () => {
    const { host, owner, first, reload } = await mountBoard(primed);
    const bridge = host.sandboxArtifacts;
    if (bridge === null) throw new Error("the host serves no artifacts");
    const onDocumentRead = vi.fn();
    Object.assign(owner.props, { onDocumentRead });
    vi.spyOn(bridge, "register").mockRejectedValue(new Error("refused"));
    const before = owner.log.length;

    await reload(2);

    expect(first.iframe.isConnected).toBe(false);
    expect(iframes(TITLE)).toEqual([]);
    expect(owner.log.slice(before)).not.toContain("status:crashed");
    expect(onDocumentRead).toHaveBeenLastCalledWith("unreachable");
  });

  it("replaces the waiting page on a newer source, ignoring the earlier one's late answer", async () => {
    const answers: ((value: boolean) => void)[] = [];
    const { first, reload } = await mountBoard(
      () =>
        new Promise<boolean>((resolve) => {
          answers.push(resolve);
        }),
    );
    await reload(2);
    const second = pageIn(waitingFrame(TITLE));
    await second.serve();
    expect(answers).toHaveLength(1);

    await reload(3);
    const third = waitingFrame(TITLE);
    expect(third).not.toBe(second.iframe);
    expect(second.iframe.isConnected).toBe(false);

    await act(async () => {
      answers[0](true);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(waitingFrame(TITLE)).toBe(third);
  });

  it("replaces the page at once when nothing asks to keep it", async () => {
    const { owner, first, reload } = await mountBoard(undefined);
    const before = owner.log.length;

    await reload(2);

    expect(first.iframe.isConnected).toBe(false);
    expect(iframes(TITLE)).toHaveLength(1);
    expect(owner.log.slice(before)).toEqual([
      "ref:null",
      "source:null",
      "status:disposed",
      "bridge:null",
      "source:rev-2",
      "ref",
      "bridge",
    ]);
  });
});

// A paint and a crash each tell the frame that no page covers this one any more,
// also when none did.
describe("<SandboxFrame /> reload that a press asks for", () => {
  it("replaces a page that has only painted while four others hold every overlap", async () => {
    const titles = ["One", "Two", "Three", "Four"];
    const others = await mountServedBoards(titles);
    await others.show([2, 2, 2, 2]);
    for (const title of titles) waitingFrame(title);
    const { owner, first, press } = await mountPressedBoard({
      retain: primed,
      onCommit: nothingMore,
    });
    first.painted();

    press();
    await flush();

    expect(first.iframe.isConnected).toBe(false);
    expect(iframes(TITLE)).toEqual([onScreen(TITLE)]);
    expect(owner.log).toContain("source:rev-2");
  });

  it.each(["painted", "crashed"] as const)(
    "replaces a page that has %s, in place, when nothing asks to keep it",
    async (report) => {
      const { owner, first, press } = await mountPressedBoard({
        retain: undefined,
        onCommit: nothingMore,
      });
      if (report === "painted") first.painted();
      // A load that the page was not asked for has it turned away.
      else first.load();
      expect(owner.log.includes("status:crashed")).toBe(report === "crashed");

      press();
      await flush();

      expect(first.iframe.isConnected).toBe(false);
      expect(iframes(TITLE)).toEqual([onScreen(TITLE)]);
      expect(owner.log).toContain("source:rev-2");
    },
  );
});

describe("<SandboxFrame /> reload asked again before it is done", () => {
  it("ends on the page asked for last by two presses at once", async () => {
    const { owner, press } = await mountPressedBoard({
      retain: primed,
      onCommit: nothingMore,
    });

    press();
    press();
    await flush();
    await takeOver();

    expectOnlyPageOf(owner, 3);
  });

  it("ends on the page its owner asks for in the commit that claims the reload", async () => {
    const { owner, press } = await mountPressedBoard({
      retain: primed,
      onCommit: (revision, ask) => {
        if (revision === 2) ask(3);
      },
    });

    press();
    await flush();
    await takeOver();

    expectOnlyPageOf(owner, 3);
  });

  it("ends on the page a further press asks for while the replacement loads out of sight", async () => {
    const { owner, press } = await mountPressedBoard({
      retain: primed,
      onCommit: nothingMore,
    });
    press();
    await flush();
    waitingFrame(TITLE);

    press();
    await flush();
    await takeOver();

    expectOnlyPageOf(owner, 3);
  });

  it("ends on the page asked for last by two presses at once, in place while every overlap is taken", async () => {
    const titles = ["One", "Two", "Three", "Four"];
    const others = await mountServedBoards(titles);
    await others.show([2, 2, 2, 2]);
    for (const title of titles) waitingFrame(title);
    const { owner, press } = await mountPressedBoard({
      retain: primed,
      onCommit: nothingMore,
    });

    press();
    press();
    await flush();

    expectOnlyPageOf(owner, 3);
  });
});
