import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi, useStore } from "zustand";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving/artifact-server";
import { LOAD_TIMEOUT_MS } from "@/lib/sandbox/bridge-host";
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
} from "@/components/sandbox/__tests__/served-page-test-support";
import { CanvasBoardFrame } from "../canvas-frame";

interface Connection {
  readonly hostTransportStatus: StreamConnectionStatus;
}
const task = vi.hoisted((): { connection: StoreApi<Connection> | null } => ({
  connection: null,
}));

vi.mock("@/hooks/agent/use-image-waits-for-computer", () => ({
  useImageWaitsForComputer: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: <T,>(selector: (state: Connection) => T): T => {
    if (task.connection === null) throw new Error("no task is open");
    return useStore(task.connection, selector);
  },
}));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

installServedPageHooks();

const BOARD = "boards/a.html";
const TITLE = "Board A";
const HOST = runnerHost();

/** The board, with this version of its file. */
function board(sha256: string) {
  const source: SandboxSource = {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: { [BOARD]: { sha256, byteLength: 0, mediaType: "text/html" } },
    },
    readSpan,
    resolveOutsideReference: () => null,
  };
  return (
    <RunnerHostContext.Provider value={HOST}>
      <CanvasBoardFrame
        path={BOARD}
        title={TITLE}
        source={source}
        events={null}
        fullscreen={false}
        mode="edit"
      />
    </RunnerHostContext.Provider>
  );
}

function connection(hostTransportStatus: StreamConnectionStatus): void {
  act(() => {
    task.connection?.setState({ hostTransportStatus });
  });
}

/** Opens the board. Its page has not finished loading yet. */
async function openBoard(): Promise<ServedPage> {
  render(board("first"));
  await flush();
  return pageIn(onScreen(TITLE));
}

function saysItCouldNotLoad(): boolean {
  return screen.queryByText("Couldn't load this page from its host.") !== null;
}

/** The page the board loaded in place of `previous`. */
async function loadedAgain(previous: ServedPage): Promise<ServedPage> {
  await flush();
  const frame = onScreen(TITLE);
  expect(frame).not.toBe(previous.iframe);
  expect(iframesIn(document.body)).toEqual([frame]);
  return pageIn(frame);
}

/** The document's own bytes could not be read, and the page says so. */
function unreachable(page: ServedPage): void {
  page.open();
  page.notify("traycer/notifications/page-unreachable", {});
}

