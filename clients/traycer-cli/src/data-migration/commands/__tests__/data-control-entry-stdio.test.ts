import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const exitMock = vi.hoisted(() => ({ codes: [] as number[] }));

vi.mock("../../../runner/exit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../runner/exit")>();
  return {
    ...actual,
    finishAndExit: async (exitCode: number): Promise<void> => {
      exitMock.codes.push(exitCode);
    },
  };
});

import { runDataControlEntry } from "../data-control-entry";

type FatalEvent = "unhandledRejection" | "uncaughtException";
const FATAL_EVENTS: readonly FatalEvent[] = [
  "unhandledRejection",
  "uncaughtException",
];

function replaceWrite(
  stream: NodeJS.WriteStream,
  write: (
    chunk: unknown,
    encodingOrCallback: unknown,
    callback: unknown,
  ) => boolean,
): PropertyDescriptor | undefined {
  const original = Object.getOwnPropertyDescriptor(stream, "write");
  Object.defineProperty(stream, "write", {
    value: write,
    configurable: true,
    writable: true,
  });
  return original;
}

function restoreWrite(
  stream: NodeJS.WriteStream,
  original: PropertyDescriptor | undefined,
): void {
  if (original === undefined) {
    Reflect.deleteProperty(stream, "write");
    return;
  }
  Object.defineProperty(stream, "write", original);
}

async function withWindowsPlatform(work: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  if (
    original === undefined ||
    (!original.configurable && original.value !== "win32")
  ) {
    throw new Error("process.platform cannot be scoped for this fixture");
  }
  const changed = original.value !== "win32";
  if (changed) {
    Object.defineProperty(process, "platform", { ...original, value: "win32" });
  }
  try {
    await work();
  } finally {
    if (changed) Object.defineProperty(process, "platform", original);
  }
}

function imageLocationPaths(
  home: string,
  useNativeWindows: boolean,
): {
  readonly profile: string;
  readonly selectedRoot: string;
  readonly cleanupPaths: readonly string[];
} {
  const id = randomUUID();
  if (useNativeWindows) {
    const profile = join(home, `traycer-image-profile-${id}`);
    const selectedRoot = join(home, `traycer-selected-root-${id}`);
    return { profile, selectedRoot, cleanupPaths: [profile, selectedRoot] };
  }
  const profile = `C:\\traycer-image-profile-${id}`;
  const selectedRoot = `D:\\traycer-selected-root-${id}`;
  return { profile, selectedRoot, cleanupPaths: [profile, selectedRoot] };
}

function removePaths(paths: readonly string[]): void {
  for (const path of paths) rmSync(path, { recursive: true, force: true });
}

