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
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import {
  CANVAS_STYLE_PROPERTIES,
  type CanvasImageState,
} from "@/lib/sandbox/canvas-bridge";
import { BoardImages } from "../canvas-board-images";

const MINUTE = 60_000;
const SHA = "a".repeat(64);
const SITE = "traycer-sandbox://artifact-canvas-1/m/mount1";
const PLAN = `${SITE}/canvas/assets/plan.png`;
const LOADING = "Loading image…";
const UNAVAILABLE = "Image unavailable";

function unreachable(): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "the computer could not be reached",
    requestId: "request-1",
    method: "epic.readArtifactObject",
    fatalDetails: null,
  });
}

function connectionRefused(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "The read failed.",
    requestId: "request-1",
    method: "epic.readArtifactObject",
    fatalDetails: {
      code: "UNAUTHORIZED",
      reason: "Host access was revoked",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });
}

const FILE = { sha256: SHA, byteLength: 3, mediaType: "image/png" };

const boards: BoardImages[] = [];

function board() {
  const read = vi.fn<ArtifactReadSpan>().mockRejectedValue(unreachable());
  const said: CanvasImageState[] = [];
  const images = new BoardImages(read, (now) => said.push(...now));
  boards.push(images);
  return { images, read, said, last: () => said.at(-1) };
}

