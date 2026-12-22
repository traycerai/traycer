import type { OpenDialogOptions } from "electron";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type OpenDialogModule = typeof import("../open-dialog");

interface PickerFixtures {
  readonly workspaceDir: string;
  readonly workspaceFolder: string;
  readonly otherWorkspaceFolder: string;
  readonly programDir: string;
  readonly programFile: string;
  readonly otherProgramFile: string;
  readonly loginDir: string;
  readonly loginFile: string;
}

const WORKSPACE_OPTIONS: OpenDialogOptions = {
  properties: ["openDirectory", "multiSelections", "createDirectory"],
};

const PROGRAM_OPTIONS: OpenDialogOptions = {
  properties: ["openFile"],
};

const LOGIN_OPTIONS: OpenDialogOptions = {
  title: "Import logins from a cookie file",
  properties: ["openFile"],
  filters: [
    { name: "Cookie exports", extensions: ["txt", "json"] },
    { name: "All files", extensions: ["*"] },
  ],
};

const electronState = vi.hoisted(() => ({
  userDataPath: "",
  homePath: "",
  downloadsPath: "",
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
      if (name === "userData") return electronState.userDataPath;
      if (name === "home") return electronState.homePath;
      if (name === "downloads") return electronState.downloadsPath;
      throw new Error(`unexpected Electron path: ${name}`);
    },
  },
  dialog: { showOpenDialog: electronState.showOpenDialog },
}));

