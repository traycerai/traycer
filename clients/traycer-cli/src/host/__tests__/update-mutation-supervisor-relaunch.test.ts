import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os"; // home-use homedir read verify mocked home
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  withUpdateContender,
  type UpdateContenderOutcome,
} from "@traycer-clients/shared/host-update";
import { writeSupervisorRecordsFixture } from "./fixtures/parked-attempt-and-supervisor";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// HOME is redirected to a private temp dir BEFORE anything reads it: this
// file's own `store/paths` mock below only replaces `hostHomeDir` - it is
// NOT isolation on its own, because `createCliLogger` (through
// `store/paths.ts`'s `cliLogPath`) and the protocol path helpers still
// resolve `homedir()` for real. `node:os.homedir()` itself must be
// redirected first.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(
        actual.tmpdir(),
        "traycer-update-mutation-supervisor-relaunch-test-home-",
      ),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

/** What the publishing command does with its grant's files. */
const grantFiles = vi.hoisted(() => ({
  onWithdrawal: null as (() => void) | null,
  onAcknowledgementRead: null as (() => void) | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (String(args[0]).endsWith(".ack")) {
        grantFiles.onAcknowledgementRead?.();
      }
      return actual.open(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (String(args[1]).endsWith(".cleanup")) grantFiles.onWithdrawal?.();
      return actual.rename(...args);
    },
  };
});