function there(read: Mock<ArtifactReadSpan>): void {
  read.mockResolvedValue({
    bytes: new Uint8Array([1, 2, 3]),
    totalBytes: 3,
    mediaType: "image/png",
  });
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const images of boards.splice(0)) images.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BoardImages", () => {
  it("says that a picture is loading, and has it loaded again once the file is there", async () => {
    const { images, read, last } = board();
    images.failed(PLAN, FILE);
    await pass(10 * MINUTE);
    expect(last()).toEqual({ src: PLAN, words: LOADING, isThere: false });
    there(read);
    await pass(15_000);
    expect(last()).toEqual({
      src: PLAN,
      words: UNAVAILABLE,
      isThere: true,
    });
    const asked = read.mock.calls.length;
    await pass(10 * MINUTE);
    expect(read).toHaveBeenCalledTimes(asked);
  });

  it("keeps loading while the computer refuses the connection", async () => {
    const { images, read, last } = board();
    read.mockRejectedValue(connectionRefused());
    images.failed(PLAN, FILE);
    await pass(10 * MINUTE);
    expect(last()).toEqual({ src: PLAN, words: LOADING, isThere: false });
  });

  it("says that a deleted picture is unavailable, and asks on about once a minute", async () => {
    const { images, read, last } = board();
    read.mockResolvedValue({ unavailable: "missing" });
    images.failed(PLAN, FILE);
    await pass(1000);
    expect(last()?.words).toBe(LOADING);
    await pass(1000);
    expect(last()?.words).toBe(UNAVAILABLE);
    expect(read).toHaveBeenCalledTimes(4);
    await pass(10 * MINUTE);
    expect(read.mock.calls.length).toBeLessThanOrEqual(18);
    there(read);
    await pass(MINUTE);
    expect(last()?.isThere).toBe(true);
  });

  it("says that a file the canvas does not have is unavailable, without asking for it", async () => {
    const { images, read, last } = board();
    images.failed(PLAN, null);
    await pass(10 * MINUTE);
    expect(last()).toEqual({ src: PLAN, words: UNAVAILABLE, isThere: false });
    expect(read).not.toHaveBeenCalled();
  });

  it("says that the computer is offline, and asks at once when it is back", async () => {
    const { images, read, last } = board();
    images.failed(PLAN, FILE);
    images.setWaitingText("offline");
    await pass(10 * MINUTE);
    expect(last()?.words).toBe("offline");
    there(read);
    images.setWaitingText(LOADING);
    await pass(0);
    expect(last()?.isThere).toBe(true);
  });

  it("leaves a file alone that is no picture", async () => {
    const { images, read, said } = board();
    images.failed(`${SITE}/canvas/site.css`, {
      ...FILE,
      mediaType: "text/css",
    });
    await pass(MINUTE);
    expect(read).not.toHaveBeenCalled();
    expect(said).toEqual([]);
  });

  it("says everything again to a page that has just loaded", () => {
    const { images, said } = board();
    images.failed(PLAN, FILE);
    images.failed(`${SITE}/canvas/gone.png`, null);
    said.length = 0;
    images.showAll();
    expect(said).toEqual([
      { src: PLAN, words: LOADING, isThere: false },
      { src: `${SITE}/canvas/gone.png`, words: LOADING, isThere: false },
    ]);
  });

  it("has a picture loaded again that arrived before the page could hear of it", async () => {
    const { images, read, said } = board();
    images.failed(PLAN, FILE);
    there(read);
    await pass(1000);
    said.length = 0;
    images.showAll();
    expect(said).toEqual([
      {
        src: PLAN,
        words: UNAVAILABLE,
        isThere: true,
      },
    ]);
  });

  it("asks once for a file that the board shows several times", async () => {
    const once = board();
    once.images.failed(PLAN, FILE);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const often = board();
    for (let shown = 0; shown < 20; shown++) often.images.failed(PLAN, FILE);
    await pass(0);
    expect(often.read).toHaveBeenCalledTimes(1);
    // 0, 0.25, 0.75, 1.75, 3.75, 7.75, 15.75, then every 15 seconds.
    await pass(MINUTE);
    expect(often.read).toHaveBeenCalledTimes(9);
  });

  it("does not ask for all pictures at the same moment, and leaves those past the limit alone", async () => {
    const paths = Array.from(
      { length: 80 },
      (_, index) => `assets/${index}.png`,
    );
    const { images, read, said } = board();
    const start = Date.now();
    const at = new Set<number>();
    read.mockImplementation(() => {
      if (Date.now() > start + MINUTE) at.add(Date.now());
      return Promise.reject(unreachable());
    });
    paths.forEach((path, index) =>
      images.failed(`${SITE}/canvas/${path}`, {
        ...FILE,
        sha256: index.toString(16).padStart(64, "0"),
      }),
    );
    await pass(MINUTE + 15_000);
    expect(at.size).toBeGreaterThan(30);
    const spoken = new Set(said.map((image) => image.src));
    expect(spoken.size).toBe(64);
    expect(spoken.has(`${SITE}/canvas/assets/64.png`)).toBe(false);
    expect(new Set(read.mock.calls.map(([sha256]) => sha256)).size).toBe(64);
  });

  it("gives a picture the place of a missing file that may be no picture", async () => {
    const { images, read, said } = board();
    for (let index = 0; index < 64; index++)
      images.failed(`${SITE}/canvas/gone-${index}.js`, null);
    images.failed(`${SITE}/canvas/gone-64.js`, null);
    expect(said).toHaveLength(64);
    said.length = 0;
    images.failed(PLAN, FILE);
    expect(said).toEqual([
      {
        src: `${SITE}/canvas/gone-0.js`,
        words: UNAVAILABLE,
        isThere: false,
      },
      { src: PLAN, words: LOADING, isThere: false },
    ]);
    await pass(1000);
    expect(read).toHaveBeenCalled();
    images.showAll();
    expect(said.filter(({ src }) => src === PLAN).length).toBeGreaterThan(1);
  });

  it("does not load a file over and over that is there and no picture", async () => {
    const { images, read, said, last } = board();
    there(read);
    for (let round = 0; round < 2; round++) {
      images.failed(PLAN, FILE);
      await pass(0);
      expect(last()?.isThere).toBe(true);
    }
    said.length = 0;
    images.failed(PLAN, FILE);
    await pass(30_000);
    expect(said).toEqual([{ src: PLAN, words: UNAVAILABLE, isThere: false }]);
  });

  it("stops asking when the board is closed", async () => {
    const { images, read, said } = board();
    images.failed(PLAN, FILE);
    await pass(1000);
    const asked = read.mock.calls.length;
    images.dispose();
    said.length = 0;
    await pass(10 * MINUTE);
    expect(read).toHaveBeenCalledTimes(asked);
    expect(read.mock.calls.every(([, , , signal]) => signal.aborted)).toBe(
      true,
    );
    expect(said).toEqual([]);
  });
});

it("a picked element's styles don't include the words", () => {
  // The page draws the words with `content`.
  expect(CANVAS_STYLE_PROPERTIES).not.toContain("content");
});
