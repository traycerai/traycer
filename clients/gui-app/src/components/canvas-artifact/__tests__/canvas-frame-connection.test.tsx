import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi, useStore } from "zustand";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import {
  createHostObjectReader,
  type ArtifactObjectRequest,
} from "@/lib/sandbox/artifact-serving/host-object-reader";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type {
  ArtifactReadSpan,
  ArtifactReadSpanResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { LOAD_TIMEOUT_MS } from "@/lib/sandbox/bridge-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  advance,
  boardPageIn,
  flush,
  iframesIn,
  installServedPageHooks,
  latestServer,
  onScreen,
  pageIn,
  readSpan,
  runnerHost,
  type ServedPage,
  waitingFrameIn,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { ReadAheadContext } from "@/components/html-artifact/use-awaited-read";
import { CanvasBoardFrame } from "../canvas-frame";
import { useCanvasBoardMounts } from "../use-canvas-board-mounts";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";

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
  useMaybeEpicStoreWhen: <T,>(
    selector: (state: Connection) => T,
    fallback: T,
    enabled: boolean,
  ): T => {
    if (task.connection === null) throw new Error("no task is open");
    return useStore(task.connection, enabled ? selector : () => fallback);
  },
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
function board({
  sha256,
  reader,
  stylesheet,
}: {
  readonly sha256: string;
  readonly reader: ArtifactReadSpan;
  readonly stylesheet?: string;
}) {
  const source: SandboxSource = {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-art",
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: {
        [BOARD]: { sha256, byteLength: 0, mediaType: "text/html" },
        ...(stylesheet === undefined
          ? {}
          : {
              "style.css": {
                sha256: stylesheet,
                byteLength: 0,
                mediaType: "text/css",
              },
            }),
      },
    },
    readSpan: reader,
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
  render(board({ sha256: "first", reader: readSpan }));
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

  it("keeps one failed preload registered through reconnect and retries once on entry", async () => {
    const shell = HOST.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const register = vi.spyOn(shell, "register");
    const reader = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValue({ unavailable: "failed" });
    const page = board({ sha256: "first", reader });
    const draw = (ahead: boolean) => (
      <ReadAheadContext value={ahead}>{page}</ReadAheadContext>
    );
    try {
      const view = render(draw(true));
      await flush();
      expect(reader).toHaveBeenCalledTimes(1);
      connection("reconnecting");
      for (let i = 0; i < 3; i++) await advance(15_000);
      expect(register).toHaveBeenCalledTimes(1);
      connection("open");
      await flush();
      expect(reader).toHaveBeenCalledTimes(1);
      view.rerender(draw(false));
      await flush();
      expect(reader).toHaveBeenCalledTimes(2);
      expect(register).toHaveBeenCalledTimes(1);
    } finally {
      register.mockRestore();
    }
  });

  const bytes: EpicReadArtifactObjectResponse = {
    kind: "bytes",
    offset: 0,
    bytesBase64: "",
    totalBytes: 0,
    mediaType: "text/html",
  };

  it("stops immediately when the host denies the pending board file and retries only on request", async () => {
    const pending = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    const request = vi
      .fn<ArtifactObjectRequest>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(bytes);
    const reader = createHostObjectReader({ request, epicId: "task" });
    const view = render(board({ sha256: "first", reader }));
    await flush();
    await advance(1000);
    expect(screen.getByText("Loading…")).toBeTruthy();
    pending.reject(
      new HostRpcError({
        code: "FORBIDDEN",
        message: "Access withdrawn",
        requestId: "1",
        method: "epic.readArtifactObject",
        fatalDetails: null,
      }),
    );
    await flush();
    expect(saysItCouldNotLoad()).toBe(true);
    view.rerender(board({ sha256: "first", reader, stylesheet: "added" }));
    await advance(30000);
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    await pageIn(onScreen(TITLE)).serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it.each([
    {
      change: "a sibling stylesheet",
      sha256: "first",
      epicId: "task",
      delay: 15000,
    },
    { change: "new bytes", sha256: "edited", epicId: "task", delay: 1000 },
    { change: "a new reader", sha256: "first", epicId: "other", delay: 1000 },
  ])(
    "uses the pending board's own notice and retry deadline after $change",
    async ({ change, sha256, epicId, delay }) => {
      const request = vi
        .fn<ArtifactObjectRequest>()
        .mockResolvedValue({ kind: "unavailable", reason: "failed" });
      const reader = createHostObjectReader({ request, epicId: "task" });
      const view = render(
        board({ sha256: "first", reader, stylesheet: "original" }),
      );
      await flush();
      for (const ms of [1000, 2000, 4000]) await advance(ms);
      // The retry that starts just as the notice appears is still in flight.
      request.mockImplementationOnce(() => new Promise(() => undefined));
      await advance(8000);
      expect(saysItCouldNotLoad()).toBe(true);
      const signal = request.mock.calls[4][2];
      expect(signal.aborted).toBe(false);

      const sibling = change === "a sibling stylesheet";
      view.rerender(
        board({
          sha256,
          reader:
            epicId === "task"
              ? reader
              : createHostObjectReader({ request, epicId }),
          stylesheet: sibling ? "edited" : "original",
        }),
      );
      await flush();
      expect(signal.aborted).toBe(true);
      expect(request.mock.calls[5][1]).toMatchObject({ sha256, epicId });
      expect(saysItCouldNotLoad()).toBe(sibling);
      request.mockResolvedValue(bytes);
      await advance(delay - 1);
      expect(request).toHaveBeenCalledTimes(6);
      expect(saysItCouldNotLoad()).toBe(sibling);
      await advance(1);
      expect(request).toHaveBeenCalledTimes(7);
      await pageIn(onScreen(TITLE)).serve();
      expect(saysItCouldNotLoad()).toBe(false);
    },
  );

  it("releases a pending board after 15 seconds hidden and resumes its visible wait", async () => {
    const resumed = Promise.withResolvers<EpicReadArtifactObjectResponse>();
    const request = vi
      .fn<ArtifactObjectRequest>()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockReturnValueOnce(resumed.promise);
    const reader = createHostObjectReader({ request, epicId: "task" });
    const tab = (selected: boolean) => (
      <TabBodySelectedContext value={selected}>
        {board({ sha256: "first", reader })}
      </TabBodySelectedContext>
    );
    const view = render(tab(true));
    await flush();
    const signal = request.mock.calls[0][2];
    await advance(5000);
    view.rerender(tab(false));
    await advance(14999);
    expect(signal.aborted).toBe(false);
    await advance(1);
    expect(signal.aborted).toBe(true);
    await advance(30000);
    expect(request).toHaveBeenCalledTimes(1);
    view.rerender(tab(true));
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    await advance(9999);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await advance(1);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByText("Loading…")).toBeTruthy();
    resumed.resolve(bytes);
    await flush();
    await pageIn(onScreen(TITLE)).serve();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps a board’s registration failure visible until its page arrives", async () => {
    const shell = HOST.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const registration = Promise.withResolvers<void>();
    const register = vi
      .spyOn(shell, "register")
      .mockReturnValueOnce(registration.promise);
    const read = Promise.withResolvers<ArtifactReadSpanResult>();
    const reader = vi.fn(() => read.promise);
    try {
      render(board({ sha256: "first", reader }));
      await advance(15000);
      expect(saysItCouldNotLoad()).toBe(true);
      registration.resolve();
      await flush();
      expect(reader).toHaveBeenCalledTimes(1);
      expect(saysItCouldNotLoad()).toBe(true);
      read.resolve(await readSpan());
      await flush();
      expect(onScreen(TITLE)).toBeTruthy();
      expect(saysItCouldNotLoad()).toBe(false);
    } finally {
      register.mockRestore();
    }
  });

  it("replaces a stuck board registration on Retry and ignores the late answer", async () => {
    const shell = HOST.sandboxArtifacts;
    if (!shell) throw new Error("missing serving bridge");
    const registration = Promise.withResolvers<void>();
    const register = vi
      .spyOn(shell, "register")
      .mockReturnValueOnce(registration.promise);
    try {
      render(board({ sha256: "first", reader: readSpan }));
      await advance(15000);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flush();
      expect(register).toHaveBeenCalledTimes(2);
      const frame = onScreen(TITLE);
      await pageIn(frame).serve();
      registration.resolve();
      await flush();
      expect(onScreen(TITLE)).toBe(frame);
      expect(saysItCouldNotLoad()).toBe(false);
    } finally {
      register.mockRestore();
    }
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
    const view = render(board({ sha256: "first", reader: readSpan }));
    await flush();
    await pageIn(onScreen(TITLE)).serve();
    connection("reconnecting");
    view.rerender(board({ sha256: "edited", reader: readSpan }));
    await flush();
    const edited = pageIn(waitingFrameIn(document.body));
    connection("open");
    unreachable(edited);
    const next = await loadedAgain(edited);
    await next.serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it("promotes a waiting board whose document failed and recovers without a crash", async () => {
    const read = vi
      .fn<ArtifactReadSpan>()
      .mockResolvedValueOnce({ unavailable: "failed" })
      .mockImplementation(readSpan);
    const view = render(board({ sha256: "first", reader: readSpan }));
    await flush();
    const first = pageIn(onScreen(TITLE));
    await first.serve();
    view.rerender(board({ sha256: "edited", reader: read }));
    await flush();
    const waiting = waitingFrameIn(document.body);
    await act(async () => {
      await latestServer().serve({
        path: BOARD,
        offset: 0,
        length: 1024,
        signal: new AbortController().signal,
      });
    });
    expect(waiting.isConnected).toBe(false);
    expect(first.iframe.isConnected).toBe(false);
    expect(saysItCouldNotLoad()).toBe(false);
    await advance(999);
    expect(read).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(read).toHaveBeenCalledTimes(2);
    await pageIn(onScreen(TITLE)).serve();
    expect(saysItCouldNotLoad()).toBe(false);
  });

  it.each(["read", "media"])(
    "admits the next boards after three visible, connected %s waits and frees no extra slot on recovery",
    async (waiting) => {
      const paths = ["a", "b", "c", "d", "e", "f", "g"].map(
        (name) => name + ".html",
      );
      const desired = new Set(paths);
      const recover = new Set<string>();
      const read = vi.fn<ArtifactReadSpan>(async (sha) => {
        if (recover.has(sha)) return readSpan();
        if (paths.slice(0, 3).includes(sha))
          return waiting === "media" ? readSpan() : { unavailable: "failed" };
        return new Promise<never>(() => undefined);
      });
      const sources = new Map(
        paths.map((path) => [
          path,
          {
            kind: "artifact",
            canvas: true,
            artifactId: "canvas-art",
            treePath: "",
            entryPath: path,
            manifest: {
              files: {
                [path]: { sha256: path, byteLength: 0, mediaType: "text/html" },
              },
            },
            readSpan: read,
            resolveOutsideReference: () => null,
          } satisfies SandboxSource,
        ]),
      );
      const report = vi.fn();
      function Boards({ selected }: { readonly selected: boolean }) {
        const { liveBoards, onBoardStatus } = useCanvasBoardMounts(
          desired,
          desired,
          selected,
        );
        return (
          <RunnerHostContext value={HOST}>
            <TabBodySelectedContext value={selected}>
              {[...liveBoards].map((path) => {
                const source = sources.get(path);
                if (!source) throw new Error("no source");
                return (
                  <CanvasBoardFrame
                    key={path}
                    path={path}
                    title={path}
                    source={source}
                    events={{
                      onBridge: () => undefined,
                      onEditPointer: () => undefined,
                      onStatus: (boardPath, status) => {
                        report(boardPath, status);
                        onBoardStatus(boardPath, status);
                      },
                    }}
                    fullscreen={false}
                    mode="edit"
                  />
                );
              })}
            </TabBodySelectedContext>
          </RunnerHostContext>
        );
      }
      const requested = () => [...new Set(read.mock.calls.map(([sha]) => sha))];
      const view = render(<Boards selected />);
      await flush();
      const pages =
        waiting === "media"
          ? paths.slice(0, 3).map((path) => boardPageIn(onScreen(path), path))
          : [];
      const heartbeat = () =>
        pages.forEach((page) =>
          page.notify("traycer/notifications/document-loading", {}),
        );
      await advance(5000);
      heartbeat();
      view.rerender(<Boards selected={false} />);
      await advance(12000);
      connection("reconnecting");
      view.rerender(<Boards selected />);
      await advance(20_000);
      connection("open");
      await advance(9999);
      expect(requested()).toEqual(paths.slice(0, 3));
      await advance(1);
      await flush();
      expect(requested()).toEqual(paths.slice(0, 6));
      if (waiting === "media") {
        expect(report).toHaveBeenCalledWith(paths[0], "slow");
        expect(screen.queryByRole("status")).toBeNull();
        expect(report).not.toHaveBeenCalledWith(paths[0], "unavailable");
        await pages[0].serve();
      } else {
        expect(report).toHaveBeenCalledWith(paths[0], "unavailable");
        recover.add(paths[0]);
        await advance(14999);
        await flush();
        await boardPageIn(onScreen(paths[0]), paths[0]).serve();
      }
      await flush();
      expect(report).toHaveBeenCalledWith(paths[0], "ready");
      expect(report).not.toHaveBeenCalledWith(paths[0], "crashed");
      expect(requested()).toEqual(paths.slice(0, 6));
    },
  );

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
    readSpan: (sha, ...range) =>
      sha === "first" ? readSpan() : read(sha, ...range),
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
