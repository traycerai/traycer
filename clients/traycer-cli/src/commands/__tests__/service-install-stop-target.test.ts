import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os"; // home-use homedir read mocked temporary service directory
import { dirname, join } from "node:path";
import {
  afterAll,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DESKTOP_HOST_REMOVAL_STATE_PATH_ENV } from "@traycer-clients/shared/host-lifecycle";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { CommandContext } from "../../runner/runner";
import type { ProcessRunner } from "../../service/platforms/macos";
import type { ServiceInstallArgs } from "../service-install";
import { writeInstalledHostFixture } from "./service-install-host-fixture";

// A `host service install --takeover` that Desktop's force restart bound to
// one host process (`--expect-host-pid`) holds the whole command to that
// host: the takeover's stop AND the install after it, whose bootouts and
// bootstrap recovery reach whatever the label runs. The install here is the
// real macOS controller over a recording runner, so what is refused is the
// controller's own `launchctl` call. The confirmed restart cases stage the
// stop as complete, when the host the person confirmed is gone and another
// can publish. The down-only fallback exercises the real takeover too.

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    takeoverMock: vi.fn(),
    // Runs after each capability check the command makes, so a test can publish
    // a host at one chosen check.
    afterCapabilityCheck: null as (() => void) | null,
    atContenderCallback: null as (() => void) | null,
    realController: null as import("../../service").ServiceController | null,
  })),
);

vi.mock("../../host/update-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-mutation")>();
  return {
    ...actual,
    takeoverDesktopRegistrationWithAttempt: (
      ...callArgs: Parameters<typeof mocks.takeoverMock>
    ) => mocks.takeoverMock(...callArgs),
  };
});

vi.mock("../../host/update-contender", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-contender")>();
  return {
    ...actual,
    withCliUpdateContender: (
      ...callArgs: Parameters<typeof actual.withCliUpdateContender>
    ) => {
      const [options, run] = callArgs;
      return actual.withCliUpdateContender(
        options,
        (capability, lock, context) => {
          mocks.atContenderCallback?.();
          return run(capability, lock, context);
        },
      );
    },
    requireCliUpdateMutationCapability: async (
      ...callArgs: Parameters<typeof actual.requireCliUpdateMutationCapability>
    ) => {
      await actual.requireCliUpdateMutationCapability(...callArgs);
      mocks.afterCapabilityCheck?.();
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => {
      if (mocks.realController === null) {
        throw new Error("no controller staged for this test");
      }
      return mocks.realController;
    },
    resolveServiceCliInvocation: async () => ({
      command: "/usr/local/bin/traycer",
      args: [] as string[],
    }),
  };
});

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    runSignInPreflight: async () => ({
      state: "signed-in" as const,
      reason: null,
    }),
    maybeProvisionCredential: async () => null,
  };
});

vi.mock("../../host/attested-install-runtime", () => ({
  attestInstallRuntime: async () => ({
    installGeneration: null,
    runtimeVersion: null,
    runtimeWasNull: false,
  }),
}));

// The real `publishHostStartAdoption` waits for a supervisor to acknowledge a
// spawn that never happens under a recording runner.
vi.mock("../../host/host-start-adoption", () => ({
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => undefined,
    cancel: async () => undefined,
  }),
}));

// `node:os.homedir()` is mocked so the lock, `pid.json`, the launcher and the
// plist all live under a temp home, never the operator's real one. One home
// for the file, emptied between tests: the modules under test bind their
// paths when first loaded, and the contender's lock handles must stay in the
// module instance that issued them, so the registry is not reset.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-service-install-stop-target-test-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

afterAll(() => {
  if (osHome.current !== "") {
    rmSync(osHome.current, { recursive: true, force: true });
  }
});

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

