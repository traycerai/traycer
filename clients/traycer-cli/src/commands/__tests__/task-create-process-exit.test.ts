import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const testDir = dirname(fileURLToPath(import.meta.url));
const cliDir = resolve(testDir, "../../..");
const fixture = join(testDir, "fixtures/task-create-exit-fixture.ts");
const scratch = await mkdtemp(join(tmpdir(), "traycer-task-exit-"));
const bundlePath = join(scratch, "traycer");

beforeAll(async () => {
  await build({
    entryPoints: [join(cliDir, "src/index.ts")],
    outfile: bundlePath,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    tsconfig: join(cliDir, "tsconfig.json"),
    external: ["bun:sqlite"],
    define: {
      "process.env.TRAYCER_CLI_VERSION": '"0.0.0-test"',
      "process.env.TRAYCER_CLI_SENTRY_DSN": '""',
    },
  });
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function runFixture(
  mode: string,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolveResult, reject) => {
    const child = spawn("bun", [fixture, mode], {
      env: {
        PATH: process.env.PATH,
        TRAYCER_TEST_CLI_BUNDLE: bundlePath,
        TRAYCER_TEST_NODE: process.execPath,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let stdout = "";
    let resultSeen = false;
    let exitTimer: NodeJS.Timeout | undefined;
    let timeoutMessage: string | null = null;
    const stopFixture = (message: string): void => {
      timeoutMessage = message;
      child.stdin.end();
    };
    const startupTimer = setTimeout(
      () => {
        stopFixture(
          `fixture produced no result within ${mode === "remote-connect-stall" ? 50 : 10}s in ${mode}: ${output}`,
        );
      },
      mode === "remote-connect-stall" ? 50_000 : 10_000,
    );
    const armExitDeadline = (): void => {
      if (resultSeen) return;
      resultSeen = true;
      clearTimeout(startupTimer);
      exitTimer = setTimeout(() => {
        stopFixture(
          `CLI did not exit within 2s after its result in ${mode}: ${output}`,
        );
      }, 2_000);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      output += chunk;
      if (stdout.includes('"type":"result"')) armExitDeadline();
    });
    child.stderr.on("data", (chunk: string) => (output += chunk));
    child.once("error", (error) => {
      clearTimeout(startupTimer);
      if (exitTimer !== undefined) clearTimeout(exitTimer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(startupTimer);
      if (exitTimer !== undefined) clearTimeout(exitTimer);
      if (timeoutMessage !== null) reject(new Error(timeoutMessage));
      else resolveResult({ code, output });
    });
  });
}

describe("task create process exit over a local remote host", () => {
  it.each(["remote-no-close", "remote-ping"])(
    "exits naturally after success when peer mode is %s",
    async (mode) => {
      const result = await runFixture(mode);
      expect(result.code).toBe(0);
      expect(result.output).toContain('"status":"ok"');
      expect(result.output).toContain("PROXY_CLIENT_TCP_CLOSED_PEER_OPEN");
      expect(result.output).not.toContain("exit stalled 15000ms");
    },
    20_000,
  );

  it("closes the local RPC TCP socket while its peer remains open", async () => {
    const result = await runFixture("local-no-close");
    expect(result.code).toBe(0);
    expect(result.output).toContain('"status":"ok"');
    expect(result.output).toContain("PROXY_CLIENT_TCP_CLOSED_PEER_OPEN");
    expect(result.output).not.toContain(
      "PROXY_HTTP_CONNECT_TUNNEL_ESTABLISHED",
    );
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 20_000);

  it("keeps local RPC direct when only HTTP_PROXY is configured", async () => {
    const result = await runFixture("local-proxy-only");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('"status":"ok"');
    expect(
      result.output.includes("PROXY_HTTP_REQUEST_FORWARDED GET ") ||
        result.output.includes("PROXY_TUNNELED_HTTP_REQUEST GET "),
    ).toBe(true);
    expect(result.output).toContain("PROXY_CONNECT_AUTHORITY 127.0.0.1:");
    expect(result.output).toContain(
      "PROXY_TUNNELED_HTTP_REQUEST GET /api/v3/user/negotiated",
    );
    expect(result.output).not.toContain("PROXY_TUNNELED_RPC_UPGRADE");
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 20_000);

  it("closes a stubborn relay through a synthetic HTTP CONNECT proxy", async () => {
    const result = await runFixture("remote-connect");
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('"status":"ok"');
    expect(result.output).toContain("PROXY_HTTP_CONNECT_TUNNEL_ESTABLISHED");
    expect(result.output).toContain(
      "PROXY_CONNECT_CLIENT_TCP_CLOSED_PEER_OPEN",
    );
    expect(result.output).toContain("PROXY_CLIENT_TCP_CLOSED_PEER_OPEN");
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 20_000);

  it("exits after a synthetic proxy stalls the CONNECT response", async () => {
    const result = await runFixture("remote-connect-stall");
    expect(result.code, result.output).toBe(1);
    expect(result.output).toContain("PROXY_CONNECT_HEADERS_WITHHELD");
    expect(result.output).toContain(
      "PROXY_CONNECT_STALL_CLIENT_TCP_CLOSED_PEER_OPEN",
    );
    expect(result.output).toContain('"status":"error"');
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 60_000);

  it("destroys an Undici socket after a rejected local HTTP upgrade", async () => {
    const result = await runFixture("local-rejected-upgrade");
    expect(result.code).toBe(1);
    expect(result.output).toContain('"status":"error"');
    expect(result.output).toContain("PROXY_MUTATED_101_ACCEPT_VALUE");
    expect(result.output).toContain(
      "PROXY_REJECTED_UPGRADE_CLIENT_TCP_CLOSED_PEER_OPEN",
    );
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 20_000);

  it("exits naturally after an incompatible host refusal", async () => {
    const result = await runFixture("remote-incompatible");
    expect(result.code).toBe(1);
    expect(result.output).toContain('"status":"error"');
    expect(result.output).toContain('"code":"E_HOST_INCOMPATIBLE"');
    expect(result.output).toContain("PROXY_CLIENT_TCP_CLOSED_PEER_OPEN");
    expect(result.output).not.toContain("exit stalled 15000ms");
  }, 20_000);
});
