import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDir = dirname(fileURLToPath(import.meta.url));
const cliDir = resolve(testDir, "../../..");
const fixture = join(testDir, "fixtures/cli-websocket-under-bun-fixture.ts");
const CHILD_DEADLINE_MS = 20_000;

let home = "";

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "traycer-cli-bun-socket-"));
});

afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

function runUnderBun(): Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolveResult, reject) => {
    const child = spawn("bun", [fixture], {
      cwd: cliDir,
      env: { PATH: process.env.PATH, HOME: home }, // home-use HOME child Bun WebSocket worker
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, CHILD_DEADLINE_MS);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(deadline);
      if (timedOut)
        reject(
          new Error(
            `Bun fixture did not exit within ${CHILD_DEADLINE_MS}ms: ${stdout}${stderr}`,
          ),
        );
      else resolveResult({ code, stdout, stderr });
    });
  });
}

describe("CLI WebSocket factories under Bun", () => {
  it(
    "open, exchange a message and close through all three factories",
    async () => {
      const result = await runUnderBun();
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toBe(
        `${JSON.stringify({
          underBun: true,
          connections: [
            {
              factory: "rpc",
              reply: "/rpc received hello from rpc",
              closeCode: 1000,
            },
            {
              factory: "local-stream",
              reply: "/stream received hello from local-stream",
              closeCode: 1000,
            },
            {
              factory: "stream",
              reply: "/stream received hello from stream",
              closeCode: 1000,
            },
          ],
        })}\n`,
      );
    },
    CHILD_DEADLINE_MS + 5_000,
  );
});
