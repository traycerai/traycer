import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  desktopAppRecordPath,
  serializeDesktopAppRecord,
} from "@traycer-clients/shared/host-update";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";

const home = vi.hoisted(() => ({ path: "" }));
vi.mock("../../store/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/paths")>()),
  hostHomeDir: () => home.path,
}));

import { installedAppEpoch } from "../app-epoch";

let app: string;

beforeEach(() => {
  home.path = mkdtempSync(join(tmpdir(), "traycer-app-epoch-"));
  app = join(home.path, "Traycer");
  writeFileSync(app, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home.path, { recursive: true, force: true });
});

function recordApp(compatibilityEpoch: number): void {
  writeFileSync(
    desktopAppRecordPath(home.path),
    serializeDesktopAppRecord({ compatibilityEpoch, executablePath: app }),
  );
}

describe("installedAppEpoch", () => {
  it("is the recorded app's number when the host runs the CLI itself", async () => {
    recordApp(2);
    expect(await installedAppEpoch("production")).toBe(2);
  });

  // The app's own CLI must not wait for a record the app may have failed to
  // write, nor believe the one an older app left.
  it("is this release's own number when the app runs the CLI", async () => {
    recordApp(2);
    vi.stubEnv("TRAYCER_HOST_UPDATE_INITIATOR", "desktop");
    expect(await installedAppEpoch("production")).toBe(
      CURRENT_CLIENT_COMPATIBILITY_EPOCH,
    );
  });

  it("is null where no app ever ran", async () => {
    expect(await installedAppEpoch("production")).toBeNull();
  });

  it("is null once the app was removed", async () => {
    recordApp(2);
    rmSync(app);
    expect(await installedAppEpoch("production")).toBeNull();
  });

  it("is null for a record it cannot read", async () => {
    writeFileSync(desktopAppRecordPath(home.path), "{");
    expect(await installedAppEpoch("production")).toBeNull();
  });
});
