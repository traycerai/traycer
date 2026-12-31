import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving";
import { LOAD_TIMEOUT_MS, PING_TIMEOUT_MS } from "@/lib/sandbox/bridge-host";
import type { CanvasMode } from "@/lib/sandbox/canvas-bridge";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  advance,
  flush,
  iframesIn,
  installServedPageHooks,
  onScreen,
  pageIn,
  type PageRequest,
  readSpan,
  runnerHost,
  waitingFrameIn,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { CanvasBoardFrame, type CanvasFrameEvents } from "../canvas-frame";
import {
  CanvasNodeContext,
  type CanvasNodeActions,
} from "../canvas-node-context";

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

installServedPageHooks();

const BOARD = "boards/a.html";
const TITLE = "Board A";

/** A manifest head: the board's own bytes plus a sibling file other writes move. */
function artifactSource(
  entrySha256: string,
  siblingSha256: string,
  extraFiles: Record<string, string>,
): SandboxSource {
  const file = (sha256: string) => ({
    sha256,
    byteLength: 0,
    mediaType: "text/html",
    status: "published" as const,
  });
  const manifest: ArtifactManifest = {
    files: {
      [BOARD]: file(entrySha256),
      "boards/b.html": file(siblingSha256),
      ...Object.fromEntries(
        Object.entries(extraFiles).map(([path, sha]) => [path, file(sha)]),
      ),
    },
  };
  return {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: BOARD,
    manifest,
    readSpan,
    resolveOutsideReference: () => null,
  };
}

/** What the app asked of a page, without the nonce and the ping. */
function asked(requests: readonly PageRequest[]): unknown[] {
  return requests
    .filter(({ method }) => method !== "ping")
    .map(({ method, params }) => ({
      method,
      params: Object.fromEntries(
        Object.entries(params).filter(([key]) => key !== "nonce"),
      ),
    }));
}

function commenting(): CanvasNodeActions {
  return {
    viewOnly: false,
    selectionEnabled: true,
    panMode: false,
    onAddError: () => undefined,
    sourceForBoard: () => null,
    frameEvents: null,
    renameBoard: () => undefined,
    startPlay: () => undefined,
    stopPlay: () => undefined,
    playingBoard: BOARD,
    commentMode: true,
    fullscreenPath: null,
    navigation: {},
    resize: () => undefined,
    setNoteText: () => undefined,
    removeNote: () => undefined,
    updateNote: () => undefined,
    editingNote: null,
    setEditingNote: () => undefined,
    growNoteHeight: () => undefined,
    fitBoardHeight: () => undefined,
    fullscreen: () => undefined,
    textHistory: {
      recordText: () => undefined,
      settleText: () => undefined,
    },
  };
}