describe("<CanvasBoardFrame /> and the connection to the computer", () => {
  beforeEach(() => {
    task.connection = createStore<Connection>(() => ({
      hostTransportStatus: "open",
    }));
  });

  it("does not count a break against a board that is loading", async () => {
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS - 1_000);
    connection("reconnecting");
    await advance(LOAD_TIMEOUT_MS * 4);
    expect(saysItCouldNotLoad()).toBe(false);

    connection("open");
    await advance(LOAD_TIMEOUT_MS - 1_000);
    expect(saysItCouldNotLoad()).toBe(false);
    await page.serve();
    await advance(LOAD_TIMEOUT_MS * 2);
    expect(saysItCouldNotLoad()).toBe(false);
    expect(onScreen(TITLE)).toBe(page.iframe);
  });

  it("loads a board again that was edited during a break and could not be read after it", async () => {
    const view = render(board("first"));
    await flush();
    await pageIn(onScreen(TITLE)).serve();
    connection("reconnecting");
    view.rerender(board("edited"));
    await flush();
    const edited = pageIn(waitingFrameIn(document.body));
    connection("open");
    unreachable(edited);
    const next = await loadedAgain(edited);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("tries a broken page opened during a break once more before it says so", async () => {
    connection("connecting");
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS * 4);
    expect(saysItCouldNotLoad()).toBe(false);
    connection("open");
    await advance(LOAD_TIMEOUT_MS);
    const next = await loadedAgain(page);
    expect(saysItCouldNotLoad()).toBe(false);
    await advance(LOAD_TIMEOUT_MS);
    expect(saysItCouldNotLoad()).toBe(true);
    await advance(LOAD_TIMEOUT_MS * 40);
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it("loads the board again by itself after a break that was noticed only once the error showed", async () => {
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS);
    expect(saysItCouldNotLoad()).toBe(true);
    connection("reconnecting");
    await advance(LOAD_TIMEOUT_MS);
    expect(onScreen(TITLE)).toBe(page.iframe);

    connection("open");
    const next = await loadedAgain(page);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("shows a board whose page still arrives after the error, as after a break nobody noticed", async () => {
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS);
    expect(saysItCouldNotLoad()).toBe(true);
    await page.serve();
    expect(saysItCouldNotLoad()).toBe(false);
    expect(onScreen(TITLE)).toBe(page.iframe);
  });

  it("loads a board again whose file could not be read during a break", async () => {
    const page = await openBoard();
    connection("reconnecting");
    unreachable(page);
    await flush();
    expect(saysItCouldNotLoad()).toBe(true);
    connection("open");
    const next = await loadedAgain(page);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("keeps the error when the page only comes late to say it could not be read, and loads again after the break", async () => {
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS);
    unreachable(page);
    await flush();
    expect(saysItCouldNotLoad()).toBe(true);
    expect(onScreen(TITLE)).toBe(page.iframe);

    connection("reconnecting");
    connection("open");
    const next = await loadedAgain(page);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("loads a board again whose read from before the break fails only after it", async () => {
    const page = await openBoard();
    connection("reconnecting");
    connection("open");
    unreachable(page);
    const next = await loadedAgain(page);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("says that a broken page could not load, and tries it once more only after a break", async () => {
    const page = await openBoard();
    await advance(LOAD_TIMEOUT_MS - 1);
    expect(saysItCouldNotLoad()).toBe(false);
    await advance(1);
    expect(saysItCouldNotLoad()).toBe(true);
    await advance(LOAD_TIMEOUT_MS * 40);
    expect(onScreen(TITLE)).toBe(page.iframe);

    connection("reconnecting");
    connection("open");
    const next = await loadedAgain(page);
    await advance(LOAD_TIMEOUT_MS);
    expect(saysItCouldNotLoad()).toBe(true);
    await advance(LOAD_TIMEOUT_MS * 40);
    expect(onScreen(TITLE)).toBe(next.iframe);
  });

  it("says that a board could not load when the connection is closed for good", async () => {
    await openBoard();
    connection("closed");
    await advance(LOAD_TIMEOUT_MS);
    expect(saysItCouldNotLoad()).toBe(true);
  });
});

const PLAN = "assets/plan.png";
const PICTURE = {
  sha256: "a".repeat(64),
  byteLength: 3,
  mediaType: "image/png",
};

/** An open board that could not get one of its pictures. */
async function openBoardWithoutItsPicture(
  read: ArtifactReadSpan,
): Promise<ServedPage> {
  const source: SandboxSource = {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: {
        [BOARD]: { sha256: "first", byteLength: 0, mediaType: "text/html" },
        [PLAN]: PICTURE,
      },
    },
    readSpan: read,
    resolveOutsideReference: () => null,
  };
  render(
    <RunnerHostContext.Provider value={HOST}>
      <CanvasBoardFrame
        path={BOARD}
        title={TITLE}
        source={source}
        events={null}
        fullscreen={false}
        mode="edit"
      />
    </RunnerHostContext.Provider>,
  );
  await flush();
  const page = pageIn(onScreen(TITLE));
  await page.serve();
  page.missListed(PLAN, PICTURE);
  await flush();
  return page;
}

/** What the page was last told about its picture. */
async function toldAboutPicture(page: ServedPage): Promise<unknown> {
  for (let turn = 0; turn < 4; turn += 1) {
    page.answer();
    await flush();
  }
  const told = page.requests.filter(
    ({ method }) => method === "traycer/canvas/show-images",
  );
  return told.at(-1)?.params.images;
}

const there = {
  bytes: new Uint8Array([1, 2, 3]),
  totalBytes: 3,
  mediaType: "image/png",
};

describe("<CanvasBoardFrame /> and a picture across a break", () => {
  beforeEach(() => {
    task.connection = createStore<Connection>(() => ({
      hostTransportStatus: "open",
    }));
  });

  it("asks for an unavailable picture at once when the connection returns", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValue({ unavailable: "missing" });
    const page = await openBoardWithoutItsPicture(read);
    await advance(2_000);
    expect(read).toHaveBeenCalledTimes(4);

    connection("reconnecting");
    await advance(10_000);
    expect(read).toHaveBeenCalledTimes(4);
    read.mockResolvedValue(there);
    connection("open");
    await flush();

    expect(read).toHaveBeenCalledTimes(5);
    expect(await toldAboutPicture(page)).toEqual([
      expect.objectContaining({ isThere: true }),
    ]);
  });

  it("keeps loading while the computer still refuses just after the return", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValue({ unavailable: "missing" });
    const page = await openBoardWithoutItsPicture(read);
    await advance(2_000);

    connection("reconnecting");
    connection("open");
    await advance(6_000);
    expect(await toldAboutPicture(page)).toEqual([
      expect.objectContaining({ words: "Loading image…", isThere: false }),
    ]);
    read.mockResolvedValue(there);
    await advance(10_000);
    expect(await toldAboutPicture(page)).toEqual([
      expect.objectContaining({ isThere: true }),
    ]);
  });

  it("says unavailable again after a return, and then does not ask over and over", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValue({ unavailable: "missing" });
    const page = await openBoardWithoutItsPicture(read);
    await advance(2_000);

    connection("reconnecting");
    connection("open");
    await advance(16_000);
    expect(read).toHaveBeenCalledTimes(11);
    expect(await toldAboutPicture(page)).toEqual([
      expect.objectContaining({ words: "Image unavailable", isThere: false }),
    ]);
    connection("open");
    await advance(40_000);
    expect(read).toHaveBeenCalledTimes(11);
  });

  it("has a picture loaded again that the page still could not show after the answer", async () => {
    const read = vi.fn<ArtifactReadSpan>().mockResolvedValue(there);
    const page = await openBoardWithoutItsPicture(read);
    await toldAboutPicture(page);
    const before = page.requests.length;

    connection("reconnecting");
    connection("open");
    await flush();

    expect(await toldAboutPicture(page)).toEqual([
      expect.objectContaining({ isThere: true }),
    ]);
    expect(page.requests.length).toBe(before + 1);
    await advance(40_000);
    expect(page.requests.length).toBe(before + 1);
  });
});