describe("runDataControlEntry when the stdout reader closed first", () => {
  let home = "";
  let previousHome: string | undefined;
  let previousUserProfile: string | undefined;
  let stdoutWrite: PropertyDescriptor | undefined;
  let stderrWrite: PropertyDescriptor | undefined;
  let stderrText = "";
  const listenerCounts = new Map<FatalEvent, number>();

  function captureStdout(): () => string {
    restoreWrite(process.stdout, stdoutWrite);
    let text = "";
    stdoutWrite = replaceWrite(
      process.stdout,
      (chunk, encodingOrCallback, callback) => {
        text += String(chunk);
        const done =
          typeof encodingOrCallback === "function"
            ? encodingOrCallback
            : callback;
        if (typeof done === "function") done(null);
        return true;
      },
    );
    return () => text;
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "traycer-data-stdio-"));
    previousHome = process.env.HOME;
    previousUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    exitMock.codes = [];
    stderrText = "";
    for (const event of FATAL_EVENTS) {
      listenerCounts.set(event, process.listenerCount(event));
    }
    // A closed reader: the write's own callback reports EPIPE and the stream
    // emits `error` on a later tick, as a real pipe does.
    stdoutWrite = replaceWrite(
      process.stdout,
      (_chunk, encodingOrCallback, callback) => {
        const done =
          typeof encodingOrCallback === "function"
            ? encodingOrCallback
            : callback;
        const error = Object.assign(new Error("write EPIPE"), {
          code: "EPIPE",
        });
        if (typeof done === "function") done(error);
        process.nextTick(() => {
          process.stdout.emit("error", error);
        });
        return false;
      },
    );
    stderrWrite = replaceWrite(
      process.stderr,
      (chunk, encodingOrCallback, callback) => {
        stderrText += String(chunk);
        const done =
          typeof encodingOrCallback === "function"
            ? encodingOrCallback
            : callback;
        if (typeof done === "function") done(null);
        return true;
      },
    );
  });

  afterEach(() => {
    restoreWrite(process.stdout, stdoutWrite);
    restoreWrite(process.stderr, stderrWrite);
    for (const event of FATAL_EVENTS) {
      const added = process
        .listeners(event)
        .slice(listenerCounts.get(event) ?? 0);
      for (const listener of added) process.off(event, listener);
    }
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    rmSync(home, { recursive: true, force: true });
  });

  it("data status --json exits 0 and never reports an unexpected failure", async () => {
    await runDataControlEntry(["node", "traycer", "data", "status", "--json"]);
    // The `error` event is emitted on a later tick.
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(exitMock.codes, stderrText).toEqual([0]);
    expect(stderrText).not.toContain("unexpected failure");
  });

  /** Runs a data command and presses Ctrl+C while it is in flight. */
  async function interrupted(command: readonly string[]): Promise<void> {
    captureStdout();
    const earlier = process.listeners("SIGINT");

    const run = runDataControlEntry(["node", "traycer", "data", ...command]);
    // Invoked directly: a real signal would also reach the test runner.
    const added = process
      .listeners("SIGINT")
      .filter((listener) => !earlier.includes(listener));
    for (const listener of added) listener("SIGINT");
    await run;

    expect(added).toHaveLength(1);
  }

  const MOVE_NOTE =
    "Stopping. If the move hasn't taken effect yet, Traycer puts everything back and starts again from the old folder.";

  it("says only that it is stopping on Ctrl+C during a command that changes nothing", async () => {
    await interrupted(["status"]);

    expect(stderrText).toBe("Stopping.\n");
  });

  it.each([
    {
      command: "cleanup",
      argv: ["cleanup", "m-00000000-0000-4000-8000-0000000000aa", "--yes"],
      note: "Stopping cleanup. Files already deleted stay deleted. Run `traycer data cleanup` again with the same move ID to continue.",
    },
    {
      command: "migrate",
      argv: ["migrate", "--to", "unused-destination", "--dry-run"],
      note: MOVE_NOTE,
    },
    { command: "recover", argv: ["recover"], note: MOVE_NOTE },
  ])("says what Ctrl+C does during data $command", async ({ argv, note }) => {
    await interrupted(argv);

    expect(stderrText.split("\n")[0]).toBe(note);
  });

  it("reports a failure through the fatal handler as unexpected, never as cancelled", async () => {
    captureStdout();
    const earlier = process.listeners("uncaughtException");

    const run = runDataControlEntry(["node", "traycer", "data", "status"]);
    const added = process
      .listeners("uncaughtException")
      .filter((listener) => !earlier.includes(listener));
    const lost = Object.assign(new Error("lost /private/path"), {
      code: "EIO",
    });
    for (const listener of added) listener(lost, "uncaughtException");
    await run;

    expect(added).toHaveLength(1);
    expect(stderrText).toContain(
      "unexpected failure (EIO); run `traycer data status`",
    );
    expect(stderrText).not.toContain("cancel");
    expect(stderrText).not.toContain("/private/path");
    expect(exitMock.codes).toContain(1);
  });

  it("resolves the image location from the supplied Windows profile", async () => {
    const useNativeWindows = process.platform === "win32";
    const paths = imageLocationPaths(home, useNativeWindows);
    const bootstrapDir = join(paths.profile, ".traycer-bootstrap");
    const stdoutText = captureStdout();

    await withWindowsPlatform(async () => {
      try {
        mkdirSync(bootstrapDir, { recursive: true });
        mkdirSync(paths.selectedRoot);
        writeFileSync(
          join(bootstrapDir, "location.json"),
          `${JSON.stringify({
            version: 1,
            generation: 2,
            root: paths.selectedRoot,
            migrationId: null,
          })}\n`,
        );

        await runDataControlEntry([
          "node",
          "traycer",
          "data",
          "--inspect-image-location",
          paths.profile,
        ]);

        expect(exitMock.codes).toEqual([0]);
        expect(JSON.parse(stdoutText())).toEqual({
          root: paths.selectedRoot,
          startup: "open",
        });
      } finally {
        removePaths(paths.cleanupPaths);
      }
    });
  });

  it("refuses a malformed Windows location instead of selecting the default root", async () => {
    const paths = imageLocationPaths(home, process.platform === "win32");
    const bootstrapDir = join(paths.profile, ".traycer-bootstrap");
    const stdoutText = captureStdout();

    await withWindowsPlatform(async () => {
      try {
        mkdirSync(bootstrapDir, { recursive: true });
        writeFileSync(join(bootstrapDir, "location.json"), "{ malformed");

        await runDataControlEntry([
          "node",
          "traycer",
          "data",
          "--inspect-image-location",
          paths.profile,
        ]);

        expect(exitMock.codes).toEqual([1]);
        expect(stdoutText()).toBe("");
      } finally {
        removePaths(paths.cleanupPaths);
      }
    });
  });
});
