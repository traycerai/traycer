import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi, useStore } from "zustand";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type {
  ArtifactReadSpan,
  ArtifactReadSpanResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import type { ArtifactManifestEntry } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { CanvasImage } from "../canvas-image";

const computer = vi.hoisted((): { offline: string | null } => ({
  offline: null,
}));
vi.mock("@/hooks/agent/use-image-waits-for-computer", () => ({
  useImageWaitsForComputer: () => computer.offline,
}));

interface Connection {
  readonly hostTransportStatus: StreamConnectionStatus;
}
const task = vi.hoisted((): { connection: StoreApi<Connection> | null } => ({
  connection: null,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: <T,>(selector: (state: Connection) => T): T => {
    if (task.connection === null) throw new Error("no task is open");
    return useStore(task.connection, selector);
  },
}));

function connection(hostTransportStatus: StreamConnectionStatus): void {
  act(() => {
    task.connection?.setState({ hostTransportStatus });
  });
}

const OFFLINE = `"Ada's Mac" is offline. This image loads when it's back online.`;
const PATH = "assets/plan.png";
const MINUTE = 60_000;

function picture(name: string): ArtifactManifestEntry {
  return {
    sha256: name.padEnd(64, "0"),
    byteLength: 3,
    mediaType: "image/png",
  };
}

function savedCanvas(
  files: Readonly<Record<string, ArtifactManifestEntry>>,
  readSpan: ArtifactReadSpan,
): SandboxSource {
  return {
    kind: "artifact",
    canvas: true,
    artifactId: "canvas-1",
    treePath: "canvas",
    entryPath: PATH,
    manifest: { files },
    readSpan,
    resolveOutsideReference: () => null,
  };
}

function bytes(): ArtifactReadSpanResult {
  return {
    bytes: new Uint8Array([1, 2, 3]),
    totalBytes: 3,
    mediaType: "image/png",
  };
}

function unreachable(): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message: "the computer could not be reached",
    requestId: "request-1",
    method: "epic.readArtifactObject",
    fatalDetails: null,
  });
}

function noAccess(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "Not authorized to read artifact objects",
    requestId: "request-1",
    method: "epic.readArtifactObject",
    fatalDetails: null,
  });
}

const reader = () => vi.fn<ArtifactReadSpan>();

function note(source: SandboxSource | null) {
  return <CanvasImage hasPicture source={source} label="The plan" />;
}

async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function shown(): string {
  const image = screen.queryByRole("img", { name: "The plan" });
  return image === null
    ? screen.getByRole("status").textContent
    : (image.getAttribute("src") ?? "");
}