vi.mock("../logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let tempRoot = "";
let userDataPath = "";
let homePath = "";
let downloadsPath = "";

function createPickerFixtures(root: string): PickerFixtures {
  const workspaceDir = join(root, "work");
  const workspaceFolder = join(workspaceDir, "project");
  const otherWorkspaceFolder = join(root, "other", "project");
  const programDir = join(root, "opt", "traycer", "bin");
  const programFile = join(programDir, "agent");
  const otherProgramDir = join(root, "usr", "bin");
  const otherProgramFile = join(otherProgramDir, "agent");
  const loginDir = join(root, "person", "Downloads");
  const loginFile = join(loginDir, "accounts.csv");

  mkdirSync(workspaceFolder, { recursive: true });
  mkdirSync(otherWorkspaceFolder, { recursive: true });
  mkdirSync(programDir, { recursive: true });
  mkdirSync(otherProgramDir, { recursive: true });
  mkdirSync(loginDir, { recursive: true });
  writeFileSync(programFile, "");
  writeFileSync(otherProgramFile, "");
  writeFileSync(loginFile, "");

  return {
    workspaceDir,
    workspaceFolder,
    otherWorkspaceFolder,
    programDir,
    programFile,
    otherProgramFile,
    loginDir,
    loginFile,
  };
}

function queueSelections(fixtures: PickerFixtures): void {
  electronState.showOpenDialog
    .mockResolvedValueOnce({
      canceled: false,
      filePaths: [fixtures.workspaceFolder, fixtures.otherWorkspaceFolder],
    })
    .mockResolvedValueOnce({
      canceled: false,
      filePaths: [fixtures.programFile, fixtures.otherProgramFile],
    })
    .mockResolvedValueOnce({
      canceled: false,
      filePaths: [fixtures.loginFile],
    });
}

async function openAllPickers(dialogModule: OpenDialogModule): Promise<void> {
  await dialogModule.showOpenDialog("workspace", undefined, WORKSPACE_OPTIONS);
  await dialogModule.showOpenDialog("program", undefined, PROGRAM_OPTIONS);
  await dialogModule.showOpenDialog("login", undefined, LOGIN_OPTIONS);
}

beforeEach(() => {
  vi.resetModules();
  tempRoot = mkdtempSync(join(tmpdir(), "traycer-open-dialog-"));
  userDataPath = join(tempRoot, "user-data");
  homePath = join(tempRoot, "home");
  downloadsPath = join(tempRoot, "downloads");
  mkdirSync(userDataPath);
  mkdirSync(homePath);
  mkdirSync(downloadsPath);
  electronState.userDataPath = userDataPath;
  electronState.homePath = homePath;
  electronState.downloadsPath = downloadsPath;
  electronState.showOpenDialog.mockReset();
  electronState.showOpenDialog.mockResolvedValue({
    canceled: true,
    filePaths: [],
  });
});

afterEach(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("showOpenDialog remembered directories", () => {
  it("starts in home for workspace and program and downloads for login on first use", async () => {
    const dialogModule = await import("../open-dialog");

    await openAllPickers(dialogModule);

    expect(electronState.showOpenDialog.mock.calls).toEqual([
      [{ ...WORKSPACE_OPTIONS, defaultPath: homePath }],
      [{ ...PROGRAM_OPTIONS, defaultPath: homePath }],
      [{ ...LOGIN_OPTIONS, defaultPath: downloadsPath }],
    ]);
  });

  it("keeps the first selected path's directory per picker kind across restarts", async () => {
    const fixtures = createPickerFixtures(tempRoot);
    queueSelections(fixtures);
    const firstRun = await import("../open-dialog");

    await openAllPickers(firstRun);

    vi.resetModules();
    const afterRestart = await import("../open-dialog");
    await openAllPickers(afterRestart);

    expect(electronState.showOpenDialog.mock.calls.slice(-3)).toEqual([
      [{ ...WORKSPACE_OPTIONS, defaultPath: fixtures.workspaceDir }],
      [{ ...PROGRAM_OPTIONS, defaultPath: fixtures.programDir }],
      [{ ...LOGIN_OPTIONS, defaultPath: fixtures.loginDir }],
    ]);
  });

  it("keeps the earlier folder when a later pick is cancelled", async () => {
    const fixtures = createPickerFixtures(tempRoot);
    queueSelections(fixtures);
    const firstRun = await import("../open-dialog");

    await openAllPickers(firstRun);
    await openAllPickers(firstRun);
    await openAllPickers(firstRun);

    vi.resetModules();
    const afterRestart = await import("../open-dialog");
    await openAllPickers(afterRestart);

    expect(electronState.showOpenDialog.mock.calls.slice(-6)).toEqual([
      [{ ...WORKSPACE_OPTIONS, defaultPath: fixtures.workspaceDir }],
      [{ ...PROGRAM_OPTIONS, defaultPath: fixtures.programDir }],
      [{ ...LOGIN_OPTIONS, defaultPath: fixtures.loginDir }],
      [{ ...WORKSPACE_OPTIONS, defaultPath: fixtures.workspaceDir }],
      [{ ...PROGRAM_OPTIONS, defaultPath: fixtures.programDir }],
      [{ ...LOGIN_OPTIONS, defaultPath: fixtures.loginDir }],
    ]);
  });

  it("falls back to the first-use folder when the remembered folder has been deleted", async () => {
    const fixtures = createPickerFixtures(tempRoot);
    queueSelections(fixtures);
    const firstRun = await import("../open-dialog");

    await openAllPickers(firstRun);

    rmSync(fixtures.workspaceDir, { recursive: true, force: true });
    rmSync(fixtures.programDir, { recursive: true, force: true });
    rmSync(fixtures.loginDir, { recursive: true, force: true });

    await openAllPickers(firstRun);

    vi.resetModules();
    const afterRestart = await import("../open-dialog");
    await openAllPickers(afterRestart);

    expect(electronState.showOpenDialog.mock.calls.slice(-6)).toEqual([
      [{ ...WORKSPACE_OPTIONS, defaultPath: homePath }],
      [{ ...PROGRAM_OPTIONS, defaultPath: homePath }],
      [{ ...LOGIN_OPTIONS, defaultPath: downloadsPath }],
      [{ ...WORKSPACE_OPTIONS, defaultPath: homePath }],
      [{ ...PROGRAM_OPTIONS, defaultPath: homePath }],
      [{ ...LOGIN_OPTIONS, defaultPath: downloadsPath }],
    ]);
  });
});
