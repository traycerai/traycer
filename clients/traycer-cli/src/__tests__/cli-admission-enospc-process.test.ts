import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const INDEX_PATH = fileURLToPath(new URL("../index.ts", import.meta.url));
const FAULT_PATH = fileURLToPath(
  new URL("./support/admission-rename-enospc.ts", import.meta.url),
);
const BUN_AVAILABLE = spawnSync("bun", ["--version"]).status === 0;
const SKIP = process.platform === "win32" || !BUN_AVAILABLE;
const TIMEOUT = 60_000;

const WRITE_COMMAND = [
  "config",
  "env",
  "set",
  "--key",
  "ADMISSION_PROBE",
  "--value",
  "1",
];

type CliRun = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

describe.skipIf(SKIP)(
  "full disk during admission and command writes (real process)",
  { timeout: TIMEOUT },
  () => {
    let root: string;
    let home: string;
    let marker: string;
    let bootstrap: string;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "traycer-admission-enospc-"));
      home = join(root, "home");
      mkdirSync(home);
      marker = join(root, "marker");
      bootstrap = join(home, ".traycer-bootstrap");
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    function runCli(
      fault:
        | "command"
        | "lock-write"
        | "lock-link"
        | "initial"
        | "initial-unlock"
        | "unlock-only"
        | "late"
        | "directory-sync"
        | "none",
      args: readonly string[],
    ): Promise<CliRun> {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home, // home-use HOME child disk-full CLI probe
        USERPROFILE: home, // home-use USERPROFILE child disk-full CLI probe
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        ADMISSION_ENOSPC_MARKER: marker,
        ADMISSION_ENOSPC_ARM: fault,
      };
      delete env.TRAYCER_DATA_DIR;
      delete env.TRAYCER_AGENT_CLI_SURFACE;
      delete env.TRAYCER_CLI_SENTRY_DSN;
      delete env.TRAYCER_DESKTOP_SENTRY_DSN;
      delete env.TRAYCER_MOBILE_SENTRY_DSN;
      delete env.TRAYCER_HOST_SENTRY_DSN;
      const preload = fault === "none" ? [] : ["--preload", FAULT_PATH];
      return new Promise((resolve, reject) => {
        const child = spawn("bun", [...preload, INDEX_PATH, ...args], {
          env,
          cwd: home,
          timeout: 50_000,
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
        child.on("error", reject);
        child.on("close", (code) => {
          resolve({
            code,
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8"),
          });
        });
      });
    }

    // A save asks for a sign-in. The child runs from source, so it reads the
    // dev environment's credentials under its own HOME.
    async function signIn(): Promise<void> {
      await writeCredentialsFile(
        join(home, ".traycer", "cli", "dev", "credentials"),
        {
          token: "test-token",
          refreshToken: "test-refresh-token",
          savedAt: "2026-01-01T00:00:00.000Z",
          user: { id: "user-1", email: "test@example.invalid", name: "Test" },
        },
        0,
      );
    }

    function markerLines(): string[] {
      return readFileSync(marker, "utf8")
        .split("\n")
        .filter((line) => line.length > 0);
    }

    // Fail closed: nothing under the data root (so neither the command nor the
    // CLI log ran), and no record, temp file or mutex left behind.
    function expectNothingWritten(): void {
      expect(existsSync(join(home, ".traycer"))).toBe(false);
      expect(readdirSync(bootstrap)).toEqual([]);
    }

    it.each([
      ["lock-write", "write"],
      ["lock-link", "link"],
    ] as const)(
      "refuses before publishing the admission lock on %s",
      async (arm, step) => {
        const result = await runCli(arm, WRITE_COMMAND);
        expect(result).toEqual({
          code: 1,
          stdout: "",
          stderr:
            "traycer: Traycer cannot save its startup record. Free disk space and try again. [code=E_DATA_MIGRATION_BLOCKED]\n",
        });
        expect(markerLines()).toEqual([step]);
        expectNothingWritten();
      },
    );

    it("refuses a full disk during the command without reporting or exposing paths", async () => {
      await signIn();
      const result = await runCli("command", [...WRITE_COMMAND, "--json"]);
      expect(result.code, result.stderr).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        type: "result",
        status: "error",
        error: {
          code: "E_HOST_DISK_FULL",
          message: "Not enough disk space. Free disk space and try again.",
          details: null,
        },
      });
      expect(result.stdout + result.stderr).not.toContain(home);
      expect(markerLines()).toEqual(["command"]);
    });

    it("refuses with the typed path-free envelope and sends nothing to Sentry", async () => {
      const result = await runCli("initial", [...WRITE_COMMAND, "--json"]);

      expect(markerLines()).toEqual(["rename"]);
      expect(result.code, result.stderr).toBe(1);
      const lines = result.stdout.split("\n").filter((line) => line !== "");
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "")).toMatchObject({
        type: "result",
        status: "error",
        error: { code: "E_DATA_MIGRATION_BLOCKED", details: null },
      });
      expect(result.stdout + result.stderr).not.toContain(home);
      expect(result.stdout + result.stderr).not.toContain("admission-");
      expectNothingWritten();
    });

    it("refuses on stderr without a filesystem path outside --json", async () => {
      const result = await runCli("initial", WRITE_COMMAND);

      expect(markerLines()).toEqual(["rename"]);
      expect(result.code, result.stderr).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(
        /^traycer: .+ \[code=E_DATA_MIGRATION_BLOCKED\]\n$/u,
      );
      expect(result.stderr).not.toContain(home);
      expect(result.stderr).not.toContain("admission-");
      expectNothingWritten();
    });

    it("cleans its published record when directory fsync fails after rename", async () => {
      const result = await runCli("directory-sync", [
        ...WRITE_COMMAND,
        "--json",
      ]);

      const lines = markerLines();
      expect(lines[0]).toBe("rename");
      expect(lines[1]).toBe("directory-sync");
      expect(JSON.parse(lines[2] ?? "")).toMatchObject({
        published: [expect.stringMatching(/^admission-[0-9a-f-]{36}\.json$/u)],
      });
      expect(lines).toHaveLength(3);
      expect(result.code, result.stderr).toBe(1);
      const outputLines = result.stdout
        .split("\n")
        .filter((line) => line !== "");
      expect(outputLines).toHaveLength(1);
      expect(JSON.parse(outputLines[0] ?? "")).toMatchObject({
        type: "result",
        status: "error",
        error: { code: "E_DATA_MIGRATION_BLOCKED", details: null },
      });
      expect(result.stdout + result.stderr).not.toContain(home);
      expect(result.stdout + result.stderr).not.toContain("admission-");
      expectNothingWritten();
    });

    it("keeps the typed refusal when admission and owned mutex unlink both fail", async () => {
      const result = await runCli("initial-unlock", [
        ...WRITE_COMMAND,
        "--json",
      ]);
      const lines = markerLines();

      expect(lines[0]).toBe("rename");
      expect(lines[1]).toBe("unlock");
      expect(result.code, result.stderr).toBe(1);
      const outputLines = result.stdout
        .split("\n")
        .filter((line) => line !== "");
      expect(outputLines).toHaveLength(1);
      expect.soft(JSON.parse(outputLines[0] ?? "")).toMatchObject({
        type: "result",
        status: "error",
        error: { code: "E_DATA_MIGRATION_BLOCKED", details: null },
      });
      expect.soft(result.stdout + result.stderr).not.toContain(home);
      expect
        .soft(result.stdout + result.stderr)
        .not.toContain("admission.lock");
      expect.soft(lines).toEqual(["rename", "unlock"]);
    });

    it("refuses a full disk at entry when owned mutex unlink fails", async () => {
      const result = await runCli("unlock-only", [...WRITE_COMMAND, "--json"]);
      const lines = markerLines();

      expect(lines).toEqual(["unlock"]);
      expect(result.code, result.stderr).toBe(1);
      const outputLines = result.stdout
        .split("\n")
        .filter((line) => line !== "");
      expect(outputLines).toHaveLength(1);
      expect(JSON.parse(outputLines[0] ?? "")).toMatchObject({
        type: "result",
        status: "error",
        error: { code: "E_HOST_DISK_FULL", details: null },
      });
      expect(readdirSync(bootstrap)).toContain("admission.lock");
      expect(
        readdirSync(bootstrap).some(
          (name) => name.startsWith("admission-") && name.endsWith(".json"),
        ),
      ).toBe(true);
    });

    it("refuses the same way on a repeat and admits once space returns", async () => {
      const first = await runCli("initial", WRITE_COMMAND);
      const second = await runCli("initial", WRITE_COMMAND);

      expect(second).toEqual(first);
      expectNothingWritten();

      await signIn();
      const recovered = await runCli("none", WRITE_COMMAND);

      expect(recovered.code, recovered.stderr).toBe(0);
      expect(recovered.stdout).toBe("ADMISSION_PROBE=1\n");
      // The orderly exit removes its own record.
      expect(readdirSync(bootstrap)).toEqual([]);
    });

    it("still overtakes a dead holder's admission mutex before refusing", async () => {
      const exited = spawnSync("true");
      mkdirSync(bootstrap, { mode: 0o700 });
      writeFileSync(
        join(bootstrap, "admission.lock"),
        JSON.stringify({
          version: 1,
          purpose: "admission",
          pid: exited.pid,
          startIdentity: null,
          nonce: "00000000-0000-4000-8000-000000000000",
          acquiredAt: Date.now(),
        }),
        { mode: 0o600 },
      );

      const result = await runCli("initial", WRITE_COMMAND);

      expect(markerLines()).toEqual(["rename"]);
      expect(result.code, result.stderr).toBe(1);
      expect(result.stderr).toContain("[code=E_DATA_MIGRATION_BLOCKED]");
      expectNothingWritten();
    });

    it("finishes the command and keeps the identity-less record when only the late identity write fails", async () => {
      await signIn();
      const result = await runCli("late", WRITE_COMMAND);

      expect(result).toEqual({
        code: 0,
        stdout: "ADMISSION_PROBE=1\n",
        stderr: "",
      });
      const [reached, ...afterFailure] = markerLines();
      expect(reached).toBe("rename");
      // Nothing reached Sentry, and while the command was still running the
      // record admission published was whole, alone and without an identity.
      expect(afterFailure).toHaveLength(1);
      expect(
        JSON.parse((afterFailure[0] ?? "").replace(/^held /u, "")),
      ).toMatchObject({
        name: expect.stringMatching(/^admission-[0-9a-f-]{36}\.json$/u),
        body: { startIdentity: null },
      });
      // The orderly exit still removes it.
      expect(readdirSync(bootstrap)).toEqual([]);
    });
  },
);