describe("<CanvasBoardFrame /> reloads", () => {
  const host = runnerHost();
  const events: CanvasFrameEvents = {
    onBridge: () => undefined,
    onStatus: () => undefined,
    onEditPointer: () => undefined,
  };

  interface BoardOptions {
    readonly mode: CanvasMode;
    readonly actions: CanvasNodeActions | null;
  }
  const EDITING: BoardOptions = { mode: "edit", actions: null };

  function tree(
    source: SandboxSource,
    frameEvents: CanvasFrameEvents,
    navigation: { search: string; hash: string; visit: number } | undefined,
    options: BoardOptions,
  ) {
    return (
      <RunnerHostContext.Provider value={host}>
        <CanvasNodeContext.Provider value={options.actions}>
          <CanvasBoardFrame
            path={BOARD}
            title={TITLE}
            source={source}
            events={frameEvents}
            fullscreen={false}
            mode={options.mode}
            navigation={navigation}
          />
        </CanvasNodeContext.Provider>
      </RunnerHostContext.Provider>
    );
  }

  /** Mounts the board and serves its first document. */
  async function mountBoard(
    source: SandboxSource,
    frameEvents: CanvasFrameEvents,
    navigation: { search: string; hash: string; visit: number } | undefined,
    options: BoardOptions,
  ) {
    const view = render(tree(source, frameEvents, navigation, options));
    await flush();
    const first = pageIn(onScreen(TITLE));
    await first.serve();
    return {
      first,
      show: async (
        next: SandboxSource,
        nextOptions: BoardOptions,
      ): Promise<void> => {
        view.rerender(tree(next, frameEvents, navigation, nextOptions));
        await flush();
      },
      rerender: view.rerender,
    };
  }

  /** Serves the replacement, which then takes the screen. */
  async function serveReplacement(previous: HTMLIFrameElement): Promise<void> {
    await flush();
    const replacement = waitingFrameIn(document.body);
    expect(onScreen(TITLE)).toBe(previous);
    const page = pageIn(replacement);
    await page.serve();
    expect(onScreen(TITLE)).toBe(replacement);
    page.painted();
    expect(iframesIn(document.body)).toEqual([replacement]);
  }

  it("keeps the mounted document when only another file moved the manifest head, and replaces it when the board's own bytes changed", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );

    await show(artifactSource("entry-1", "sibling-2", {}), EDITING);
    expect(iframesIn(document.body)).toEqual([first.iframe]);

    await show(artifactSource("entry-2", "sibling-2", {}), EDITING);
    await serveReplacement(first.iframe);
  });

  it("replaces the document when a non-html file under boards/ changed, since the board may read it", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-1" }),
      events,
      undefined,
      EDITING,
    );

    await show(
      artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-2" }),
      EDITING,
    );

    await serveReplacement(first.iframe);
  });

  it("remounts instead of navigating the stale document when a query change arrives after an in-place adoption", async () => {
    const adopting: CanvasFrameEvents = {
      ...events,
      sourceAdopted: () => true,
    };
    const { first, show, rerender } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      adopting,
      undefined,
      EDITING,
    );

    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    expect(iframesIn(document.body)).toEqual([first.iframe]);

    rerender(
      tree(
        artifactSource("entry-2", "sibling-1", {}),
        adopting,
        { search: "?v=2", hash: "", visit: 1 },
        EDITING,
      ),
    );
    await serveReplacement(first.iframe);
    expect(
      first.requests.filter(
        ({ method }) => method === "traycer/canvas/navigate",
      ),
    ).toEqual([]);
  });

  function navigationsAsked(requests: readonly PageRequest[]): number {
    return requests.filter(({ method }) => method === "traycer/canvas/navigate")
      .length;
  }

  it("gives the replacement the board's mode, cover and navigation, and swaps without navigating it again", async () => {
    const playing: BoardOptions = { mode: "play", actions: commenting() };
    const navigation = { search: "?step=2", hash: "#top", visit: 1 };
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      navigation,
      playing,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), playing);
    const next = pageIn(waitingFrameIn(document.body));

    next.open();
    await flush();
    const primed = next.answer();
    await flush();

    expect(asked(primed)).toEqual([
      { method: "traycer/canvas/set-mode", params: { mode: "play" } },
      { method: "traycer/canvas/set-covered", params: { covered: true } },
      {
        method: "traycer/canvas/navigate",
        params: { search: "?step=2", hash: "#top", visit: 1 },
      },
    ]);
    // Primed, but the document the query navigation loads is not there yet.
    expect(onScreen(TITLE)).toBe(first.iframe);

    next.follow(primed);
    await flush();
    const again = next.answer();
    // The document the query loaded is a new one: it needs the mode and cover,
    // and is already where the navigation asks. Ahead of them is the scroll
    // position sent to the document it replaced.
    expect(asked(again)).toEqual([
      {
        method: "traycer/canvas/scroll-to",
        params: { x: 0, y: 0, lists: [] },
      },
      { method: "traycer/canvas/set-mode", params: { mode: "play" } },
      { method: "traycer/canvas/set-covered", params: { covered: true } },
    ]);
    await flush();
    while (next.answer().length > 0) await flush();

    expect(onScreen(TITLE)).toBe(next.iframe);
    // None for the second document, and none for taking the screen.
    expect(navigationsAsked(next.requests)).toBe(1);
  });

  it("asks the replacement to navigate again when it refused, and swaps once it has", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      { search: "?step=2", hash: "", visit: 1 },
      EDITING,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));
    next.open();
    await flush();
    // Everything but the navigation, which goes unanswered: a refusal.
    for (const { id, method } of next.requests)
      if (method !== "traycer/canvas/navigate") next.reply(id);
    await advance(PING_TIMEOUT_MS);
    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(navigationsAsked(next.requests)).toBe(1);

    const refused = next.requests.length;
    // The wait before a replacement that could not be primed is asked again.
    await advance(1_000);
    expect(navigationsAsked(next.requests)).toBe(2);

    const retried = next.requests.slice(refused);
    for (const { id } of retried) next.reply(id);
    next.follow(retried);
    await flush();
    while (next.answer().length > 0) await flush();
    expect(onScreen(TITLE)).toBe(next.iframe);

    await advance(1_000);
    expect(navigationsAsked(next.requests)).toBe(2);
  });

  it("navigates the replacement once when the page spells the query differently from the board", async () => {
    const { rerender } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    // The page compares this with its own percent-encoded `location.search`,
    // so it reloads every time it is asked.
    const navigation = { search: "?q=a b", hash: "", visit: 1 };
    rerender(
      tree(
        artifactSource("entry-2", "sibling-1", {}),
        events,
        navigation,
        EDITING,
      ),
    );
    await flush();
    const next = pageIn(waitingFrameIn(document.body));

    next.open();
    await flush();
    // Bounded: a page asked again after every reload never settles.
    for (let round = 0; round < 5; round += 1) {
      next.follow(next.answer());
      await flush();
    }

    expect(navigationsAsked(next.requests)).toBe(1);
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it("keeps the old page when the document its navigation loads never reports ready", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      { search: "?step=2", hash: "", visit: 1 },
      EDITING,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));
    next.open();
    await flush();
    next.answer();

    next.load();
    await advance(LOAD_TIMEOUT_MS * 2);

    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(waitingFrameIn(document.body)).toBe(next.iframe);
  });

  it("does not swap on answers to a mode the board has since left", async () => {
    const playing: BoardOptions = { mode: "play", actions: null };
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));
    next.open();
    await flush();
    const forEdit = next.requests.length;

    await show(artifactSource("entry-2", "sibling-1", {}), playing);
    for (const { id } of next.requests.slice(0, forEdit)) next.reply(id);
    await flush();

    expect(onScreen(TITLE)).toBe(first.iframe);
    expect(asked(next.requests.slice(forEdit))).toContainEqual({
      method: "traycer/canvas/set-mode",
      params: { mode: "play" },
    });

    while (next.answer().length > 0) await flush();
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  const SCROLLED = {
    x: 0,
    y: 240,
    lists: [{ selector: "#list", x: 0, y: 80 }],
  };

  function scrollAsked(requests: readonly PageRequest[]): unknown[] {
    return asked(
      requests.filter(({ method }) =>
        method.startsWith("traycer/canvas/scroll"),
      ),
    );
  }

  it("scrolls the replacement to where the page on screen is, before it takes the screen", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    first.scrolledTo(SCROLLED);
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));
    next.open();
    await flush();
    next.answer();
    await flush();

    expect(scrollAsked(next.requests)).toEqual([
      { method: "traycer/canvas/scroll-to", params: SCROLLED },
    ]);
    expect(onScreen(TITLE)).toBe(first.iframe);

    next.answer();
    await flush();
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it("starts a board whose play stopped at its top", async () => {
    const playing: BoardOptions = { mode: "play", actions: null };
    const source = artifactSource("entry-1", "sibling-1", {});
    const { first, rerender } = await mountBoard(
      source,
      events,
      { search: "", hash: "#two", visit: 1 },
      playing,
    );
    first.scrolledTo(SCROLLED);

    rerender(tree(source, events, undefined, EDITING));
    await flush();
    const next = pageIn(waitingFrameIn(document.body));
    await next.serve();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(scrollAsked(first.requests)).toEqual([]);
    expect(scrollAsked(next.requests)).toEqual([]);
  });

  it("waits half a second, and no longer, for a page on screen that does not say where it is", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    first.scrolledTo(null);
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));
    next.open();
    await flush();
    next.answer();

    await advance(499);
    expect(onScreen(TITLE)).toBe(first.iframe);

    await advance(1);
    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(scrollAsked(next.requests)).toEqual([]);
  });

  it("reports the old revision until the swap, then the new one with its bridge", async () => {
    const log: string[] = [];
    const bridges: unknown[] = [];
    const recording: CanvasFrameEvents = {
      ...events,
      onSource: (_path, source) =>
        log.push(
          source?.kind === "artifact"
            ? `source:${source.manifest.files[BOARD].sha256}`
            : "source:null",
        ),
      onServedSource: (_path, sha256) => log.push(`served:${sha256}`),
      onBridge: (_path, bridge) => {
        bridges.push(bridge);
        log.push(bridge === null ? "bridge:null" : "bridge");
      },
    };
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      recording,
      undefined,
      EDITING,
    );
    expect(log).toEqual(["source:entry-1", "served:entry-1", "bridge"]);
    log.length = 0;

    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    expect(log).toEqual([]);
    await serveReplacement(first.iframe);

    expect(log).toEqual([
      "source:null",
      "served:null",
      "bridge:null",
      "source:entry-2",
      "served:entry-2",
      "bridge",
    ]);
    expect(bridges.at(-1)).not.toBe(bridges[0]);
  });

  it("mounts a fresh replacement when the head moves again, since only the page on screen can have adopted a change", async () => {
    const adopting: CanvasFrameEvents = {
      ...events,
      sourceAdopted: () => true,
    };
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-1" }),
      adopting,
      undefined,
      EDITING,
    );
    await show(
      artifactSource("entry-1", "sibling-1", { "boards/theme.css": "css-2" }),
      EDITING,
    );
    const stale = waitingFrameIn(document.body);

    await show(
      artifactSource("entry-2", "sibling-1", { "boards/theme.css": "css-2" }),
      EDITING,
    );

    expect(waitingFrameIn(document.body)).not.toBe(stale);
    expect(stale.isConnected).toBe(false);
    expect(onScreen(TITLE)).toBe(first.iframe);
  });

  it("reloads the board in place with the newest source when the page on screen crashes during a reload", async () => {
    const { first, show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const waiting = waitingFrameIn(document.body);

    // A load the page was not asked for.
    first.load();
    await flush();

    expect(waiting.isConnected).toBe(false);
    expect(first.iframe.isConnected).toBe(false);
    const replacement = onScreen(TITLE);
    expect(iframesIn(document.body)).toEqual([replacement]);
    await pageIn(replacement).serve();
    expect(onScreen(TITLE)).toBe(replacement);
    expect(
      screen.queryByText("Couldn't load this page from its host."),
    ).toBeNull();
  });

  // The frame hears of each crash. The board draws itself again for the first of
  // these two only, so nothing else draws the frame before the press.
  it("mounts the board again on Retry after its page stopped answering and was then turned away", async () => {
    const onStatus = vi.fn<CanvasFrameEvents["onStatus"]>();
    render(
      tree(
        artifactSource("entry-1", "sibling-1", {}),
        { ...events, onStatus },
        undefined,
        EDITING,
      ),
    );
    await flush();
    const page = pageIn(onScreen(TITLE));
    page.open();
    await advance(PING_TIMEOUT_MS);
    expect(
      screen.queryByText("Couldn't load this page from its host."),
    ).not.toBeNull();
    // It loads something else, which it was not asked to.
    page.load();
    await flush();
    expect(
      onStatus.mock.calls.filter(([, status]) => status === "crashed"),
    ).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();

    expect(page.iframe.isConnected).toBe(false);
    expect(iframesIn(document.body)).toEqual([onScreen(TITLE)]);
    expect(
      screen.queryByText("Couldn't load this page from its host."),
    ).toBeNull();
  });

  it("shows the stand-in when the replacement crashes, and Retry mounts the board again", async () => {
    const { show } = await mountBoard(
      artifactSource("entry-1", "sibling-1", {}),
      events,
      undefined,
      EDITING,
    );
    await show(artifactSource("entry-2", "sibling-1", {}), EDITING);
    const next = pageIn(waitingFrameIn(document.body));

    next.crash();
    await flush();

    expect(onScreen(TITLE)).toBe(next.iframe);
    expect(
      screen.queryByText("Couldn't load this page from its host."),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();

    expect(next.iframe.isConnected).toBe(false);
    expect(iframesIn(document.body)).toEqual([onScreen(TITLE)]);
    expect(
      screen.queryByText("Couldn't load this page from its host."),
    ).toBeNull();
  });
});
