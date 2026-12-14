import { traycerDataRoot } from "@traycer/protocol/config/data-root";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeProbe } from "../home-binding";
import type {
  InstallServiceOptions,
  RestartStop,
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
  UninstallServiceOptions,
} from "../index";

const { assertNotInsideHostUnit } = vi.hoisted(() => ({
  assertNotInsideHostUnit: vi.fn(async () => undefined),
}));

vi.mock("../../host/cgroup-relocation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/cgroup-relocation")>();
  return { ...actual, assertNotInsideHostUnit };
});

const { serviceManagerRunsThisHome, SERVICE_RUNS_ANOTHER_HOME } =
  await import("../home-binding");
const { withServiceHomeBinding } = await import("../index");
const { CLI_ERROR_CODES } = await import("../../runner/errors");
const { hostPidMetadataPath, hostStopIntentPath, hostCliInvocationRecordPath } =
  await import("../../store/paths");

const label: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

function probe(
  platform: NodeJS.Platform,
  processHome: string,
  accountHome: () => string,
  realpath: (path: string) => string,
): HomeProbe {
  return { platform, processHome: () => processHome, accountHome, realpath };
}

describe("serviceManagerRunsThisHome", () => {
  it("accepts the same home", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/home/test-user",
          () => "/home/test-user",
          (path) => path,
        ),
      ),
    ).toBe(true);
  });

  it("rejects sudo without -H", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/home/alice",
          () => "/root",
          (path) => path,
        ),
      ),
    ).toBe(false);
  });

  it("treats a missing passwd entry as this home", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/home/test-user",
          () => {
            throw new Error("missing");
          },
          (path) => path,
        ),
      ),
    ).toBe(true);
  });

  it("rejects a root passwd home when HOME points elsewhere", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/home/test-user",
          () => "/",
          (path) => path,
        ),
      ),
    ).toBe(false);
  });

  it("rejects a strictly confined snap home", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/home/a/snap/app/12",
          () => "/home/a",
          (path) => path,
        ),
      ),
    ).toBe(false);
  });

  it("rejects a Windows USERPROFILE override", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "win32",
          "C:\\Users\\second",
          () => "C:\\Users\\first",
          (path) => path,
        ),
      ),
    ).toBe(false);
  });

  it("accepts a relocated Windows profile with different casing", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "win32",
          "D:\\Profiles\\TestUser",
          () => "d:\\profiles\\testuser",
          (path) => path,
        ),
      ),
    ).toBe(true);
  });

  it("rejects a Linux HOME that differs from passwd", () => {
    expect(
      serviceManagerRunsThisHome(
        probe(
          "linux",
          "/data/home/a",
          () => "/home/a",
          (path) => path,
        ),
      ),
    ).toBe(false);
  });

  it("accepts a symlinked home whose realpath matches the account home", () => {
    const canonical = (path: string): string =>
      path === "/home/link" ? "/vol/users/test-user" : path;
    expect(
      serviceManagerRunsThisHome(
        probe("linux", "/home/link", () => "/vol/users/test-user", canonical),
      ),
    ).toBe(true);
  });
});

let tempHome = "";
let testCliScript = "";
let originalHome: string | undefined;
let children: ChildProcess[] = [];

beforeEach(async () => {
  originalHome = process.env.HOME;
  tempHome = await mkdtemp(join(tmpdir(), "traycer-home-binding-"));
  process.env.HOME = tempHome;
  testCliScript = join(tempHome, "cli-entry.cjs");
  await writeFile(testCliScript, "process.exit(0);\n");
  assertNotInsideHostUnit.mockClear();
});

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.pid !== undefined)
      child.kill("SIGKILL");
  }
  children = [];
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  await rm(tempHome, { recursive: true, force: true });
});

function recordingBackend(): {
  readonly backend: ServiceController;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const backend: ServiceController = {
    install: async (_options: InstallServiceOptions) => {
      calls.push("install");
    },
    uninstall: async (_options: UninstallServiceOptions) => {
      calls.push("uninstall");
    },
    status: async () => {
      calls.push("status");
      return { state: "stopped", version: null, listenUrl: null, pid: null };
    },
    stop: async (_label: ServiceLabel, _options: StopServiceOptions) => {
      calls.push("stop");
    },
    start: async () => {
      calls.push("start");
    },
    restart: async () => {
      calls.push("restart");
    },
    hostStartAdoptionLabel: async () => {
      calls.push("hostStartAdoptionLabel");
      return label.id;
    },
    stopForRestart: async (): Promise<RestartStop> => {
      calls.push("stopForRestart");
      return { forcedRecycle: false };
    },
    relaunchAfterRestart: async () => {
      calls.push("relaunchAfterRestart");
    },
    relaunchRegistration: async () => {
      calls.push("relaunchRegistration");
      return { kind: "registered" };
    },
    takeoverDesktopRegistration: async () => {
      calls.push("takeoverDesktopRegistration");
      return { kind: "not-applicable" };
    },
    retireCompetingRegistration: async () => {
      calls.push("retireCompetingRegistration");
      return { kind: "not-applicable" };
    },
  };
  return { backend, calls };
}

function installOptions(): InstallServiceOptions {
  return {
    label,
    cli: { command: process.execPath, args: [testCliScript] },
    enableLinger: false,
    windowsBootRunLevel: null,
  };
}

function uninstallOptions(): UninstallServiceOptions {
  return { label, leaveForegroundRun: null };
}

async function expectRefusal(
  operation: () => Promise<unknown>,
  verb: string,
): Promise<void> {
  await expect(operation()).rejects.toMatchObject({
    code: CLI_ERROR_CODES.SERVICE_RUNS_ANOTHER_HOME,
    message: `${verb}: ${SERVICE_RUNS_ANOTHER_HOME}`,
  });
}

