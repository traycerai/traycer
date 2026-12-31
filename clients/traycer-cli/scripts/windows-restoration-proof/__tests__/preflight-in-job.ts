import { mock } from "bun:test";
import * as childProcess from "node:child_process";
import type { ChildProcess, ExecFileOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as os from "node:os";
import { basename, dirname, join } from "node:path";
import commands from "../commands.cjs";

const native = { ...childProcess };
const bun = process.execPath;
const self = import.meta.path;
const startedAt = "2026-01-01T00:00:00.0000000Z";

if (process.argv[2] === "runtime") {
  const installed = process.argv[3];
  if (installed === undefined) throw new Error("Missing fixture runtime image");
  // The SEA normally obtains both the fixture path and its process stamp
  // from Windows. Keep its file publication and loopback server real.
  Object.defineProperty(process, "execPath", { value: installed });
  await import("../proof-host.cjs");
} else if (process.argv[2] === "driver") {
  const [, , , root, id, mode, phase] = process.argv;
  if (
    root === undefined ||
    id === undefined ||
    mode === undefined ||
    phase === undefined
  )
    throw new Error("Missing preflight driver arguments");
  const originalOs = { ...os };
  mock.module("node:os", () => ({
    ...originalOs,
    platform: () => "win32",
    homedir: () => root,
  }));
  Object.defineProperty(process, "platform", { value: "win32" });
  process.env.SystemRoot = join(root, "windows");
  const shell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const tasklist = join(process.env.SystemRoot, "System32", "tasklist.exe");
  // This POSIX harness records Windows tool calls and uses a local shell
  // fixture. The real drive-qualified resolver has its own tests.
  mock.module("@traycer/protocol/config/windows-process-tools", () => ({
    windowsProcessToolPath: (tool: "tasklist" | "powershell") =>
      tool === "tasklist" ? tasklist : shell,
  }));
  mkdirSync(dirname(shell), { recursive: true });
  writeFileSync(
    shell,
    `#!/bin/sh
printf '%s' '${startedAt}'
`,
    { mode: 0o700 },
  );
  const staged = join(root, "staged-build.exe");
  const live = join(root, "traycer.exe");
  const task = `\\Traycer\\Host-Dev-Restoreproof-${id}`;
  const taskXml = join(root, "task.xml");
  let runtime: ChildProcess | null = null;
  const instances = new Map<number, ChildProcess>();
  const retired: Promise<void>[] = [];
  const retire = (): void => {
    const child = runtime;
    if (child === null) return;
    runtime = null;
    if (child.exitCode !== null || child.signalCode !== null) return;
    retired.push(
      new Promise<void>((resolve) => child.once("close", () => resolve())),
    );
    child.kill();
  };
  const matches = (left: string[], right: string[]): boolean =>
    left.length === right.length &&
    left.every((value, i) => value === right[i]);
  mock.module("node:child_process", () => ({
    ...native,
    spawnSync: (command: string, args: string[]) => {
      let stdout = "";
      if (
        basename(command).toLowerCase() === "whoami.exe" &&
        args[0] === "/user"
      ) {
        stdout = '"preflight","S-1-5-21-100-200-300-1001"';
      } else if (
        (command === live || command === staged) &&
        args[0] === "--version"
      ) {
        stdout = readFileSync(command, "utf8");
      } else if (basename(command).toLowerCase() === "powershell.exe") {
        const action = args[args.indexOf("-Action") + 1];
        if (action === "register") readFileSync(taskXml);
        else throw new Error("Unexpected fixture task operation");
      } else {
        throw new Error(`Unexpected synchronous proof process ${command}`);
      }
      return { status: 0, stdout, stderr: "" };
    },
    spawn: (command: string, args: string[]) => {
      const starting = matches(args, commands.serviceStart);
      if (command !== live || (!starting && !matches(args, commands.restart)))
        throw new Error(`Unexpected proof CLI process ${command}`);
      retire();
      const installed = readFileSync(
        join(root, "fixture-runtime.path"),
        "utf8",
      );
      runtime = native.spawn(bun, [self, "runtime", installed], {
        stdio: "inherit",
      });
      if (runtime.pid === undefined)
        throw new Error("Missing fixture runtime PID");
      instances.set(runtime.pid, runtime);
      const events: Record<string, string>[] = starting
        ? []
        : [
            {
              type: "progress",
              stage: "windows-restart-helper-parent-fallback",
            },
          ];
      events.push({ type: "result", status: "ok" });
      const lines =
        events.map((event) => JSON.stringify(event)).join("\n") + "\n";
      return native.spawn(
        bun,
        ["-e", `process.stdout.write(${JSON.stringify(lines)})`],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
    },
    execFile: (
      command: string,
      args: string[],
      options: ExecFileOptions,
      callback: Parameters<typeof childProcess.execFile>[3],
    ) => {
      let stdout: string;
      if (command === "powershell" && options.env?.TRAYCER_TASK_NAME === task) {
        stdout = Buffer.from(
          readFileSync(taskXml, "utf16le").replace(/^\uFEFF/u, ""),
          "utf8",
        ).toString("base64");
      } else if (command === tasklist) {
        const pid = Number(
          args.find((arg) => arg.startsWith("PID eq "))?.slice(7),
        );
        const child = instances.get(pid);
        if (child === undefined)
          throw new Error(`Unexpected fixture PID query ${pid}`);
        stdout =
          child.exitCode === null && child.signalCode === null
            ? `"fixture.exe","${pid}"`
            : "INFO: No tasks are running which match the specified criteria.";
      } else if (
        command === shell &&
        [...instances.keys()].some((pid) =>
          args.some((arg) => arg.includes(String(pid))),
        )
      ) {
        stdout = startedAt;
      } else {
        throw new Error(`Unexpected asynchronous proof process ${command}`);
      }
      return native.execFile(
        bun,
        ["-e", `process.stdout.write(${JSON.stringify(stdout)})`],
        options,
        callback,
      );
    },
  }));
  process.argv = [
    bun,
    self,
    "--root",
    root,
    "--task",
    task,
    "--mode",
    mode,
    "--cli",
    staged,
    "--case",
    phase,
  ];
  try {
    const { proofRun } = await import("./restore-proof");
    await proofRun;
  } finally {
    retire();
    await Promise.all(retired);
  }
} else {
  const workspace = mkdtempSync(
    join(os.tmpdir(), "traycer-restoration-driver-"),
  );
  try {
    for (const mode of ["Logon", "Boot"]) {
      const id = randomUUID().replaceAll("-", "");
      const root = join(workspace, `traycer-win-restore-${id}`);
      await Bun.write(join(root, "fixture.id"), id);
      writeFileSync(join(root, "staged-build.exe"), "1.5.0");
      writeFileSync(join(root, "traycer-live.exe"), "1.4.0");
      writeFileSync(
        join(root, "traycer-win-restore-test-host.exe"),
        "disposable proof-host image",
      );
      for (const phase of mode === "Boot"
        ? ["prepare", "in-job"]
        : ["in-job"]) {
        native.execFileSync(bun, [self, "driver", root, id, mode, phase], {
          env: {
            HOME: root, // home-use HOME child restoration driver startup
            USERPROFILE: root, // home-use USERPROFILE child restoration driver startup
            TMPDIR: os.tmpdir(),
          },
          stdio: "inherit",
          timeout: 20_000,
        });
      }
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
