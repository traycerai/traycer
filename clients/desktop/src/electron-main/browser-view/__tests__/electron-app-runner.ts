import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

export const DESKTOP_ROOT = path.resolve(import.meta.dirname, "../../../..");

export interface RunElectronAppOptions {
  readonly appDir: string;
  readonly args: readonly string[];
  readonly profileDir: string;
  readonly displayName: string;
  readonly deadlineMs: number;
  readonly label: string | null;
}

function electronBinary(displayName: string): string {
  const requireFromDesktop = createRequire(
    path.join(DESKTOP_ROOT, "package.json"),
  );
  const helpers: unknown = requireFromDesktop(
    "./scripts/dev/electron-binary.cjs",
  );
  const defaultBinary: unknown = requireFromDesktop("electron");
  if (
    typeof helpers !== "object" ||
    helpers === null ||
    !("prepareElectronBinary" in helpers) ||
    typeof helpers.prepareElectronBinary !== "function" ||
    typeof defaultBinary !== "string"
  ) {
    throw new Error("the desktop package's Electron binary is unavailable");
  }
  const prepared: unknown = helpers.prepareElectronBinary(
    defaultBinary,
    DESKTOP_ROOT,
    displayName,
  );
  if (typeof prepared !== "string") {
    throw new Error("prepareElectronBinary returned no binary path");
  }
  return prepared;
}

/** Runs an Electron test app to completion and returns the JSON line it prints. */
export async function runElectronApp(
  options: RunElectronAppOptions,
): Promise<unknown> {
  const executable = electronBinary(options.displayName);
  const electronEnv = { ...process.env };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  const electronArgs = [
    "--no-sandbox",
    `--user-data-dir=${options.profileDir}`,
    options.appDir,
    ...options.args,
  ];
  // `scripts/test-worker-environment.ts` strips DISPLAY from every test, so on
  // Linux the app always runs under xvfb-run.
  const onLinux = process.platform === "linux";
  const child = spawn(
    onLinux ? "xvfb-run" : executable,
    onLinux
      ? [
          "--auto-servernum",
          "--server-args=-screen 0 1280x1024x24",
          executable,
          ...electronArgs,
        ]
      : electronArgs,
    {
      cwd: DESKTOP_ROOT,
      env: electronEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    // Its own deadline: a stalled app must still reach the `finally` that
    // kills its process group.
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const deadline = setTimeout(() => {
        const subject =
          options.label === null ? "no result" : `no ${options.label} result`;
        reject(
          new Error(
            `the Electron app gave ${subject} within ${String(options.deadlineMs)} ms:\n${stderr}`,
          ),
        );
      }, options.deadlineMs);
      child.once("error", (error) => {
        clearTimeout(deadline);
        reject(
          onLinux && "code" in error && error.code === "ENOENT"
            ? new Error(
                "xvfb-run is not installed: on Linux this test runs Electron under it",
              )
            : error,
        );
      });
      child.once("close", (code) => {
        clearTimeout(deadline);
        resolve(code);
      });
    });
    const line = stdout
      .split("\n")
      .find((candidate) => candidate.startsWith('{"result"'));
    if (exitCode !== 0 || line === undefined) {
      const subject = options.label === null ? "run" : `${options.label} run`;
      throw new Error(
        `the Electron app's ${subject} exited with ${String(exitCode)} and no result:\n${stderr}`,
      );
    }
    const parsed: unknown = JSON.parse(line);
    return parsed;
  } finally {
    if (child.pid !== undefined && child.exitCode === null) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        // The process group already exited.
      }
    }
  }
}
