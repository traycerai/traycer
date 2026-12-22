import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronState = vi.hoisted(() => ({
  userDataPath: "",
  showOpenDialog: vi.fn(
    (
      ..._args: unknown[]
    ): Promise<{ canceled: boolean; filePaths: string[] }> =>
      Promise.resolve({ canceled: true, filePaths: [] }),
  ),
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string): string => {
      if (name !== "userData")
        throw new Error(`unexpected Electron path: ${name}`);
      return electronState.userDataPath;
    },
  },
  dialog: { showOpenDialog: electronState.showOpenDialog },
}));

vi.mock("../logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let userDataPath = "";

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), "traycer-open-dialog-"));
  electronState.userDataPath = userDataPath;
  electronState.showOpenDialog.mockReset();
  electronState.showOpenDialog.mockResolvedValue({
    canceled: true,
    filePaths: [],
  });
});

afterEach(() => {
  rmSync(userDataPath, { recursive: true, force: true });
});

describe("showOpenDialog remembered directories", () => {
  it("keeps the first selected path's directory per picker kind across restarts", async () => {
    const firstRun = await import("../open-dialog");
    const workspaceFolder = join(tmpdir(), "work", "project");
    const programFile = join(tmpdir(), "opt", "traycer", "bin", "agent");
    const loginFile = join(tmpdir(), "person", "Downloads", "accounts.csv");
    electronState.showOpenDialog
      .mockResolvedValueOnce({
        canceled: false,
        filePaths: [workspaceFolder, join(tmpdir(), "other", "project")],
      })
      .mockResolvedValueOnce({
        canceled: false,
        filePaths: [programFile, join(tmpdir(), "usr", "bin", "agent")],
      })
      .mockResolvedValueOnce({
        canceled: false,
        filePaths: [loginFile],
      });

    await firstRun.showOpenDialog("workspace", undefined, {
      properties: ["openFile", "openDirectory"],
    });
    await firstRun.showOpenDialog("program", undefined, {
      properties: ["openFile"],
    });
    await firstRun.showOpenDialog("login", undefined, {
      properties: ["openFile"],
    });

    vi.resetModules();
    const afterRestart = await import("../open-dialog");
    await afterRestart.showOpenDialog("workspace", undefined, {
      properties: ["openFile", "openDirectory"],
    });
    await afterRestart.showOpenDialog("program", undefined, {
      properties: ["openFile"],
    });
    await afterRestart.showOpenDialog("login", undefined, {
      properties: ["openFile"],
    });

    expect(electronState.showOpenDialog.mock.calls.slice(-3)).toEqual([
      [expect.objectContaining({ defaultPath: join(tmpdir(), "work") })],
      [
        expect.objectContaining({
          defaultPath: join(tmpdir(), "opt", "traycer", "bin"),
        }),
      ],
      [
        expect.objectContaining({
          defaultPath: join(tmpdir(), "person", "Downloads"),
        }),
      ],
    ]);
  });
});
