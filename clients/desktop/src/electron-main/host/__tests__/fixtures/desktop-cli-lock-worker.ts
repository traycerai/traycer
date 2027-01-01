import { spawn } from "node:child_process";
import { rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { acquireDesktopCliLock } from "../../desktop-cli-lock";

const BARRIER_POLL_MS = 20;
const BARRIER_MAX_WAIT_MS = 15_000;

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + BARRIER_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    const exists = await stat(path)
      .then(() => true)
      .catch(() => false);
    if (exists) return;
    await new Promise((resolve) => setTimeout(resolve, BARRIER_POLL_MS));
  }
  throw new Error(`desktop-cli-lock-worker: timed out waiting for ${path}`);
}

// Separate processes force Desktop to contend for the real CLI lock.
// Signal held, wait for mutate, then spawn host uninstall before unlocking.
// The CLI signals acquisition and waits for release while Desktop blocks.
// Once the CLI deletes the install record and unlocks, Desktop must reread
// state to avoid acting on the installation it saw before waiting.
async function main(): Promise<void> {
  const lockPath = process.env.WORKER_LOCK_PATH;
  const barrierDir = process.env.WORKER_BARRIER_DIR;
  const cliEntry = process.env.WORKER_CLI_ENTRY;
  const environment = process.env.WORKER_ENVIRONMENT;
  const devDesktopSlot = process.env.WORKER_DEV_DESKTOP_SLOT;
  const cliLockAcquiredMarker = process.env.WORKER_CLI_LOCK_ACQUIRED_MARKER;
  const cliLockReleaseMarker = process.env.WORKER_CLI_LOCK_RELEASE_MARKER;
  const serviceManagerPath = process.env.WORKER_SERVICE_MANAGER_PATH;
  if (
    lockPath === undefined ||
    barrierDir === undefined ||
    cliEntry === undefined ||
    environment === undefined ||
    devDesktopSlot === undefined ||
    cliLockAcquiredMarker === undefined ||
    cliLockReleaseMarker === undefined ||
    !serviceManagerPath ||
    (process.platform !== "linux" && process.platform !== "darwin")
  ) {
    throw new Error(
      "desktop-cli-lock-worker: POSIX, lock path, barrier, CLI entry, environment, dev slot, lock markers, and fake manager PATH are required",
    );
  }
  // The checked-in CLI source has a baked dev environment. Keep the worker's
  // real terminal command on the exact dev-run slot the controller owns;
  // otherwise this test can prove a callback ran while accidentally letting
  // the CLI mutate a different environment's install/lock tree.
  if (
    environment !== "dev" ||
    process.env.DEV_DESKTOP_SLOT !== devDesktopSlot
  ) {
    throw new Error(
      "desktop-cli-lock-worker: terminal CLI environment/slot diverges from the controller",
    );
  }
  const outcome = await acquireDesktopCliLock({
    lockPath,
    reason: "desktop-cli-lock-worker",
    waitMs: 15_000,
    pollIntervalMs: 25,
  });
  if (outcome.kind !== "acquired") {
    throw new Error("desktop-cli-lock-worker: failed to acquire the lock");
  }
  await writeFile(join(barrierDir, "held"), "");
  await waitForFile(join(barrierDir, "mutate"));
  const cli = spawn(
    process.execPath,
    ["run", cliEntry, "host", "uninstall", "--json"],
    {
      env: {
        ...process.env,
        DEV_DESKTOP_SLOT: devDesktopSlot,
        TRAYCER_CLI_LOCK_ACQUIRED_MARKER: cliLockAcquiredMarker,
        TRAYCER_CLI_LOCK_RELEASE_MARKER: cliLockReleaseMarker,
        // The fixture runs without a user bus, so skip CLI relocation.
        TRAYCER_CLI_RELOCATED: "1",
        // Use only fixture executables, so a missing shim cannot resolve the real manager.
        PATH: serviceManagerPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let cliStdout = "";
  cli.stdout.on("data", (chunk: Buffer) => {
    cliStdout += chunk.toString();
  });
  let cliStderr = "";
  cli.stderr.on("data", (chunk: Buffer) => {
    cliStderr += chunk.toString();
  });
  // `close`, not `exit`, so the CLI's output has been read in full.
  const cliExit = new Promise<number | null>((resolve) => {
    cli.once("close", (code) => resolve(code));
  });
  await outcome.handle.release();
  const exitCode = await cliExit;
  // Written aside and renamed, so the test never reads a partial record.
  const cliExitPartial = join(barrierDir, "cli-exit.partial");
  await writeFile(
    cliExitPartial,
    JSON.stringify({ exitCode, stdout: cliStdout, stderr: cliStderr }),
  );
  await rename(cliExitPartial, join(barrierDir, "cli-exit"));
  if (exitCode !== 0) {
    throw new Error("desktop-cli-lock-worker: terminal host uninstall failed");
  }
  await writeFile(join(barrierDir, "mutated"), "");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    process.stderr.write(`desktop-cli-lock-worker failed: ${String(err)}\n`);
    process.exit(1);
  });
