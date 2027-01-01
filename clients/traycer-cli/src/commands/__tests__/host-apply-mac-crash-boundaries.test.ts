import { readStopIntent, writeStopIntent } from "../../host/stop-intent";
import { stubHome } from "../../../../../scripts/test-home";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  readUpdateAttemptRecord,
  readHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
} from "../../store/paths";
import { currentInstallArch } from "../../installer/install";
import { readProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import { createMacosController } from "../../service/platforms/macos";
import { serviceLabelFor } from "../../service/label";
import { withBoundedWaitProgress } from "../../runner/bounded-wait-progress";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { HostStagedRecord } from "../../manifest/host-staged";

vi.mock("../../internal/host-rpc", async (original) => ({
  ...(await original<typeof import("../../internal/host-rpc")>()),
  callHostUpdateRpcAtEndpoint: async (method: string) => {
    if (method === "lifecycle.claimShutdown")
      return { granted: { token: "update-token" } };
    if (method === "lifecycle.commitShutdown")
      await rm(hostPidMetadataPath(ENVIRONMENT));
    throw new Error("shutdown connection closed");
  },
}));
const ENVIRONMENT = "production";
const OLD_BYTES = "old host image";
const STAGED_BYTES = "new host image";
const WORKER = fileURLToPath(
  new URL("./fixtures/host-apply-crash-worker.ts", import.meta.url),
);
let home = "";
let children: ChildProcess[] = [];
const childStderr = new WeakMap<ChildProcess, string>();

function installRecord(): HostInstallRecord {
  return {
    installId: "install-1.7.0",
    version: "1.7.0",
    runtimeVersion: null,
    platform: "darwin",
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "1.7.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: Buffer.byteLength(OLD_BYTES),
    executablePath: join(hostInstallDir(ENVIRONMENT), "traycer-host"),
    executableSha256: null,
  };
}

function stagedRecord(): HostStagedRecord {
  return {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "crash-stage-1.8.0",
    version: "1.8.0",
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: Buffer.byteLength(STAGED_BYTES),
    source: { kind: "registry", value: "1.8.0" },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath: "traycer-host",
    platform: "darwin",
    arch: currentInstallArch(),
    executableSha256: null,
  };
}

async function seedInstallAndStage(): Promise<void> {
  const installed = installRecord();
  await mkdir(hostInstallDir(ENVIRONMENT), { recursive: true });
  await writeFile(installed.executablePath, OLD_BYTES);
  await writeHostInstallRecord(ENVIRONMENT, installed);
  await mkdir(hostStagedDir(ENVIRONMENT), { recursive: true });
  await writeFile(
    join(hostStagedDir(ENVIRONMENT), "traycer-host"),
    STAGED_BYTES,
  );
  await writeHostStagedRecordAt(hostStagedDir(ENVIRONMENT), stagedRecord());
}

function spawnWorker(
  boundary: "before-rename" | "between-renames" | "after-rename",
  version: string,
  gatePath: string,
  resultPath: string,
): ChildProcess {
  const platformMode =
    process.platform === "darwin" ? "native" : "darwin-launch";
  const child = spawn(
    "bun",
    ["run", WORKER, boundary, gatePath, resultPath, platformMode, version],
    {
      env: {
        ...process.env,
        HOME: home, // home-use HOME child install crash worker
        USERPROFILE: home, // home-use USERPROFILE child install crash worker
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  child.stderr?.setEncoding("utf8");
  childStderr.set(child, "");
  child.stderr?.on("data", (chunk: string) => {
    const current = childStderr.get(child) ?? "";
    childStderr.set(child, `${current}${chunk}`.slice(-4_000));
  });
  children.push(child);
  return child;
}

function childExit(child: ChildProcess): Promise<{
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code !== null && code !== 0) {
        const diagnostic = childStderr.get(child)?.trim() ?? "";
        reject(
          new Error(
            `fixture worker exited with code ${code}${
              diagnostic === "" ? "" : `; stderr:\n${diagnostic}`
            }`,
          ),
        );
        return;
      }
      if (signal !== null && signal !== "SIGKILL") {
        const diagnostic = childStderr.get(child)?.trim() ?? "";
        reject(
          new Error(
            `fixture worker exited from ${signal}${
              diagnostic === "" ? "" : `; stderr:\n${diagnostic}`
            }`,
          ),
        );
        return;
      }
      resolve({ code, signal });
    });
  });
}

