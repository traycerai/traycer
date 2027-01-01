import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  desktopAppRecordPath,
  parseDesktopAppRecord,
  type DesktopAppRecord,
} from "@traycer-clients/shared/host-update";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";

const renameFailure = vi.hoisted(() => ({ armed: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (renameFailure.armed) throw new Error("no room");
      await actual.rename(from, to);
    },
  };
});

const warn = vi.hoisted(() => vi.fn());
vi.mock("../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
  describeLogError: (cause: unknown) => String(cause),
}));

import { recordInstalledDesktopApp } from "../desktop-app-record";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "traycer-desktop-app-record-"));
  vi.stubEnv("APPIMAGE", undefined);
});

afterEach(() => {
  renameFailure.armed = false;
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function recorded(home: string): DesktopAppRecord | null {
  return parseDesktopAppRecord(
    readFileSync(desktopAppRecordPath(home), "utf8"),
  );
}

describe("recordInstalledDesktopApp", () => {
  it("records this app's number and program, before any host was installed", async () => {
    const home = join(root, "not", "there", "yet");
    await recordInstalledDesktopApp(home);
    expect(recorded(home)).toEqual({
      compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
      executablePath: process.execPath,
    });
  });

  it("names the AppImage, whose running program is gone after the quit", async () => {
    vi.stubEnv("APPIMAGE", "/home/u/Traycer.AppImage");
    await recordInstalledDesktopApp(root);
    expect(recorded(root)?.executablePath).toBe("/home/u/Traycer.AppImage");
  });

  it("drops the previous app's number when it cannot write its own", async () => {
    await recordInstalledDesktopApp(root);
    renameFailure.armed = true;
    await recordInstalledDesktopApp(root);
    expect(await readdir(root)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("never throws, even when nothing there can be changed", async () => {
    mkdirSync(desktopAppRecordPath(root));
    await expect(recordInstalledDesktopApp(root)).resolves.toBeUndefined();
  });
});
