import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export async function spawnSupervisorLockHolder(
  lockPaths: readonly string[],
): Promise<ChildProcess> {
  const lockModule = fileURLToPath(
    new URL(
      "../../../../shared/host-lock/cross-process-lock.ts",
      import.meta.url,
    ),
  );
  const script = `
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    const { acquireLock } = await import(${JSON.stringify(lockModule)});
    for (const lockPath of ${JSON.stringify(lockPaths)}) {
      await mkdir(dirname(lockPath), { recursive: true });
      const result = await acquireLock({ lockPath, reason: "migration-test-holder", waitMs: 0, pollIntervalMs: 25 });
      if (result.kind !== "acquired") throw new Error("could not acquire test lock");
    }
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `;
  const child = spawn("bun", ["-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const output = child.stdout;
  if (output === null) throw new Error("lock holder has no stdout");
  const lines = createInterface({ input: output });
  await new Promise<void>((resolve, reject) => {
    lines.once("line", (line: string) => {
      lines.close();
      if (line === "ready") resolve();
      else reject(new Error(`unexpected lock holder output: ${line}`));
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`lock holder exited before ready: ${String(code)}`)),
    );
  });
  return child;
}

export async function killSupervisorLockHolder(
  child: ChildProcess,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) =>
    child.once("exit", () => resolve()),
  );
  child.kill("SIGKILL");
  await exited;
}