beforeAll(async () => {
  expect(osHome.current).not.toBe("");
  expect(homedir()).toBe(osHome.current); // home-use homedir read verify mocked home
  const paths =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  expect(paths.hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  expect(paths.cliLogPath("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

// `startHostServiceWithAttempt` (host/update-mutation.ts) is the one place
// every service start passes through - the fix for the crash-relaunch race with `host ensure`.
// Before doing anything, it asks whether the service's OWN supervisor
// (admission granted/unattended) is alive; if so it returns
// `supervisor-relaunching` and touches NOTHING - no adoption proof, no
// `controller.start` call - because the manager would start nothing for a
// service that IS running and the pending proof used to make the supervisor
// refuse its own relaunches.

const homeRef = vi.hoisted(() => ({ current: "" }));
vi.mock("../../store/paths", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/paths")>()),
  hostHomeDir: () => homeRef.current,
}));

import { readProcessStartIdentity } from "../../store/process-identity";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { SupervisorRunState } from "../lifecycle-files";
import {
  installHostServiceWithAttempt,
  startHostServiceWithAttempt,
} from "../update-mutation";
import type {
  InstallServiceOptions,
  ServiceController,
  ServiceLabel,
} from "../../service";
import { atServiceSpawnEdge } from "../../service/spawn-edge";
import { defaultRunHostStartDeps } from "../../commands/host-start";

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(
    join(tmpdir(), "update-mutation-supervisor-relaunch-test-"),
  );
  roots.push(root);
  return join(root, "host-home");
}

afterEach(async () => {
  homeRef.current = "";
  grantFiles.onWithdrawal = null;
  grantFiles.onAcknowledgementRead = null;
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function writePairedRecords(
  hostHomeDir: string,
  pid: number,
  admission: SupervisorRunState["admission"],
  identity: ProcessStartIdentity | null,
): Promise<void> {
  homeRef.current = hostHomeDir;
  await writeSupervisorRecordsFixture("production", pid, admission, identity);
}

const label: ServiceLabel = {
  id: "ai.traycer.host",
  displayName: "Traycer Host",
  environment: "production",
  devSlot: null,
};

const contenderOptions = {
  environment: "production" as const,
  reason: "supervisor-relaunch-facade-test",
  waitMs: 0,
  pollIntervalMs: 10,
  admission: "service-maintenance" as const,
};

interface FakeControllerCalls {
  readonly start: number;
  readonly hostStartAdoptionLabel: number;
}

function fakeController(): {
  readonly controller: Pick<
    ServiceController,
    "start" | "relaunchRegistration" | "hostStartAdoptionLabel"
  >;
  readonly calls: FakeControllerCalls;
} {
  const calls: { start: number; hostStartAdoptionLabel: number } = {
    start: 0,
    hostStartAdoptionLabel: 0,
  };
  return {
    controller: {
      start: async () => {
        calls.start += 1;
        // Deliberately never calls `atServiceSpawnEdge()` - matching every
        // other suite's fake controller in this package (provision.test.ts,
        // service-start.test.ts): a fake spawn edge would make the REAL
        // `publishHostStartAdoption` wait for an acknowledgement nobody ever
        // sends. Not calling it keeps `publishHostStartAdoption` real but
        // inert for the control rows, while still proving the facade never
        // even reaches `controller.start` for the live-supervisor row.
      },
      // Read only after a start whose proof no supervisor acknowledged, and
      // no start here reaches the spawn edge that would publish one.
      relaunchRegistration: async () => {
        throw new Error("relaunchRegistration is not read by these rows");
      },
      hostStartAdoptionLabel: async () => {
        calls.hostStartAdoptionLabel += 1;
        return "ai.traycer.host.agent";
      },
    },
    calls,
  };
}

async function runFacade(
  hostHomeDir: string,
  controller: Pick<
    ServiceController,
    "start" | "relaunchRegistration" | "hostStartAdoptionLabel"
  >,
) {
  return withUpdateContender(
    {
      hostHomeDir,
      reason: contenderOptions.reason,
      waitMs: 0,
      pollIntervalMs: 10,
      admission: contenderOptions.admission,
    },
    (capability) =>
      startHostServiceWithAttempt(
        capability,
        contenderOptions,
        "terminal",
        controller,
        label,
        undefined,
      ),
  );
}

describe("startHostServiceWithAttempt - the crash-relaunch race with `host ensure`", () => {
  it("returns supervisor-relaunching and touches nothing when the service's own supervisor is alive", async () => {
    const hostHomeDir = await freshHome();
    const identity = readProcessStartIdentity(process.pid);
    await writePairedRecords(hostHomeDir, process.pid, "granted", identity);
    const { controller, calls } = fakeController();

    const outcome = await runFacade(hostHomeDir, controller);

    expect(outcome).toEqual({
      kind: "ran",
      result: { kind: "supervisor-relaunching", supervisorPid: process.pid },
    });
    expect(calls.start).toBe(0);
    // `hostStartAdoptionLabel` is the first thing `runWithHostStartAdoption`
    // calls, before any spawn edge - a zero count here proves the facade
    // never even entered that function, not merely that the edge was never
    // reached.
    expect(calls.hostStartAdoptionLabel).toBe(0);
  });

  it("takes today's path when the recorded supervisor pid is dead (stale record)", async () => {
    const hostHomeDir = await freshHome();
    // A pid essentially guaranteed to be unassigned on any test runner.
    const deadPid = 999_999;
    await writePairedRecords(hostHomeDir, deadPid, "granted", "linux:boot 1");
    const { controller, calls } = fakeController();

    const outcome = await runFacade(hostHomeDir, controller);

    expect(outcome).toEqual({ kind: "ran", result: { kind: "started" } });
    expect(calls.start).toBe(1);
  });

  it("takes today's path when the recorded identity does not match the live process (mismatch)", async () => {
    const hostHomeDir = await freshHome();
    const own = readProcessStartIdentity(process.pid);
    if (own === null) {
      throw new Error(
        "this platform's identity probe returned null for own pid",
      );
    }
    await writePairedRecords(
      hostHomeDir,
      process.pid,
      "granted",
      `${own}-mismatch`,
    );
    const { controller, calls } = fakeController();

    const outcome = await runFacade(hostHomeDir, controller);

    expect(outcome).toEqual({ kind: "ran", result: { kind: "started" } });
    expect(calls.start).toBe(1);
  });

  // A post-swap start (the CLI's own restart, `host update`'s relaunch leg,
  // `cli finalize-upgrade`'s hand-back) runs after the OLD supervisor's
  // teardown removed its records - so this start finds nothing and behaves
  // exactly as it did before this finding existed.
  it("a post-swap start (update/restart/finalize) finds no record - the old supervisor removed it - and takes today's path", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const { controller, calls } = fakeController();

    const outcome = await runFacade(hostHomeDir, controller);

    expect(outcome).toEqual({ kind: "ran", result: { kind: "started" } });
    expect(calls.start).toBe(1);
  });

  // The facade's half of "a parked supervisor never gates a start": with no
  // record on disk this start is not gated, and it goes through the adoption
  // proof (`hostStartAdoptionLabel` is `runWithHostStartAdoption`'s first
  // call) before the manager's start. That a parked supervisor never writes a
  // record is decided in `host start`, before `publishSupervisorRecords`, and
  // is pinned there: `host-start.test.ts`, "supervisor.json lifecycle across
  // outcomes" > "is never written when the lifecycle policy parks the start".
  // No supervisor parks here - this row used to claim one did.
  it("with no supervisor record on disk, the start is not gated: it publishes its adoption proof and starts", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const { controller, calls } = fakeController();

    const outcome = await runFacade(hostHomeDir, controller);

    expect(outcome).toEqual({ kind: "ran", result: { kind: "started" } });
    expect(calls.start).toBe(1);
    expect(calls.hostStartAdoptionLabel).toBe(1);
  });
});

describe.runIf(process.platform === "linux")(
  "installHostServiceWithAttempt - a service whose supervisor may be running",
  () => {
    const installOptions: InstallServiceOptions = {
      windowsBootRunLevel: null,
      label,
      cli: { command: "traycer", args: [] },
      enableLinger: true,
    };
    const agentLabel = "ai.traycer.host.agent";

    /** `systemctl enable --now` behind its spawn edge, then what it meets. */
    function runInstall(
      hostHomeDir: string,
      afterSpawnEdge: () => Promise<void>,
    ) {
      return withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        (capability) =>
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "terminal",
            {
              install: async () => {
                await atServiceSpawnEdge();
                await afterSpawnEdge();
              },
              hostStartAdoptionLabel: async () => agentLabel,
            },
            installOptions,
          ),
      );
    }

    async function offeredNonce(hostHomeDir: string): Promise<string> {
      const proof = JSON.parse(
        await readFile(join(hostHomeDir, ".host-start-adoption.json"), "utf8"),
      ) as { readonly nonce: string };
      return proof.nonce;
    }

    /** The service's supervisor, asking to start `run`'s host. */
    function admitSupervisor(
      nonce: string | null,
      isRelaunch: boolean,
      run: () => Promise<ChildProcess>,
    ) {
      return defaultRunHostStartDeps.admitHostStartSpawn(
        {
          environment: "production",
          cwd: null,
          serviceLabel: agentLabel,
          adoptionNonce: nonce,
        },
        run,
        () => undefined,
        {
          attemptId: "fixture-install",
          isRelaunch,
          consumed: null,
          onGranted: () => undefined,
          stopRequested: async () => null,
        },
      );
    }

    function spawnLastingHost(): ChildProcess {
      const host = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore" },
      );
      onTestFinished(async () => {
        if (host.exitCode !== null || host.signalCode !== null) return;
        const exited = once(host, "exit");
        host.kill("SIGKILL");
        await exited;
      });
      return host;
    }

    it("installs without a grant while the supervisor is alive", async () => {
      const hostHomeDir = await freshHome();
      await writePairedRecords(
        hostHomeDir,
        process.pid,
        "granted",
        readProcessStartIdentity(process.pid),
      );
      const afterSpawnEdge = vi.fn(async () => {
        await expect(offeredNonce(hostHomeDir)).rejects.toMatchObject({
          code: "ENOENT",
        });
      });

      expect((await runInstall(hostHomeDir, afterSpawnEdge)).kind).toBe("ran");
      expect(afterSpawnEdge).toHaveBeenCalledOnce();
    });

    it("publishes a grant without a live supervisor, and holds the lock until it is acknowledged", async () => {
      const hostHomeDir = await freshHome();
      homeRef.current = hostHomeDir;
      const host = spawnLastingHost();
      const supervisor: {
        start: Promise<UpdateContenderOutcome<ChildProcess>> | null;
      } = { start: null };

      const outcome = await runInstall(hostHomeDir, async () => {
        const nonce = await offeredNonce(hostHomeDir);
        supervisor.start = admitSupervisor(nonce, false, async () => host);
      });

      expect(outcome.kind).toBe("ran");
      expect(await supervisor.start).toEqual({ kind: "ran", result: host });
      expect(host.killed).toBe(false);
    });

    it("withdraws its grant and ends when a supervisor turns out to run without it", async () => {
      const hostHomeDir = await freshHome();
      homeRef.current = hostHomeDir;

      const outcome = await runInstall(hostHomeDir, async () => {
        await offeredNonce(hostHomeDir);
        await writePairedRecords(
          hostHomeDir,
          process.pid,
          "unattended",
          readProcessStartIdentity(process.pid),
        );
      });

      expect(outcome.kind).toBe("ran");
      await expect(offeredNonce(hostHomeDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    it("waits for the acknowledgement when the supervisor claimed the grant just before the withdrawal", async () => {
      const hostHomeDir = await freshHome();
      homeRef.current = hostHomeDir;
      const host = spawnLastingHost();
      const claimed = Promise.withResolvers<void>();
      const waitedOn = Promise.withResolvers<void>();
      const ended = Promise.withResolvers<void>();
      grantFiles.onWithdrawal = () => {
        grantFiles.onAcknowledgementRead = waitedOn.resolve;
      };
      const supervisor: {
        start: Promise<UpdateContenderOutcome<ChildProcess>> | null;
      } = { start: null };

      const install = runInstall(hostHomeDir, async () => {
        supervisor.start = admitSupervisor(null, true, async () => {
          claimed.resolve();
          // The command failed to take the grant back and asks for the
          // acknowledgement again, or it has given up on it.
          await Promise.race([waitedOn.promise, ended.promise]);
          return host;
        });
        await claimed.promise;
        await writePairedRecords(
          hostHomeDir,
          process.pid,
          "unattended",
          readProcessStartIdentity(process.pid),
        );
      }).finally(ended.resolve);

      expect((await install).kind).toBe("ran");
      expect(await supervisor.start).toEqual({ kind: "ran", result: host });
      expect(host.killed).toBe(false);
    });
  },
);
