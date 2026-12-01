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

// Worker process for `host-controller.test.ts`'s genuine two-process
// desktop-held cli-lock test (Host Update Layer Redesign Tech Plan, "cli-lock"
// rule 3). Spawned as a real, separate OS process (via `bun run`) so the
// locks Desktop waits on are held by a DIFFERENT process, not an in-process
// promise. Acquires the same `acquireDesktopCliLock` primitive
// `HostController` itself uses, signals `<dir>/held`, then - once the test
// writes `<dir>/mutate` - starts the real terminal CLI's `host uninstall`
// while that lock is still held, and releases it. The command cannot take
// the lock until then, proving the actual CLI command (not Desktop's
// wrapper) participates in the shared lock. Once the CLI holds the lock it
// writes the acquired marker and keeps the lock until the test writes the
// release marker, after the test has seen Desktop waiting on it. The CLI
// then deletes the install record under its real critical section: Desktop
// must re-read state after it acquires the lock and detect that terminal
// supersession, not act on whatever it observed before it started waiting.
async function main(): Promise<void> {
  const lockPath = process.env.WORKER_LOCK_PATH;
  const barrierDir = process.env.WORKER_BARRIER_DIR;
  const cliEntry = process.env.WORKER_CLI_ENTRY;
  const environment = process.env.WORKER_ENVIRONMENT;
  const devDesktopSlot = process.env.WORKER_DEV_DESKTOP_SLOT;
  const cliLockAcquiredMarker = process.env.WORKER_CLI_LOCK_ACQUIRED_MARKER;
  const cliLockReleaseMarker = process.env.WORKER_CLI_LOCK_RELEASE_MARKER;
  if (
    lockPath === undefined ||
    barrierDir === undefined ||
    cliEntry === undefined ||
    environment === undefined ||
    devDesktopSlot === undefined ||
    cliLockAcquiredMarker === undefined ||
    cliLockReleaseMarker === undefined
  ) {
    throw new Error(
      "desktop-cli-lock-worker: lock path, barrier, CLI entry, environment, dev slot, and lock markers are required",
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
  const cli = spawn("bun", ["run", cliEntry, "host", "uninstall", "--json"], {
    env: {
      ...process.env,
      DEV_DESKTOP_SLOT: devDesktopSlot,
      TRAYCER_CLI_LOCK_ACQUIRED_MARKER: cliLockAcquiredMarker,
      TRAYCER_CLI_LOCK_RELEASE_MARKER: cliLockReleaseMarker,
      // On Linux, `host uninstall` first moves itself out of a Traycer host's
      // cgroup with `systemd-run`, and the test environment drops the user bus
      // that needs. Run from a terminal inside a Traycer host, the command
      // would exit before taking the lock. The CLI's `TRAYCER_CLI_RELOCATED_ENV`
      // skips that preflight, as for a relocated child. Nothing here stops a
      // host: this sandbox's slot records no pid and the command has no
      // `--all`, and the service stop guard re-reads the cgroup anyway.
      TRAYCER_CLI_RELOCATED: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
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