let released: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  released = [];
  computer.offline = null;
  task.connection = createStore<Connection>(() => ({
    hostTransportStatus: "open",
  }));
  let made = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(
    () => `blob:picture-${++made}`,
  );
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    released.push(url);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CanvasImage", () => {
  it("says that it is loading until the picture is there", async () => {
    const read = reader();
    let answer = (_: ArtifactReadSpanResult): void => undefined;
    read.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    expect(shown()).toBe("Loading image…");
    await pass(10 * MINUTE);
    expect(shown()).toBe("Loading image…");
    expect(read).toHaveBeenCalledTimes(1);
    answer(bytes());
    await pass(0);
    expect(shown()).toBe("blob:picture-1");
  });

  it("is still loading while the saved canvas is not known yet", async () => {
    const read = reader().mockResolvedValue(bytes());
    const view = render(note(null));
    await pass(MINUTE);
    expect(shown()).toBe("Loading image…");
    view.rerender(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    expect(shown()).toBe("blob:picture-1");
  });

  it("shows the picture when the first try fails and a later one works", async () => {
    const read = reader()
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValueOnce({ unavailable: "not-downloaded" })
      .mockResolvedValueOnce({ unavailable: "failed" })
      .mockResolvedValue(bytes());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    expect(shown()).toBe("Loading image…");
    await pass(2000);
    expect(shown()).toBe("blob:picture-1");
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("keeps loading while the computer is away, and shows the picture once it is back", async () => {
    const read = reader().mockRejectedValue(unreachable());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    for (let minute = 0; minute < 60; minute++) {
      await pass(MINUTE);
      expect(shown()).toBe("Loading image…");
    }
    read.mockResolvedValue(bytes());
    await pass(15_000);
    expect(shown()).toBe("blob:picture-1");
  });

  it("says that the computer is offline, and asks at once when it is back", async () => {
    const read = reader().mockRejectedValue(unreachable());
    const source = savedCanvas({ [PATH]: picture("a") }, read);
    computer.offline = OFFLINE;
    const view = render(note(source));
    expect(shown()).toBe(OFFLINE);
    await pass(10 * MINUTE);
    expect(shown()).toBe(OFFLINE);
    computer.offline = null;
    read.mockResolvedValue(bytes());
    view.rerender(note(source));
    expect(shown()).toBe("Loading image…");
    await pass(0);
    expect(shown()).toBe("blob:picture-1");
  });

  it("says that the computer is offline while the saved canvas is not known yet", () => {
    computer.offline = OFFLINE;
    render(note(null));
    expect(shown()).toBe(OFFLINE);
  });

  it("keeps a picture and a real answer when the computer goes offline", async () => {
    const loaded = savedCanvas(
      { [PATH]: picture("a") },
      reader().mockResolvedValue(bytes()),
    );
    const view = render(note(loaded));
    await pass(0);
    computer.offline = OFFLINE;
    view.rerender(note(loaded));
    await pass(MINUTE);
    expect(shown()).toBe("blob:picture-1");
    view.unmount();

    computer.offline = null;
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    const deleted = savedCanvas({ [PATH]: picture("b") }, read);
    const other = render(note(deleted));
    await pass(2000);
    computer.offline = OFFLINE;
    read.mockRejectedValue(unreachable());
    other.rerender(note(deleted));
    await pass(MINUTE);
    expect(shown()).toBe("Image unavailable");
  });

  it("asks a computer that is away less and less often, at least every 15 seconds", async () => {
    const at: number[] = [];
    const read = reader().mockImplementation(() => {
      at.push(Date.now());
      return Promise.reject(unreachable());
    });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(2 * MINUTE);
    const waits = at.slice(1).map((time, index) => time - at[index]);
    const longest = [250, 500, 1000, 2000, 4000, 8000];
    waits.forEach((wait, index) => {
      const most = longest.at(index) ?? 15_000;
      expect(wait).toBeLessThanOrEqual(most);
      expect(wait).toBeGreaterThanOrEqual(Math.floor(most * 0.75));
    });
    expect(waits.length).toBeGreaterThan(longest.length);
  });

  it("does not ask for every picture of a canvas at the same moment", async () => {
    const at = new Set<number>();
    const read = reader().mockImplementation(() => {
      if (Date.now() > start + MINUTE) at.add(Date.now());
      return Promise.reject(unreachable());
    });
    const start = Date.now();
    render(
      <>
        {Array.from({ length: 20 }, (_, index) => (
          <CanvasImage
            key={index}
            hasPicture
            source={savedCanvas({ [PATH]: picture(`${index}a`) }, read)}
            label={`Picture ${index}`}
          />
        ))}
      </>,
    );
    await pass(MINUTE + 15_000);
    expect(at.size).toBeGreaterThan(10);
  });

  it("says that a deleted picture is unavailable, and asks on once a minute", async () => {
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(1000);
    expect(shown()).toBe("Loading image…");
    await pass(1000);
    expect(shown()).toBe("Image unavailable");
    expect(read).toHaveBeenCalledTimes(4);
    await pass(10 * MINUTE);
    expect(shown()).toBe("Image unavailable");
    const asked = read.mock.calls.length - 4;
    expect(asked).toBeGreaterThanOrEqual(10);
    expect(asked).toBeLessThanOrEqual(14);
  });

  it("shows a picture that is there after all, without reopening the note", async () => {
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(5 * MINUTE);
    expect(shown()).toBe("Image unavailable");
    read.mockResolvedValue(bytes());
    await pass(MINUTE);
    expect(shown()).toBe("blob:picture-1");
  });

  it("asks at once when the connection returns", async () => {
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(2000);
    expect(shown()).toBe("Image unavailable");

    connection("reconnecting");
    await pass(10_000);
    expect(read).toHaveBeenCalledTimes(4);
    read.mockResolvedValue(bytes());
    connection("open");
    await pass(0);

    expect(read).toHaveBeenCalledTimes(5);
    expect(shown()).toBe("blob:picture-1");
  });

  it("does not sit out the rest of a wait when the connection returns", async () => {
    const read = reader().mockRejectedValue(unreachable());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(MINUTE);
    const before = read.mock.calls.length;

    connection("reconnecting");
    read.mockResolvedValue(bytes());
    connection("open");
    await pass(0);

    expect(read).toHaveBeenCalledTimes(before + 1);
    expect(shown()).toBe("blob:picture-1");
  });

  it("keeps loading while the computer still refuses just after the return", async () => {
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(2000);

    connection("reconnecting");
    connection("open");
    await pass(6000);
    expect(shown()).toBe("Loading image…");
    read.mockResolvedValue(bytes());
    await pass(10_000);
    expect(shown()).toBe("blob:picture-1");
  });

  it("says unavailable again after a return, and then does not ask over and over", async () => {
    const read = reader().mockResolvedValue({ unavailable: "missing" });
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(2000);

    connection("reconnecting");
    connection("open");
    await pass(16_000);
    expect(shown()).toBe("Image unavailable");
    expect(read).toHaveBeenCalledTimes(11);
    connection("open");
    await pass(40_000);
    expect(read).toHaveBeenCalledTimes(11);
  });

  it("stops asking for a picture the saved canvas does not list", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    render(note(savedCanvas({}, reader())));
    await pass(2000);
    expect(shown()).toBe("Image unavailable");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count a miss from before the computer went away", async () => {
    const missing: ArtifactReadSpanResult = { unavailable: "missing" };
    const read = reader()
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(missing)
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValueOnce(missing)
      .mockResolvedValue(bytes());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(3000);
    expect(shown()).toBe("blob:picture-1");
  });

  it("says that the picture is unavailable to somebody without access", async () => {
    const read = reader().mockRejectedValue(noAccess());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(2000);
    expect(shown()).toBe("Image unavailable");
  });

  it("asks another computer afresh", async () => {
    const files = { [PATH]: picture("a") };
    const view = render(
      note(
        savedCanvas(
          files,
          reader().mockResolvedValue({ unavailable: "missing" }),
        ),
      ),
    );
    await pass(2000);
    expect(shown()).toBe("Image unavailable");
    let answer = (_: ArtifactReadSpanResult): void => undefined;
    const other = reader().mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    view.rerender(note(savedCanvas(files, other)));
    expect(shown()).toBe("Loading image…");
    answer(bytes());
    await pass(0);
    expect(shown()).toBe("blob:picture-1");
  });

  it("keeps the picture on screen when the canvas is saved", async () => {
    const read = reader().mockResolvedValue(bytes());
    const view = render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    const before = screen.getByRole("img");
    view.rerender(
      note(
        savedCanvas({ [PATH]: picture("a"), "new.html": picture("b") }, read),
      ),
    );
    expect(screen.getByRole("img")).toBe(before);
    await pass(MINUTE);
    expect(shown()).toBe("blob:picture-1");
    expect(read).toHaveBeenCalledTimes(1);
    expect(released).toEqual([]);
  });

  it("keeps the picture on screen when another computer takes over", async () => {
    const files = { [PATH]: picture("a") };
    const view = render(
      note(savedCanvas(files, reader().mockResolvedValue(bytes()))),
    );
    await pass(0);
    const other = reader().mockRejectedValue(unreachable());
    view.rerender(note(savedCanvas(files, other)));
    await pass(MINUTE);
    expect(shown()).toBe("blob:picture-1");
    expect(other).not.toHaveBeenCalled();
  });

  it("does not leave the old picture on screen when it was replaced", async () => {
    const read = reader().mockResolvedValue(bytes());
    const view = render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    read.mockRejectedValueOnce(unreachable());
    view.rerender(note(savedCanvas({ [PATH]: picture("b") }, read)));
    expect(shown()).toBe("Loading image…");
    expect(released).toEqual(["blob:picture-1"]);
    await pass(1000);
    expect(shown()).toBe("blob:picture-2");
  });

  it("does not leave the old picture on screen when it was deleted", async () => {
    const read = reader().mockResolvedValue(bytes());
    const view = render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    view.rerender(note(savedCanvas({}, read)));
    expect(shown()).toBe("Loading image…");
    await pass(2000);
    expect(shown()).toBe("Image unavailable");
    view.rerender(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    expect(shown()).toBe("blob:picture-2");
  });

  it("stops asking and lets the picture go when the note is closed", async () => {
    const away = reader().mockRejectedValue(unreachable());
    const waiting = render(note(savedCanvas({ [PATH]: picture("a") }, away)));
    await pass(1000);
    const asked = away.mock.calls.length;
    waiting.unmount();
    await pass(10 * MINUTE);
    expect(away).toHaveBeenCalledTimes(asked);
    expect(away.mock.calls.every(([, , , signal]) => signal.aborted)).toBe(
      true,
    );

    const read = reader().mockResolvedValue(bytes());
    const loaded = render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    loaded.unmount();
    expect(released).toEqual(["blob:picture-1"]);
  });

  it("shows the picture under StrictMode", async () => {
    const read = reader().mockResolvedValue(bytes());
    render(
      <StrictMode>
        {note(savedCanvas({ [PATH]: picture("a") }, read))}
      </StrictMode>,
    );
    await pass(0);
    expect(released).not.toContain(shown());
    expect(shown()).toMatch(/^blob:/);
  });

  it("says so at once when no picture can come", () => {
    const read = reader();
    const view = render(
      <CanvasImage hasPicture={false} source={null} label="The plan" />,
    );
    expect(shown()).toBe("Image unavailable");
    view.rerender(
      note(
        savedCanvas(
          { [PATH]: { ...picture("a"), mediaType: "text/html" } },
          read,
        ),
      ),
    );
    expect(shown()).toBe("Image unavailable");
    view.rerender(
      note(
        savedCanvas(
          { [PATH]: { ...picture("a"), byteLength: 32 * 1024 * 1024 + 1 } },
          read,
        ),
      ),
    );
    expect(shown()).toBe("Image unavailable");
    expect(read).not.toHaveBeenCalled();
  });

  it("says that a file which is no picture is unavailable", async () => {
    const read = reader().mockResolvedValue(bytes());
    render(note(savedCanvas({ [PATH]: picture("a") }, read)));
    await pass(0);
    fireEvent.error(screen.getByRole("img"));
    expect(shown()).toBe("Image unavailable");
  });
});
