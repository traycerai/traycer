import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openWithSystemHandler } from "../open-external";

interface RecordedSpawnOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly detached: boolean;
  readonly stdio: string;
}

class FakeChild extends EventEmitter {
  readonly unref = vi.fn();
}

const { spawn, openExternal } = vi.hoisted(() => ({
  spawn:
    vi.fn<
      (
        command: string,
        args: readonly string[],
        options: RecordedSpawnOptions,
      ) => EventEmitter
    >(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock("node:child_process", () => ({ spawn }));
vi.mock("electron", () => ({ shell: { openExternal } }));

const URL_TO_OPEN = "https://example.invalid/sign-in";
const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    ...platformDescriptor,
    value: platform,
  });
}

describe("openWithSystemHandler", () => {
  let child: FakeChild;

  beforeEach(() => {
    child = new FakeChild();
    spawn.mockReset();
    spawn.mockReturnValue(child);
    openExternal.mockReset();
    openExternal.mockResolvedValue(undefined);
    vi.stubEnv("CHROME_DESKTOP", "made-up-app.desktop");
    vi.stubEnv("TRAYCER_OPEN_EXTERNAL_TEST", "kept");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (platformDescriptor !== undefined) {
      Object.defineProperty(process, "platform", platformDescriptor);
    }
  });

  it("on Linux runs xdg-open without CHROME_DESKTOP and settles once it has started", async () => {
    stubPlatform("linux");
    const onOpened = vi.fn();
    const url = `https://example.invalid/a path?q="x"&r='y';echo $(id)`;

    const opened = openWithSystemHandler(url).then(onOpened);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(onOpened).not.toHaveBeenCalled();
    expect(child.unref).not.toHaveBeenCalled();

    child.emit("spawn");
    await opened;

    expect(onOpened).toHaveBeenCalledOnce();
    expect(child.unref).toHaveBeenCalledOnce();
    // Assert field by field: a failed whole-call match would print the
    // environment.
    expect(spawn.mock.calls.length).toBe(1);
    const [command, args, options] = spawn.mock.calls[0];
    expect(command).toBe("xdg-open");
    expect(args).toEqual([url]);
    expect(options.detached).toBe(true);
    expect(options.stdio).toBe("ignore");
    expect("shell" in options).toBe(false);
    expect("CHROME_DESKTOP" in options.env).toBe(false);
    expect(options.env.TRAYCER_OPEN_EXTERNAL_TEST).toBe("kept");
    expect(process.env.CHROME_DESKTOP).toBe("made-up-app.desktop");
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("on Linux rejects with the error from a handler that did not start", async () => {
    stubPlatform("linux");
    const failure = new Error("spawn xdg-open ENOENT");

    const opened = openWithSystemHandler(URL_TO_OPEN);
    child.emit("error", failure);

    await expect(opened).rejects.toBe(failure);
  });

  it("elsewhere hands the URL to Electron", async () => {
    stubPlatform("darwin");

    await openWithSystemHandler(URL_TO_OPEN);

    expect(openExternal).toHaveBeenCalledExactlyOnceWith(URL_TO_OPEN);
    expect(spawn.mock.calls.length).toBe(0);
  });
});