async function waitFor<T>(
  promise: Promise<T>,
  description: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out waiting for ${description}`)),
          20_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readBytes(path: string): Promise<string> {
  return readFile(path, "utf8");
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "traycer-host-apply-crash-"));
  stubHome(home, vi);
  await writeFile(
    join(home, "launchctl"),
    "#!/bin/sh\necho 'Could not find service' >&2\nexit 113\n",
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${home}${delimiter}${process.env.PATH ?? ""}`);
  await seedInstallAndStage();
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
  home = "";
});

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "host apply - process death at the macOS bytes-only swap boundary",
  () => {
    it("waits for the published host to exit after a restart answer is lost, even after pid metadata disappears", async () => {
      const host = spawn("bun", ["-e", "setInterval(() => {}, 1000)"], {
        env: { ...process.env, HOME: home, USERPROFILE: home },
        stdio: "ignore",
      });
      children.push(host);
      await new Promise<void>((resolve, reject) => {
        host.once("spawn", resolve);
        host.once("error", reject);
      });
      const pid = host.pid;
      if (pid === undefined) throw new Error("host fixture did not spawn");
      const startIdentity = readProcessStartIdentity(pid);
      if (startIdentity === null)
        throw new Error("host fixture start identity is unavailable");
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify({
          pid,
          hostId: "host-test",
          version: "1.7.0",
          websocketUrl: "ws://127.0.0.1:58036/rpc",
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: startIdentity,
        }),
      );
      const label = serviceLabelFor(ENVIRONMENT);
      const events: string[] = [];
      const answers: Array<number | "unknown"> = [
        4242,
        4242,
        4242,
        "unknown",
        4242,
        0,
      ];
      const manager = createMacosController(async (_command, args) => {
        if (args[0] === "kickstart") {
          if (answers.length === 0) events.push("started");
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        const answer = answers.shift();
        if (answer === "unknown")
          return { stdout: "", stderr: "timeout", exitCode: -1 };
        return {
          stdout:
            "managed_by = com.apple.xpc.ServiceManagement\n" +
            (answer
              ? `state = running\npid = ${answer}\n`
              : "state = waiting\n"),
          stderr: "",
          exitCode: 0,
        };
      });
      const waiting = Promise.withResolvers<void>();
      const stopping = withBoundedWaitProgress(
        ({ message }) => {
          if (message === "waiting for the host to exit") waiting.resolve();
        },
        () =>
          manager.stopForRestart(label, {
            shutdownMode: "require-cooperative",
            restartForUpdate: true,
            expectedShutdownHost: { pid, startIdentity },
            force: false,
            stagedUpdate: true,
            onBeforeCooperativeCommit: async () => {
              await writeStopIntent(ENVIRONMENT, "restart");
              return undefined;
            },
          }),
      );
      await waitFor(
        Promise.race([
          waiting.promise,
          stopping.then(() => {
            throw new Error("returned before host exit");
          }),
        ]),
        "published host exit wait",
      );
      await expect(
        readFile(hostPidMetadataPath(ENVIRONMENT)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      expect(host.exitCode).toBeNull();
      expect(await readStopIntent(ENVIRONMENT)).toMatchObject({
        reason: "restart",
      });
      const exited = new Promise<void>((resolve) => {
        host.once("exit", () => resolve());
      });
      host.kill("SIGTERM");
      await waitFor(exited, "delayed host exit");
      const stop = await waitFor(stopping, "lost commit reply");
      expect(stop.cooperativeExit).toBe(true);
      await manager.relaunchAfterRestart(label, stop);
      expect(events).toEqual(["started"]);
    });

    // A restart asks a supervisor from 1.3.0 to exit 77. Older ones exit 0.
    // Only launchd can supply the relaunch itself after the command dies.
    for (const version of ["1.2.0", "1.7.0"]) {
      it.each(["before-rename", "between-renames"] as const)(
        `requests a restart of ${version} before a %s crash`,
        async (boundary) => {
          const gate = join(home, "start-worker");
          const result = join(home, "result.json");
          await writeFile(
            join(home, "launchctl"),
            `#!/bin/sh
case "$1 $2" in
  "print "*.agent) echo 'managed_by = com.apple.xpc.ServiceManagement
state = running
pid = 4242' ;;
  *) echo 'Could not find service' >&2; exit 113 ;;
esac
`,
          );
          await writeFile(gate, "go");
          const child = spawnWorker(boundary, version, gate, result);
          expect(await waitFor(childExit(child), boundary)).toMatchObject({
            signal: "SIGKILL",
          });
          expect(await readStopIntent(ENVIRONMENT)).toMatchObject({
            reason: "restart",
            requestedByPid: child.pid,
          });
          const root = hostHomeDir(ENVIRONMENT);
          let old = hostInstallDir(ENVIRONMENT);
          if (boundary === "between-renames") {
            await expect(
              readFile(installRecord().executablePath),
            ).rejects.toMatchObject({ code: "ENOENT" });
            const aside = (await readdir(root)).find((name) =>
              name.startsWith("install.old-"),
            );
            if (!aside) throw new Error("missing old install");
            old = join(root, aside);
          }
          expect(await readBytes(join(old, "traycer-host"))).toBe(OLD_BYTES);
          expect(
            await readBytes(join(hostStagedDir(ENVIRONMENT), "traycer-host")),
          ).toBe(STAGED_BYTES);
        },
      );
    }

    it("leaves the old install and stage intact when killed before the rename", async () => {
      const gatePath = join(home, "start-worker");
      const resultPath = join(home, "result.json");
      const child = spawnWorker("before-rename", "", gatePath, resultPath);
      const exited = childExit(child);
      void exited.catch(() => undefined);

      await writeFile(gatePath, "go");
      await expect(waitFor(exited, "pre-rename child exit")).resolves.toEqual({
        code: null,
        signal: "SIGKILL",
      });

      expect(await readBytes(installRecord().executablePath)).toBe(OLD_BYTES);
      expect(
        await readBytes(join(hostStagedDir(ENVIRONMENT), "traycer-host")),
      ).toBe(STAGED_BYTES);
      expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
        kind: "absent",
      });
      await expect(readFile(resultPath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    });

    it("keeps the committed install and publishes no result when killed after swap completion and before activation handoff", async () => {
      const gatePath = join(home, "start-worker");
      const resultPath = join(home, "result.json");
      await mkdir(join(hostHomeDir(ENVIRONMENT), "update-last-attempt.json"));
      const child = spawnWorker("after-rename", "", gatePath, resultPath);
      const exited = childExit(child);
      void exited.catch(() => undefined);
      await writeFile(gatePath, "go");
      await expect(waitFor(exited, "post-swap child exit")).resolves.toEqual({
        code: null,
        signal: "SIGKILL",
      });

      expect(await readBytes(installRecord().executablePath)).toBe(
        STAGED_BYTES,
      );
      expect(await readHostInstallRecord(ENVIRONMENT)).toMatchObject({
        version: "1.8.0",
        executablePath: installRecord().executablePath,
      });
      expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
        kind: "absent",
      });
      expect(
        await readHostUpdateLastAttempt(hostHomeDir(ENVIRONMENT)),
      ).toBeNull();
      await expect(readFile(resultPath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);
