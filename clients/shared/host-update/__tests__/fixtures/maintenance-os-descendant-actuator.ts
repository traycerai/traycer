import { spawn } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  acquireUpdateAttemptLock,
  rebindAttemptLockLiveness,
} from "../../lock";

const hostHomeDirValue = process.env.MAINTENANCE_HOST_HOME;
const barrierDirValue = process.env.MAINTENANCE_BARRIER_DIR;
const nodeRuntime = process.env.MAINTENANCE_NODE_BINARY ?? process.execPath;
const scriptPath = process.argv[1];
const POLL_MS = 20;
const MAX_WAIT_MS = 30_000;

if (
  hostHomeDirValue === undefined ||
  barrierDirValue === undefined ||
  scriptPath === undefined
) {
  throw new Error(
    "OS-descendant fixture requires host home, barrier, and script path",
  );
}
const hostHomeDir: string = hostHomeDirValue;
const barrierDir: string = barrierDirValue;
const script: string = scriptPath;

// As in the Node actuator, rename a unique temp file so readers that check
// for the barrier's existence never see a partial write.
let barrierWriteSeq = 0;
async function writeBarrier(path: string, content: string): Promise<void> {
  barrierWriteSeq += 1;
  const tmpPath = `${path}.tmp-${process.pid}-${barrierWriteSeq}`;
  await writeFile(tmpPath, content);
  await rename(tmpPath, path);
}

async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    if (
      await stat(path).then(
        () => true,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`OS-descendant fixture timed out waiting for ${path}`);
}

async function helper(): Promise<void> {
  await mkdir(hostHomeDir, { recursive: true });
  const outcome = await acquireUpdateAttemptLock({
    hostHomeDir,
    reason: "maintenance-os-descendant-actuator",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (outcome.kind !== "acquired")
    throw new Error(`helper failed to acquire: ${outcome.kind}`);
  const supervisorProcess = spawn(
    nodeRuntime,
    [
      join(dirname(script), "maintenance-os-descendant-node-actuator.mjs"),
      "supervisor",
    ],
    {
      env: {
        ...process.env,
        MAINTENANCE_HOST_HOME: hostHomeDir,
        MAINTENANCE_BARRIER_DIR: barrierDir,
      },
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  if (supervisorProcess.stdout === null || supervisorProcess.pid === undefined)
    throw new Error("helper did not establish supervisor pipe");
  supervisorProcess.stdout.setEncoding("utf8");
  let buffer = "";
  await new Promise<void>((resolve, reject) => {
    supervisorProcess.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      try {
        const message = JSON.parse(buffer.slice(0, newline)) as {
          readonly kind?: string;
          readonly pid?: number;
          readonly supervisedProcessGroupId?: number;
          readonly retainOnPublisherDeath?: boolean;
        };
        if (message.kind !== "bind-actuator" || message.pid === undefined)
          throw new Error("supervisor did not publish liveness envelope");
        void rebindAttemptLockLiveness(outcome.handle, message.pid, {
          supervisedProcessGroupId: message.supervisedProcessGroupId,
          retainOnPublisherDeath: message.retainOnPublisherDeath,
        })
          .then(async () => {
            // The supervisor now awaits the `wrapper-bind` write before it
            // publishes "bind-actuator" on stdout, but this consumer must
            // still wait for the file itself rather than assume the two
            // events are ordered on this side too - `waitFor` is the same
            // barrier-file-presence primitive used everywhere else in this
            // fixture, not a redundant check.
            await waitFor(join(barrierDir, "wrapper-bind"));
            const binding = JSON.parse(
              await readFile(join(barrierDir, "wrapper-bind"), "utf8"),
            ) as {
              readonly wrapperPid: number;
              readonly descendantPid: number;
            };
            await writeBarrier(
              join(barrierDir, "helper-rebound"),
              JSON.stringify({
                helperPid: process.pid,
                supervisorPid: message.pid,
                wrapperPid: binding.wrapperPid,
                descendantPid: binding.descendantPid,
              }),
            );
            resolve();
          })
          .catch(reject);
      } catch (cause) {
        reject(cause);
      }
    });
    supervisorProcess.once("exit", (code) => {
      if (code !== 0)
        reject(
          new Error(`supervisor exited before binding (${code ?? "null"})`),
        );
    });
  });
  await waitFor(join(barrierDir, "helper-release"));
}

await helper();
