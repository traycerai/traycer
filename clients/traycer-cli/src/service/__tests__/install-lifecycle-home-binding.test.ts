import { stubHome } from "../../../../../scripts/test-home";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os"; // home-use homedir fixture service account probe
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InstallServiceOptions,
  RestartStop,
  ServiceController,
  ServiceLabel,
  StopServiceOptions,
  UninstallServiceOptions,
} from "../index";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  installLabels: [] as string[],
  serviceState: "not-installed" as
    | "running"
    | "stopped"
    | "not-installed"
    | "externally-managed",
  platform: process.platform as NodeJS.Platform,
  accountHome: "",
  backend: null as ServiceController | null,
}));

function makeRecordedServiceManager(): ServiceController {
  const unimplemented = (): never => {
    throw new Error("unexpected service manager operation");
  };
  return {
    install: async (options: InstallServiceOptions) => {
      mocks.calls.push("install");
      mocks.installLabels.push(options.label.id);
    },
    uninstall: async (_options: UninstallServiceOptions) => {
      mocks.calls.push("uninstall");
    },
    status: async () => {
      mocks.calls.push("status");
      return {
        state: mocks.serviceState,
        version: null,
        listenUrl: null,
        pid: null,
      };
    },
    stop: async (_label: ServiceLabel, _options: StopServiceOptions) => {
      mocks.calls.push("stop");
    },
    start: async () => {
      mocks.calls.push("start");
    },
    restart: unimplemented,
    stopForRestart: async (): Promise<RestartStop> => {
      mocks.calls.push("stopForRestart");
      return { forcedRecycle: false };
    },
    relaunchAfterRestart: unimplemented,
    relaunchRegistration: async () => {
      mocks.calls.push("relaunchRegistration");
      return { kind: "registered" };
    },
    hostStartAdoptionLabel: async (label) => {
      mocks.calls.push("hostStartAdoptionLabel");
      return label.id;
    },
    retireCompetingRegistration: async () => ({
      kind: "not-applicable",
    }),
    takeoverDesktopRegistration: async () => ({ kind: "not-applicable" }),
  };
}

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, platform: () => mocks.platform };
});

vi.mock("../home-binding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      get platform() {
        return mocks.platform;
      },
      processHome: homedir, // home-use homedir fixture service account probe
      accountHome: () => mocks.accountHome,
    },
  };
});

vi.mock("../platforms/linux", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platforms/linux")>();
  return {
    ...actual,
    createLinuxController: () => {
      if (mocks.backend === null) throw new Error("missing recorded backend");
      return mocks.backend;
    },
  };
});

vi.mock("../platforms/macos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platforms/macos")>();
  return {
    ...actual,
    createMacosController: () => {
      if (mocks.backend === null) throw new Error("missing recorded backend");
      return mocks.backend;
    },
  };
});

vi.mock("../platforms/windows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platforms/windows")>();
  return {
    ...actual,
    createWindowsController: () => {
      if (mocks.backend === null) throw new Error("missing recorded backend");
      return {
        ...mocks.backend,
        prepareUnattendedHostSwap: async () => null,
        startForWindowsRecovery: async () => undefined,
      };
    },
  };
});

vi.mock("../cli-invocation-record", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../cli-invocation-record")>();
  return {
    ...actual,
    runServiceRegistrationWithInvocationRecord: async (options: {
      readonly register: () => Promise<void>;
    }) => options.register(),
    runServiceUninstallWithInvocationRecord: async (options: {
      readonly uninstall: () => Promise<void>;
    }) => options.uninstall(),
    runServiceRemovalWithInvocationRecord: async (options: {
      readonly remove: () => Promise<unknown>;
    }) => options.remove(),
  };
});

vi.mock("../../host/stop-intent", () => ({
  clearStopIntent: async () => undefined,
  isSameStopIntent: () => false,
  readStopIntent: async () => null,
  stopIntentIdentity: () => "made-up-stop-intent",
  writeStopIntent: async () => true,
}));

vi.mock("../../host/cgroup-relocation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/cgroup-relocation")>();
  return {
    ...actual,
    assertNotInsideHostUnit: async () => undefined,
  };
});

vi.mock("../cli-binary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-binary")>();
  return {
    ...actual,
    resolveServiceCliInvocation: async () => ({
      command: "/made-up/traycer",
      args: [],
    }),
  };
});

