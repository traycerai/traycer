import { stubHome } from "../../../../../scripts/test-home";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import { readProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { writeHostInstallRecord } from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
} from "../../store/paths";
import { buildHostApplyCommand } from "../host-apply";

const ENVIRONMENT = "production";
const INSTALLED_VERSION = "1.5.4";
const TARGET_VERSION = "2.0.0";
const STAGE = "stage-2.0.0";

// A host keeps its main bundle in memory and loads each worker by path, from
// the folder that bundle came from, when it first needs one.
const HOST_MAIN = `
const { Worker } = require("node:worker_threads");
const { createServer } = require("node:http");
const { join } = require("node:path");
process.on("message", (name) => {
  const worker = new Worker(join(__dirname, name));
  worker.once("message", (version) => process.send({ version }));
  worker.once("error", (error) => process.send({ error: error.code }));
});
const server = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ busy: true }));
});
server.listen(0, "127.0.0.1", () => process.send(server.address().port));
`;

const workerOf = (version: string): string =>
  `require("node:worker_threads").parentPort.postMessage(${JSON.stringify(version)});`;

function context(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: ENVIRONMENT,
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    output: {
      progress: () => undefined,
      human: () => undefined,
      humanRequired: () => undefined,
      emitResult: () => undefined,
      emitError: () => undefined,
    },
    progress: () => undefined,
  };
}

function writeRuntime(root: string, files: Record<string, string>): void {
  const runtime = join(root, "host-runtime");
  mkdirSync(runtime, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(runtime, name), text);
  }
}

async function seedInstallAndStage(): Promise<void> {
  const signed = {
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executableSha256: null,
  };
  const install = hostInstallDir(ENVIRONMENT);
  writeRuntime(install, {
    "host-main.cjs": HOST_MAIN,
    "kept-worker.cjs": workerOf(INSTALLED_VERSION),
    "dropped-worker.cjs": workerOf(INSTALLED_VERSION),
  });
  await writeHostInstallRecord(ENVIRONMENT, {
    ...signed,
    installId: "old-install",
    version: INSTALLED_VERSION,
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: INSTALLED_VERSION },
    archiveSha256: "a".repeat(64),
    executablePath: join(install, "host-runtime", "host-main.cjs"),
  });
  // The next release keeps one worker under its name and drops the other.
  const staged = hostStagedDir(ENVIRONMENT);
  writeRuntime(staged, {
    "host-main.cjs": HOST_MAIN,
    "kept-worker.cjs": workerOf(TARGET_VERSION),
  });
  await writeHostStagedRecordAt(staged, {
    ...signed,
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: STAGE,
    version: TARGET_VERSION,
    source: { kind: "registry", value: TARGET_VERSION },
    archiveSha256: "b".repeat(64),
    executablePath: join("host-runtime", "host-main.cjs"),
  });
}

describe.skipIf(process.platform === "win32")(
  "the app's staged apply on a Mac, over a host that works",
  () => {
    const platform = process.platform;
    let home = "";
    let host: ChildProcess | null = null;

    beforeEach(async () => {
      home = mkdtempSync(join(tmpdir(), "host-apply-mac-busy-"));
      stubHome(home, vi);
      // A launchd that knows no job. The command must not read this machine's.
      const bin = join(home, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "launchctl"),
        "#!/bin/sh\necho 'Could not find service' >&2\nexit 113\n",
      );
      chmodSync(join(bin, "launchctl"), 0o755);
      vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
      Object.defineProperty(process, "platform", { value: "darwin" });
      await seedInstallAndStage();
    });

    afterEach(async () => {
      Object.defineProperty(process, "platform", { value: platform });
      if (host !== null && host.exitCode === null) {
        const exited = once(host, "exit");
        host.kill("SIGKILL");
        await exited;
      }
      host = null;
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    });

    async function startBusyHost(): Promise<ChildProcess> {
      const child = fork(
        join(hostInstallDir(ENVIRONMENT), "host-runtime", "host-main.cjs"),
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      host = child;
      const [port] = await once(child, "message");
      if (child.pid === undefined) throw new Error("the host has no pid");
      writeFileSync(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify({
          pid: child.pid,
          hostId: "host-test",
          version: INSTALLED_VERSION,
          websocketUrl: `ws://127.0.0.1:${String(port)}/rpc`,
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: readProcessStartIdentity(child.pid),
        }),
      );
      return child;
    }

    async function ask(child: ChildProcess, worker: string): Promise<unknown> {
      const answer = once(child, "message");
      child.send(worker);
      return (await answer)[0];
    }

    it.each([
      { asked: "by a person", respectHold: false, trigger: "manual" },
      { asked: "by an app start", respectHold: true, trigger: "automatic" },
    ])(
      "asked for $asked, waits and leaves the host its own worker files",
      async ({ respectHold, trigger }) => {
        const child = await startBusyHost();

        const applied = await buildHostApplyCommand({
          force: false,
          noService: true,
          expectedStageFingerprint: STAGE,
          desktopStagedTarget: TARGET_VERSION,
          acceptStoreFormatLoss: false,
          respectHold,
          attemptAdoption: null,
          lifecycleOrigin: "desktop",
        })(context()).catch((error: unknown) => error);

        expect({
          kept: await ask(child, "kept-worker.cjs"),
          dropped: await ask(child, "dropped-worker.cjs"),
        }).toEqual({
          kept: { version: INSTALLED_VERSION },
          dropped: { version: INSTALLED_VERSION },
        });
        expect(applied).toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });
        expect(
          await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
        ).toMatchObject({
          kind: "valid",
          value: { phase: "waiting-for-work", trigger },
        });
      },
    );
  },
);
