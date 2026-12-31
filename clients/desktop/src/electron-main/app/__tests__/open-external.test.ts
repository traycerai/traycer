import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openWithSystemHandler } from "../open-external";

interface RecordedLaunch {
  readonly url: string;
  readonly desktopName: string | undefined;
}

const { openExternal } = vi.hoisted(() => ({
  openExternal: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock("electron", () => ({ shell: { openExternal } }));

const DESKTOP_NAME = "app-under-test.desktop";
const FIRST_URL = `https://example.invalid/a path?q="x"&r='y';echo $(id)`;
const SECOND_URL = "https://example.invalid/second";
const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    ...platformDescriptor,
    value: platform,
  });
}

describe("openWithSystemHandler", () => {
  let launches: RecordedLaunch[];

  // What the handler would inherit, read at the moment it is started.
  function recordLaunch(url: string): Promise<void> {
    launches.push({ url, desktopName: process.env.CHROME_DESKTOP });
    return Promise.resolve();
  }

  beforeEach(() => {
    launches = [];
    openExternal.mockReset();
    openExternal.mockImplementation(recordLaunch);
    vi.stubEnv("CHROME_DESKTOP", DESKTOP_NAME);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (platformDescriptor !== undefined) {
      Object.defineProperty(process, "platform", platformDescriptor);
    }
  });

  it("on Linux starts the handler without CHROME_DESKTOP and returns Electron's promise", async () => {
    stubPlatform("linux");
    const electronResult = Promise.withResolvers<void>();
    openExternal.mockImplementation((url) => {
      void recordLaunch(url);
      return electronResult.promise;
    });

    const opened = openWithSystemHandler(FIRST_URL);

    expect(opened).toBe(electronResult.promise);
    expect(launches).toEqual([{ url: FIRST_URL, desktopName: undefined }]);
    expect(process.env.CHROME_DESKTOP).toBe(DESKTOP_NAME);
    electronResult.resolve();
    await opened;
  });

  it("on Linux keeps CHROME_DESKTOP missing until the outermost of nested calls returns", async () => {
    stubPlatform("linux");
    let nameAfterNestedCall: string | undefined;
    let nestedOpened: Promise<void> | undefined;
    openExternal.mockImplementationOnce((url) => {
      const opened = recordLaunch(url);
      nestedOpened = openWithSystemHandler(SECOND_URL);
      nameAfterNestedCall = process.env.CHROME_DESKTOP;
      return opened;
    });

    const opened = openWithSystemHandler(FIRST_URL);

    expect(launches).toEqual([
      { url: FIRST_URL, desktopName: undefined },
      { url: SECOND_URL, desktopName: undefined },
    ]);
    expect(nameAfterNestedCall).toBeUndefined();
    expect(process.env.CHROME_DESKTOP).toBe(DESKTOP_NAME);
    await Promise.all([opened, nestedOpened]);
  });

  it("on Linux restores CHROME_DESKTOP when Electron throws, and the next call still removes it", async () => {
    stubPlatform("linux");
    const failure = new Error("made-up launch failure");
    openExternal.mockImplementationOnce(() => {
      throw failure;
    });

    expect(() => openWithSystemHandler(FIRST_URL)).toThrow(failure);
    expect(process.env.CHROME_DESKTOP).toBe(DESKTOP_NAME);

    await openWithSystemHandler(SECOND_URL);

    expect(launches).toEqual([{ url: SECOND_URL, desktopName: undefined }]);
    expect(process.env.CHROME_DESKTOP).toBe(DESKTOP_NAME);
  });

  it("on Linux leaves an unset CHROME_DESKTOP unset", async () => {
    stubPlatform("linux");
    vi.stubEnv("CHROME_DESKTOP", undefined);

    await openWithSystemHandler(FIRST_URL);

    expect("CHROME_DESKTOP" in process.env).toBe(false);
  });

  it("elsewhere hands the URL to Electron with CHROME_DESKTOP unchanged", async () => {
    stubPlatform("darwin");

    await openWithSystemHandler(FIRST_URL);

    expect(launches).toEqual([{ url: FIRST_URL, desktopName: DESKTOP_NAME }]);
  });
});