const { createServiceController, serviceLabelFor } = await import("../index");
const { NO_INSTALL_PHASE_HOOKS } = await import("../../installer");
const { createBytesOnlyInstallLifecycle, createServiceInstallLifecycle } =
  await import("../install-lifecycle");
const { CLI_ERROR_CODES } = await import("../../runner/errors");
const { SERVICE_RUNS_ANOTHER_HOME } = await import("../home-binding");
const { hostPidMetadataPath } = await import("../../store/paths");

let tempHome = "";
let originalPlatform: PropertyDescriptor | undefined;
let children: ChildProcess[] = [];

beforeEach(async () => {
  tempHome = await mkdtemp(join(tmpdir(), "traycer-install-home-binding-"));
  stubHome(tempHome, vi);
  vi.stubEnv("DEV_DESKTOP_SLOT", undefined);
  mocks.accountHome = tempHome;
  mocks.platform = process.platform;
  mocks.calls.length = 0;
  mocks.installLabels.length = 0;
  mocks.serviceState = "not-installed";
  mocks.backend = makeRecordedServiceManager();
  originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
});

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.pid !== undefined) {
      await new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
        child.kill("SIGKILL");
      });
    }
  }
  children = [];
  if (originalPlatform !== undefined)
    Object.defineProperty(process, "platform", originalPlatform);
  vi.unstubAllEnvs();
  mocks.accountHome = "";
  mocks.backend = null;
  await rm(tempHome, { recursive: true, force: true });
});

const label: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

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
  expect(path).toBe(join(tempHome, ".traycer", "host", "pid.json"));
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

describe("install lifecycle home binding", () => {
  it.each([
    { command: "host install" as const, force: false },
    { command: "host install" as const, force: true },
    { command: "host update" as const, force: false },
    { command: "host update" as const, force: true },
  ])(
    "refuses $command with force=$force before reaching the service manager",
    async ({ command, force }) => {
      const child = await publishLiveHost();
      mocks.accountHome = tempHome;
      stubHome(join(tempHome, "second-home"), vi);

      const lifecycle = createServiceInstallLifecycle({
        stagedUpdate: false,
        command,
        environment: "production",
        bootstrap: null,
        force,
        onWillStopHost: null,
        hooks: NO_INSTALL_PHASE_HOOKS,
      });

      await expect(lifecycle.lifecycle.beforeSwap()).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_RUNS_ANOTHER_HOME,
        message: `${command}: ${SERVICE_RUNS_ANOTHER_HOME}`,
      });
      expect(mocks.calls).toEqual([]);
      expect(child.exitCode).toBeNull();
      expect(child.kill(0)).toBe(true);
    },
  );

  it("registers the selected dev-slot stack when it belongs to this home", async () => {
    const slot = "install-test-0606";
    vi.stubEnv("DEV_DESKTOP_SLOT", slot);
    const expectedLabel = serviceLabelFor("dev");

    const lifecycle = createServiceInstallLifecycle({
      stagedUpdate: false,
      command: "host install",
      environment: "dev",
      bootstrap: { enableLinger: false, allowSelfInvocation: true },
      force: false,
      onWillStopHost: null,
      hooks: NO_INSTALL_PHASE_HOOKS,
    });
    await lifecycle.lifecycle.beforeSwap();
    await lifecycle.lifecycle.afterSwap();

    expect(expectedLabel.id).toBe(`ai.traycer.host.dev.${slot}`);
    expect(mocks.calls).toContain("status");
    expect(mocks.installLabels).toEqual([expectedLabel.id]);
  });

  it("does not restore another home's running Windows service after an aborted bytes-only swap", async () => {
    mocks.platform = "win32";
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    mocks.accountHome = join(tempHome, "account-home");
    mocks.serviceState = "running";
    const controller = createServiceController();
    const start = vi.spyOn(controller, "start");
    const lifecycle = createBytesOnlyInstallLifecycle(
      controller,
      label,
      false,
      NO_INSTALL_PHASE_HOOKS,
    );

    await lifecycle.beforeSwap();
    await lifecycle.restartAfterAbortedSwap();

    expect(mocks.calls).toContain("status");
    expect(start).not.toHaveBeenCalled();
    expect(mocks.calls).not.toContain("start");
  });
});