// The install boots the loaded job out, then polls `launchctl print` until
// launchd says it is gone; a runner that always answers success would leave
// it "loaded" for the whole wait. The print that follows a bootout answers
// not-found.
function drainsAfterBootout(runner: ProcessRunner): ProcessRunner {
  let bootedOut = false;
  return async (command, args, options) => {
    if (args[0] === "bootout") bootedOut = true;
    else if (args[0] === "print" && bootedOut) {
      bootedOut = false;
      return {
        stdout: "",
        stderr: 'Could not find service "x" in domain for user gui: 501\n',
        exitCode: 113,
      };
    }
    return runner(command, args, options);
  };
}

const CONFIRMED_HOST = { pid: 4242, startIdentity: "linux:boot-a 4242" };

function boundTakeoverArgs(): ServiceInstallArgs {
  return {
    enableLinger: true,
    startAtBoot: false,
    runAsAdministrator: false,
    allowSelfInvocation: false,
    takeover: true,
    attemptAdoption: null,
    lifecycleOrigin: "desktop",
    expectedHost: CONFIRMED_HOST,
  };
}

aroundEach(commandTest.run);

describe.skipIf(process.platform === "win32")(
  "host service install --takeover bound to one host process, through the macOS controller",
  () => {
    beforeEach(async () => {
      const home = homedir(); // home-use homedir read mocked temporary service directory
      for (const entry of readdirSync(home)) {
        rmSync(join(home, entry), { recursive: true, force: true });
      }
      // Registration starts the installed host; the command refuses without a
      // real install record and executable.
      writeInstalledHostFixture(
        (await import("../../store/paths")).hostInstallRecordPath("production"),
      );
      mocks.takeoverMock.mockReset();
      mocks.takeoverMock.mockResolvedValue({
        kind: "cli-host-stopped",
        cooperativeStop: "stopped",
      });
      mocks.realController = null;
      mocks.afterCapabilityCheck = null;
      mocks.atContenderCallback = null;
      await import("../service-install");
    });

    async function writePidMetadata(published: {
      readonly pid: number;
      readonly identity: string | null;
    }): Promise<void> {
      const { hostPidMetadataPath } = await import("../../store/paths");
      const path = hostPidMetadataPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify({
          pid: published.pid,
          hostId: "host-b",
          version: "1.9.0",
          websocketUrl: `ws://127.0.0.1:${String(published.pid)}/rpc`,
          startedAt: "2026-09-01T00:00:00.000Z",
          processStartIdentity: published.identity,
        }),
        "utf8",
      );
    }

    // A live host other than the confirmed one: this test process.
    async function publishReplacement(): Promise<void> {
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      await writePidMetadata({
        pid: process.pid,
        identity: ownProcessStartIdentity(),
      });
    }

    describe("disabled macOS fallback", () => {
      const domain = `gui/${process.getuid?.() ?? 0}`;
      const label = "ai.traycer.host";
      const absent = {
        stdout: "",
        stderr: "Could not find specified service",
        exitCode: 113,
      };
      let confirmedStart: Pick<ServiceInstallArgs, "expectedInstallGeneration">;
      let confirmedRepair: Pick<
        ServiceInstallArgs,
        "enableDisabledFallback" | "expectedInstallGeneration"
      >;

      beforeEach(async () => {
        const actual = await vi.importActual<
          typeof import("../../host/update-mutation")
        >("../../host/update-mutation");
        mocks.takeoverMock.mockImplementation(
          actual.takeoverDesktopRegistrationWithAttempt,
        );
        const { readHostInstallRecord } =
          await import("../../manifest/host-install");
        const installed = await readHostInstallRecord("production");
        if (installed === null)
          throw new Error("missing installed host fixture");
        confirmedStart = {
          expectedInstallGeneration: encodeInstallGeneration(installed),
        };
        confirmedRepair = { ...confirmedStart, enableDisabledFallback: true };
      });

      async function install(
        overrides: Partial<ServiceInstallArgs>,
        runner: ProcessRunner,
      ) {
        const { createMacosController } =
          await import("../../service/platforms/macos");
        const { buildServiceInstallCommand } =
          await import("../service-install");
        mocks.realController = createMacosController(runner);
        const platform = Object.getOwnPropertyDescriptor(process, "platform");
        if (!platform) throw new Error("missing platform");
        vi.stubEnv(
          DESKTOP_HOST_REMOVAL_STATE_PATH_ENV,
          join(homedir(), "removal.json"), // home-use homedir fixture mocked removal record
        );
        Object.defineProperty(process, "platform", { value: "darwin" });
        try {
          return await buildServiceInstallCommand({
            ...boundTakeoverArgs(),
            expectedHost: "down",
            ...overrides,
          })(fakeCtx());
        } finally {
          vi.unstubAllEnvs();
          Object.defineProperty(process, "platform", platform);
        }
      }

      function launchd(
        scenario:
          | "unloaded"
          | "loaded"
          | "approval"
          | "race"
          | "republished"
          | "denied"
          | "still-disabled"
          | "unreadable"
          | "already-enabled"
          | "bootstrap-race"
          | "removed"
          | "revoked"
          | "raw-job"
          | "replaced",
      ) {
        let enabled = scenario === "already-enabled";
        const revoked = new Error("lost install authority");
        let bootstrapRaced = false;
        const mutations: string[][] = [];
        const runner: ProcessRunner = async (command, args) => {
          const [verb, target] = args;
          const {
            serviceManifestPath,
            serviceLauncherScriptPath,
            serviceLabelFor,
          } = await import("../../service/label");
          const service = serviceLabelFor("production");
          const manifest = serviceManifestPath(service);
          const written = existsSync(manifest);
          if (verb === "print-disabled") {
            if (scenario === "unreadable")
              return {
                stdout: "disabled services = {",
                stderr: "",
                exitCode: 0,
              };
            return {
              stdout: `disabled services = {\n  "${label}.agent" => ${scenario === "approval" ? "disabled" : "enabled"}\n  "${label}" => ${enabled ? "enabled" : "disabled"}\n}`,
              stderr: "",
              exitCode: 0,
            };
          }
          if (verb === "print") {
            if (
              target?.endsWith(".agent") &&
              (scenario === "loaded" || (scenario === "race" && written))
            ) {
              return {
                stdout: `path = /Applications/Traycer.app/Contents/Library/LaunchAgents/${label}.agent.plist\nstate = running`,
                stderr: "",
                exitCode: 0,
              };
            }
            if (
              scenario === "revoked" &&
              written &&
              target?.endsWith(".agent")
            ) {
              mocks.afterCapabilityCheck = () => {
                throw revoked;
              };
            }
            if (
              bootstrapRaced ||
              (scenario === "raw-job" && target?.endsWith(`/${label}`))
            )
              return {
                stdout: "path = /other/agent.plist",
                stderr: "",
                exitCode: 0,
              };
            if (scenario === "removed" && written)
              writeFileSync(
                join(homedir(), "removal.json"), // home-use homedir fixture mocked removal record
                '{"removedByUser":true}',
              );
            if (scenario === "republished" && written)
              await publishReplacement();
            return absent;
          }
          mutations.push([command, ...args]);
          if (verb === "bootout") throw new Error("unexpected bootout");
          if (verb === "enable") {
            expect(readFileSync(manifest, "utf8")).toContain(
              serviceLauncherScriptPath(service),
            );
            expect(
              readFileSync(serviceLauncherScriptPath(service), "utf8"),
            ).toContain("host");
            if (scenario === "replaced") writeFileSync(manifest, "foreign");
            if (scenario === "denied") throw new Error("enable refused");
            enabled = scenario !== "still-disabled";
          }
          if (verb === "bootstrap" && scenario === "bootstrap-race") {
            bootstrapRaced = true;
            const { ProcessRunError } =
              await import("../../service/process-runner");
            throw new ProcessRunError(
              "bootstrap failed",
              command,
              args,
              37,
              "",
              "Service is already loaded",
            );
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        };
        return { runner, mutations, revoked };
      }

      it.each(["unloaded", "loaded"] as const)(
        "reports the disabled CLI label before takeover with Desktop %s",
        async (scenario) => {
          const { runner, mutations } = launchd(scenario);
          await expect(install({}, runner)).rejects.toMatchObject({
            code: "E_HOST_FALLBACK_DISABLED",
          });
          expect(mutations).toEqual([]);
        },
      );

      it("enables only the confirmed user label, reads it back and starts the new registration", async () => {
        const { runner, mutations } = launchd("unloaded");
        await expect(install(confirmedRepair, runner)).resolves.toMatchObject({
          exitCode: 0,
        });
        expect(mutations).toEqual([
          ["launchctl", "enable", `${domain}/${label}`],
          ["launchctl", "bootstrap", domain, expect.any(String)],
          ["launchctl", "kickstart", `${domain}/${label}`],
        ]);
      });

      it("starts the confirmed installation through an enabled fallback", async () => {
        const { runner, mutations } = launchd("already-enabled");
        await expect(install(confirmedStart, runner)).resolves.toMatchObject({
          exitCode: 0,
        });
        expect(mutations.map((call) => call[1])).toEqual([
          "bootstrap",
          "kickstart",
        ]);
      });

      it("reports a disabled fallback even when the installation matches", async () => {
        const { runner, mutations } = launchd("unloaded");
        await expect(install(confirmedStart, runner)).rejects.toMatchObject({
          code: "E_HOST_FALLBACK_DISABLED",
        });
        expect(mutations).toEqual([]);
      });

      it("rejects a blank generation on manual start", async () => {
        const { runner, mutations } = launchd("already-enabled");
        await expect(
          install({ expectedInstallGeneration: "   " }, runner),
        ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
        expect(mutations).toEqual([]);
      });

      it("rejects a generation outside a down-only takeover", async () => {
        const { runner, mutations } = launchd("already-enabled");
        await expect(
          install({ ...confirmedStart, takeover: false }, runner),
        ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
        expect(mutations).toEqual([]);
      });

      it.each([undefined, null, ""] as const)(
        "requires a nonempty install generation for fallback consent (%o)",
        async (expectedInstallGeneration) => {
          const { runner, mutations } = launchd("unloaded");
          await expect(
            install({ ...confirmedRepair, expectedInstallGeneration }, runner),
          ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
          expect(mutations).toEqual([]);
        },
      );

      it.each([false, true])(
        "refuses takeover if the installation changed while waiting for the lock (explicit repair: %s)",
        async (explicitRepair) => {
          const { runner, mutations } = launchd(
            explicitRepair ? "unloaded" : "already-enabled",
          );
          const { hostInstallRecordPath } = await import("../../store/paths");
          const recordPath = hostInstallRecordPath("production");
          const installed = JSON.parse(readFileSync(recordPath, "utf8")) as {
            installedAt: string;
            [key: string]: unknown;
          };
          mocks.atContenderCallback = () => {
            writeFileSync(
              recordPath,
              JSON.stringify({
                ...installed,
                installedAt: "2026-09-02T00:00:00.000Z",
              }),
              "utf8",
            );
          };
          await expect(
            install(explicitRepair ? confirmedRepair : confirmedStart, runner),
          ).rejects.toMatchObject({ code: "E_SERVICE_INSTALL_FAILED" });
          expect(mutations).toEqual([]);
          expect(mocks.takeoverMock).not.toHaveBeenCalled();
        },
      );

      it.each([
        "loaded",
        "approval",
        "race",
        "republished",
        "unreadable",
        "already-enabled",
        "removed",
        "raw-job",
      ] as const)("refuses to enable on %s", async (scenario) => {
        const { runner, mutations } = launchd(scenario);
        await expect(install(confirmedRepair, runner)).rejects.toMatchObject({
          code:
            scenario === "republished"
              ? "E_HOST_RESTART_TARGET_CHANGED"
              : "E_SERVICE_INSTALL_FAILED",
        });
        expect(mutations).toEqual([]);
      });

      it("propagates revoked update authority immediately before enable", async () => {
        const { runner, mutations, revoked } = launchd("revoked");
        await expect(install(confirmedRepair, runner)).rejects.toBe(revoked);
        expect(mutations).toEqual([]);
      });

      it.each(["unrecognized", "symlinked"] as const)(
        "preserves a %s plist",
        async (kind) => {
          const path = join(
            homedir(), // home-use homedir fixture mocked launch agent path
            "Library",
            "LaunchAgents",
            `${label}.plist`,
          );
          mkdirSync(dirname(path), { recursive: true });
          const { buildLaunchAgentPlist } =
            await import("../../service/platforms/macos");
          const { serviceLabelFor } = await import("../../service/label");
          const content =
            kind === "symlinked"
              ? buildLaunchAgentPlist({
                  label: serviceLabelFor("production"),
                  cli: { command: "/usr/local/bin/traycer", args: [] },
                })
              : "foreign";
          if (kind === "symlinked") {
            const target = join(homedir(), "other.plist"); // home-use homedir fixture mocked launch agent path
            writeFileSync(target, content);
            symlinkSync(target, path);
          } else {
            writeFileSync(path, content);
          }
          const { runner, mutations } = launchd("unloaded");
          await expect(install(confirmedRepair, runner)).rejects.toMatchObject({
            code: "E_SERVICE_INSTALL_FAILED",
          });
          expect(readFileSync(path, "utf8")).toBe(content);
          expect(mutations).toEqual([]);
        },
      );

      it.each([
        "denied",
        "still-disabled",
        "bootstrap-race",
        "replaced",
      ] as const)(
        "stops repair on %s without unloading a competing job",
        async (scenario) => {
          const { runner, mutations } = launchd(scenario);
          await expect(install(confirmedRepair, runner)).rejects.toMatchObject({
            code: "E_SERVICE_INSTALL_FAILED",
          });
          expect(mutations.map((call) => call[1])).toEqual(
            scenario === "bootstrap-race"
              ? ["enable", "bootstrap"]
              : ["enable"],
          );
        },
      );

      it.each([
        { takeover: false },
        { desktopRegisterOverPark: true },
        { expectedHost: null },
        { attemptAdoption: "untrusted" },
        { lifecycleOrigin: "terminal" as const },
      ])("rejects an unguarded repair %o", async (options) => {
        const { runner, mutations } = launchd("unloaded");
        await expect(
          install({ ...confirmedRepair, ...options }, runner),
        ).rejects.toMatchObject({ code: "E_INVALID_ARGUMENT" });
        expect(mutations).toEqual([]);
      });
    });

    it("never boots out the loaded job when a different host is published after the takeover's stop, and says the stop had already run", async () => {
      const { createMacosController } =
        await import("../../service/platforms/macos");
      const { buildServiceInstallCommand } = await import("../service-install");
      await writePidMetadata({
        pid: CONFIRMED_HOST.pid,
        identity: CONFIRMED_HOST.startIdentity,
      });
      mocks.takeoverMock.mockImplementation(async () => {
        await publishReplacement();
        return { kind: "cli-host-stopped", cooperativeStop: "stopped" };
      });
      const calls: string[] = [];
      mocks.realController = createMacosController(
        drainsAfterBootout(async (command, args) => {
          calls.push([command, ...args].join(" "));
          return { stdout: "", stderr: "", exitCode: 0 };
        }),
      );

      await expect(
        buildServiceInstallCommand(boundTakeoverArgs())(fakeCtx()),
      ).rejects.toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
        message: expect.stringContaining(
          "its stop had already run against the confirmed host",
        ),
      });
      expect(calls.some((call) => call.includes("bootout"))).toBe(false);
      expect(calls.some((call) => call.includes("bootstrap"))).toBe(false);
    });

    // The first bootstrap loses a race with another registrar, and the
    // recovery boots the label out before bootstrapping again. A bootstrap
    // that failed launched nothing, so the recovery's bootout is still held
    // to the confirmed host.
    it("never runs the bootstrap race's recovery bootout when a different host is published as the first bootstrap fails", async () => {
      const { buildServiceInstallCommand } = await import("../service-install");
      const { createMacosController } =
        await import("../../service/platforms/macos");
      const { ProcessRunError } = await import("../../service/process-runner");
      await writePidMetadata({
        pid: CONFIRMED_HOST.pid,
        identity: CONFIRMED_HOST.startIdentity,
      });
      const calls: string[] = [];
      mocks.realController = createMacosController(
        drainsAfterBootout(async (command, args) => {
          calls.push([command, ...args].join(" "));
          if (args[0] === "bootstrap") {
            await publishReplacement();
            throw new ProcessRunError(
              "launchctl bootstrap exited with code 37",
              command,
              args,
              37,
              "",
              "Bootstrap failed: 37: Service is already loaded\n",
            );
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        }),
      );

      await expect(
        buildServiceInstallCommand(boundTakeoverArgs())(fakeCtx()),
      ).rejects.toMatchObject({ code: "E_HOST_RESTART_TARGET_CHANGED" });
      // The reload's own bootout, before the bootstrap, ran; the recovery's
      // did not, and nothing bootstrapped again.
      expect(calls.filter((call) => call.includes("bootout"))).toHaveLength(1);
      expect(calls.filter((call) => call.includes("bootstrap"))).toHaveLength(
        1,
      );
    });

    // The initial bootout of a loaded job is the first service call that can
    // stop the host. A host published at the check in front of it is a
    // target-change refusal, not a failed bootout.
    it("refuses with the target-change code, not an install failure, when a different host is published at the check before the initial bootout", async () => {
      const { createMacosController } =
        await import("../../service/platforms/macos");
      const { buildServiceInstallCommand } = await import("../service-install");
      const args = { ...boundTakeoverArgs(), takeover: false };
      const { hostPidMetadataPath } = await import("../../store/paths");
      const { ownProcessStartIdentity } =
        await import("../../store/process-identity");
      // Synchronous: the check that publishes it is followed at once by the
      // read that has to see it.
      const publishNow = (): void => {
        writeFileSync(
          hostPidMetadataPath("production"),
          JSON.stringify({
            pid: process.pid,
            hostId: "host-b",
            version: "1.9.0",
            websocketUrl: `ws://127.0.0.1:${String(process.pid)}/rpc`,
            startedAt: "2026-09-01T00:00:00.000Z",
            processStartIdentity: ownProcessStartIdentity(),
          }),
          "utf8",
        );
      };

      // `checks` counts the capability checks the command makes; each runner
      // call records how many had run before it, so the last check in front
      // of the bootout can be found with a run that publishes nothing.
      async function install(publishAt: number | null): Promise<{
        readonly calls: string[];
        readonly checksAtCall: number[];
        readonly error: unknown;
      }> {
        await writePidMetadata({
          pid: CONFIRMED_HOST.pid,
          identity: CONFIRMED_HOST.startIdentity,
        });
        let checks = 0;
        mocks.afterCapabilityCheck = () => {
          checks += 1;
          if (checks === publishAt) publishNow();
        };
        const calls: string[] = [];
        const checksAtCall: number[] = [];
        mocks.realController = createMacosController(
          drainsAfterBootout(async (command, argv) => {
            calls.push([command, ...argv].join(" "));
            checksAtCall.push(checks);
            return { stdout: "", stderr: "", exitCode: 0 };
          }),
        );
        const error = await buildServiceInstallCommand(args)(fakeCtx()).then(
          () => null,
          (cause: unknown) => cause,
        );
        return { calls, checksAtCall, error };
      }

      const dry = await install(null);
      const bootoutAt = dry.calls.findIndex((call) => call.includes("bootout"));
      expect(bootoutAt).toBeGreaterThanOrEqual(0);
      expect(dry.error).toBeNull();

      const raced = await install(dry.checksAtCall[bootoutAt] ?? null);

      expect(raced.error).toMatchObject({
        code: "E_HOST_RESTART_TARGET_CHANGED",
      });
      expect(raced.calls.some((call) => call.includes("bootout"))).toBe(false);
    });
  },
);
