import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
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

const ENVIRONMENT = "production";
const OLD_BYTES = "old host image";
const STAGED_BYTES = "new host image";
const WORKER = fileURLToPath(
  new URL("./fixtures/host-apply-crash-worker.ts", import.meta.url),
);
const vitestHome = homedir();

let home = "";
let children: ChildProcess[] = [];
let servers: Server[] = [];
const childStderr = new WeakMap<ChildProcess, string>();

function installRecord(): HostInstallRecord {
  return {
    installId: "install-1.7.0",
    version: "1.7.0",
    runtimeVersion: null,
    platform: currentInstallPlatform(),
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
    platform: currentInstallPlatform(),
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
  boundary: "before-rename" | "after-rename",
  gatePath: string,
  resultPath: string,
): ChildProcess {
  const platformMode =
    process.platform === "darwin" ? "native" : "darwin-launch";
  const child = spawn(
    "bun",
    ["run", WORKER, boundary, gatePath, resultPath, platformMode],
    {
      env: { ...process.env, HOME: home, USERPROFILE: home },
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

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

async function readBytes(path: string): Promise<string> {
  return readFile(path, "utf8");
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "traycer-host-apply-crash-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  await seedInstallAndStage();
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
  await Promise.all(servers.splice(0).map(closeServer));
  process.env.HOME = vitestHome;
  process.env.USERPROFILE = vitestHome;
  await rm(home, { recursive: true, force: true });
  home = "";
});

describe.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
  "host apply - process death at the macOS bytes-only swap boundary",
  () => {
    it("leaves the old install and stage intact when killed before the rename", async () => {
      const gatePath = join(home, "start-worker");
      const resultPath = join(home, "result.json");
      const child = spawnWorker("before-rename", gatePath, resultPath);
      const exited = childExit(child);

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

    it("keeps the committed install and publishes no result when killed in the post-swap busy probe", async () => {
      let requestArrived: (() => void) | undefined;
      const requested = new Promise<void>((resolve) => {
        requestArrived = resolve;
      });
      const server = createServer((_request, _response) => {
        requestArrived?.();
        // Keep the real activity probe pending until the parent SIGKILLs the
        // installer process, after the swap and before handoff publication.
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("fake activity endpoint has no TCP address");
      }
      const endpoint = `ws://127.0.0.1:${address.port}/rpc`;

      await mkdir(hostHomeDir(ENVIRONMENT), { recursive: true });
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify({
          pid: process.pid,
          hostId: "crash-test-host",
          version: "1.7.0",
          websocketUrl: endpoint,
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity: null,
        }),
      );

      const gatePath = join(home, "start-worker");
      const resultPath = join(home, "result.json");
      const child = spawnWorker("after-rename", gatePath, resultPath);
      const exited = childExit(child);
      await writeFile(gatePath, "go");

      await waitFor(
        Promise.race([
          requested,
          exited.then(() => {
            throw new Error("installer exited before the post-swap busy probe");
          }),
        ]),
        "post-swap busy probe request",
      );
      child.kill("SIGKILL");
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
      ).toMatchObject({
        outcome: "applied",
        targetVersion: "1.8.0",
        attemptId: null,
      });
      await expect(readFile(resultPath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
  },
);