async function expectNoRefusalFiles(): Promise<void> {
  await expect(
    readFile(hostStopIntentPath(label.environment)),
  ).rejects.toMatchObject({ code: "ENOENT" });
  await expect(
    readFile(hostCliInvocationRecordPath(label.environment)),
  ).rejects.toMatchObject({ code: "ENOENT" });
}

/** A live process of this home, published in its `pid.json`. */
async function publishLiveHost(): Promise<ChildProcess> {
  const child = spawn(process.execPath, [
    "-e",
    "setInterval(() => undefined, 1000)",
  ]);
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  const path = hostPidMetadataPath(label.environment);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({
      pid: child.pid,
      hostId: "made-up-host",
      version: "1.0.0",
      websocketUrl: "ws://127.0.0.1:54998/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent",
      layer0: null,
      layer0Slot: null,
    }),
  );
  return child;
}

describe("withServiceHomeBinding for another home", () => {
  it("refuses install before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () =>
        withServiceHomeBinding(backend, () => false).install(installOptions()),
      "service install",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("refuses takeoverDesktopRegistration before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () =>
        withServiceHomeBinding(
          backend,
          () => false,
        ).takeoverDesktopRegistration(label),
      "service install --takeover",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("retires no competing registration for another home", async () => {
    const { backend, calls } = recordingBackend();
    await expect(
      withServiceHomeBinding(backend, () => false).retireCompetingRegistration(
        label,
      ),
    ).resolves.toEqual({ kind: "not-applicable" });
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("skips uninstall before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expect(
      withServiceHomeBinding(backend, () => false).uninstall(
        uninstallOptions(),
      ),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("refuses start before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () =>
        withServiceHomeBinding(backend, () => false).start(
          label,
          traycerDataRoot(),
        ),
      "service start",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("refuses restart before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () => withServiceHomeBinding(backend, () => false).restart(label),
      "service restart",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("refuses stopForRestart before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () =>
        withServiceHomeBinding(backend, () => false).stopForRestart(label, {
          stagedUpdate: false,
          force: false,
        }),
      "service restart",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("refuses relaunchAfterRestart before recording or invoking the backend", async () => {
    const { backend, calls } = recordingBackend();
    await expectRefusal(
      () =>
        withServiceHomeBinding(backend, () => false).relaunchAfterRestart(
          label,
          { forcedRecycle: false },
        ),
      "service restart",
    );
    expect(calls).toEqual([]);
    await expectNoRefusalFiles();
  });

  it("plain stop resolves when this home has no published host", async () => {
    const { backend, calls } = recordingBackend();
    await expect(
      withServiceHomeBinding(backend, () => false).stop(label, {
        stagedUpdate: false,
        force: false,
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await expect(
      readFile(hostStopIntentPath(label.environment)),
    ).resolves.toBeTruthy();
  });

  it("plain stop refuses a live published host from this home", async () => {
    const { backend, calls } = recordingBackend();
    const child = await publishLiveHost();
    await expect(
      withServiceHomeBinding(backend, () => false).stop(label, {
        stagedUpdate: false,
        force: false,
      }),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: `host stop: the host (pid=${child.pid}) is still running after the stop request; stop did not take effect. Re-run with --force to stop it anyway (running terminal sessions and in-flight agent work will be killed).`,
    });
    expect(calls).toEqual([]);
  });

  it("force stop kills this home's published host without calling the backend", async () => {
    const { backend, calls } = recordingBackend();
    const child = await publishLiveHost();
    const exited = new Promise<void>((resolve) =>
      child.once("exit", () => resolve()),
    );
    await expect(
      withServiceHomeBinding(backend, () => false).stop(label, {
        stagedUpdate: false,
        force: true,
      }),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([]);
    await exited;
    // The supervisor of this home's host reads it to leave the death alone.
    await expect(
      readFile(hostStopIntentPath(label.environment)),
    ).resolves.toBeTruthy();
  });

  it.each([
    {
      force: false,
      message:
        "host stop: could not confirm the host stopped, because its pid record is unreadable. Run 'traycer host status' to check.",
    },
    {
      force: true,
      message:
        "host stop --force: could not confirm the host stopped, because its pid record is unreadable. Run 'traycer host status' to check.",
    },
  ])(
    "stop (force=$force) refuses an unreadable pid record",
    async ({ force, message }) => {
      const { backend, calls } = recordingBackend();
      await mkdir(dirname(hostPidMetadataPath(label.environment)), {
        recursive: true,
      });
      await writeFile(hostPidMetadataPath(label.environment), "not-json");
      await expect(
        withServiceHomeBinding(backend, () => false).stop(label, {
          stagedUpdate: false,
          force,
        }),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
        message,
      });
      expect(calls).toEqual([]);
    },
  );
});

it("passes every service method unchanged when the manager runs this home", async () => {
  const { backend, calls } = recordingBackend();
  const controller = withServiceHomeBinding(backend, () => true);
  await controller.install(installOptions());
  await controller.takeoverDesktopRegistration(label);
  await controller.retireCompetingRegistration(label);
  await controller.uninstall(uninstallOptions());
  await controller.start(label, traycerDataRoot());
  await controller.restart(label);
  await controller.stopForRestart(label, { stagedUpdate: false, force: false });
  await controller.relaunchAfterRestart(label, { forcedRecycle: false });
  await controller.stop(label, { stagedUpdate: false, force: false });
  await controller.stop(label, { stagedUpdate: false, force: true });
  expect(calls).toEqual([
    "install",
    "takeoverDesktopRegistration",
    "retireCompetingRegistration",
    "uninstall",
    "start",
    "restart",
    "stopForRestart",
    "relaunchAfterRestart",
    "stop",
    "stop",
  ]);
});
