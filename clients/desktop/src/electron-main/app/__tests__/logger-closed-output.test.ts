// @vitest-environment node

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

// A real child process prints through the real logger to real pipes, and the
// test closes the reading end of them, as a closed terminal does.

const appDirectory = fileURLToPath(new URL("../", import.meta.url));
const mainTsconfig = fileURLToPath(
  new URL("../../../../tsconfig.main.json", import.meta.url),
);
const UNRELATED_FAULT = "an unrelated fault";
const FIRST_LINES = [1, 2, 3];
const LAST_LINES = [4, 5, 6];
const ALL_LINES = [...FIRST_LINES, ...LAST_LINES];

type OutputName = "stdout" | "stderr";

/**
 * What the child waits for before it answers: the error of each output that is
 * about to fail, and the write of each one still open. A closed output whose
 * error has come is in neither, as a write there need not ever finish.
 */
interface Outputs {
  readonly failing: readonly OutputName[];
  readonly open: readonly OutputName[];
}

type Command =
  | {
      readonly kind: "log";
      readonly lines: readonly number[];
      readonly outputs: Outputs;
    }
  | { readonly kind: "throw" }
  | { readonly kind: "exit" };

const readySchema = z.literal("ready");
const thrownSchema = z.literal("thrown");
/** How often the lines of one `log` command were written to each output. */
const writesSchema = z.object({ stdout: z.number(), stderr: z.number() });
type Writes = z.infer<typeof writesSchema>;

// `errorMonitor` sees a stream's error without handling it, so an error the app
// leaves unheard still becomes an uncaught exception here. The child waits with
// callbacks only: the endless loop this guards against never lets a promise
// continue.
const CHILD_SOURCE = `
  import { errorMonitor } from "node:events";
  import { installGlobalErrorHandlers } from "./crash-reporter";
  import { initLogger, log } from "./logger";

  initLogger();
  installGlobalErrorHandlers();

  process.on("message", (command) => {
    if (command.kind === "exit") process.exit(0);
    if (command.kind === "throw") {
      process.on("uncaughtException", (error) => {
        if (error.message === ${JSON.stringify(UNRELATED_FAULT)}) process.send("thrown");
      });
      setImmediate(() => {
        throw new Error(${JSON.stringify(UNRELATED_FAULT)});
      });
      return;
    }
    const { failing, open } = command.outputs;
    // One more than the streams, for the lines themselves.
    let waiting = failing.length + open.length + 1;
    const writes = { stdout: 0, stderr: 0 };
    const done = () => {
      waiting -= 1;
      if (waiting === 0) process.send(writes);
    };
    for (const name of failing) process[name].once(errorMonitor, done);
    const counted = ["stdout", "stderr"].map((name) => {
      const stream = process[name];
      const write = stream.write;
      stream.write = (...args) => {
        writes[name] += 1;
        return write.apply(stream, args);
      };
      return () => {
        stream.write = write;
      };
    });
    for (const line of command.lines) {
      log.info("info line " + line);
      log.error("error line " + line);
    }
    for (const restore of counted) restore();
    for (const name of open) process[name].write("", done);
    done();
  });
  process.send("ready");
`;

/** Electron and Sentry exist only inside the app; the logger needs one path. */
const ELECTRON_STUB = `
  module.exports = {
    app: { getPath: () => process.argv[2], getVersion: () => "0.0.0" },
  };
`;

let buildDirectory: string;
let bundle: string;
let runDirectory: string | null = null;
let child: ChildProcess | null = null;

beforeAll(async () => {
  buildDirectory = await mkdtemp(join(tmpdir(), "traycer-closed-output-"));
  bundle = join(buildDirectory, "child.cjs");
  // Outside Electron, electron-log takes the app's name from the nearest
  // package.json to the script, and writes no file without one.
  await writeFile(
    join(buildDirectory, "package.json"),
    JSON.stringify({ name: "closed-output-child", version: "0.0.0" }),
  );
  await build({
    stdin: { contents: CHILD_SOURCE, resolveDir: appDirectory, loader: "ts" },
    bundle: true,
    platform: "node",
    format: "cjs",
    tsconfig: mainTsconfig,
    outfile: bundle,
    logLevel: "silent",
    plugins: [
      {
        name: "stub-app-only-modules",
        setup(plugin) {
          plugin.onResolve({ filter: /^(electron|@sentry\/.+)$/ }, (args) => ({
            path: args.path,
            namespace: "stub",
          }));
          plugin.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: ELECTRON_STUB,
            loader: "js",
          }));
        },
      },
    ],
  });
});

afterEach(async () => {
  if (child !== null && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  child = null;
  if (runDirectory !== null) {
    await rm(runDirectory, { recursive: true, force: true });
  }
  runDirectory = null;
});

afterAll(async () => {
  await rm(buildDirectory, { recursive: true, force: true });
});

interface LoggingApp {
  /** Closes the reading end, so the app's next write there fails. */
  close(output: OutputName): Promise<void>;
  log(lines: readonly number[], outputs: Outputs): Promise<Writes>;
  throwUnrelatedFault(): Promise<void>;
  /** Ends the app and returns everything it left behind. */
  exit(): Promise<{
    readonly stdout: string;
    readonly stderr: string;
    readonly file: string;
  }>;
}

async function startLoggingApp(): Promise<LoggingApp> {
  const directory = await mkdtemp(join(tmpdir(), "traycer-closed-output-run-"));
  runDirectory = directory;
  const started = spawn(process.execPath, [bundle, directory], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      HOME: directory, // home-use HOME child desktop logger subprocess
      USERPROFILE: directory, // home-use USERPROFILE child desktop logger subprocess
      APPDATA: directory,
      XDG_CONFIG_HOME: directory,
      SYSTEMROOT: process.env.SYSTEMROOT,
    },
  });
  child = started;
  const { stdout, stderr } = started;
  if (stdout === null || stderr === null) {
    throw new Error("The child has no output pipes");
  }
  const read = { stdout: "", stderr: "" };
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    read.stdout += chunk;
  });
  stderr.setEncoding("utf8").on("data", (chunk: string) => {
    read.stderr += chunk;
  });
  const closed = once(started, "close");

  function reply<T>(schema: z.ZodType<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const onMessage = (message: unknown): void => {
        started.off("exit", onExit);
        const parsed = schema.safeParse(message);
        if (parsed.success) resolve(parsed.data);
        else reject(parsed.error);
      };
      const onExit = (): void => {
        started.off("message", onMessage);
        reject(new Error("The child ended before it replied"));
      };
      started.once("message", onMessage);
      started.once("exit", onExit);
    });
  }

  function ask<T>(command: Command, schema: z.ZodType<T>): Promise<T> {
    const answered = reply(schema);
    started.send(command);
    return answered;
  }

  await reply(readySchema);
  return {
    async close(output) {
      const stream = output === "stdout" ? stdout : stderr;
      const streamClosed = once(stream, "close");
      stream.destroy();
      await streamClosed;
    },
    log: (lines, outputs) => ask({ kind: "log", lines, outputs }, writesSchema),
    async throwUnrelatedFault() {
      await ask({ kind: "throw" }, thrownSchema);
    },
    async exit() {
      started.send({ kind: "exit" } satisfies Command);
      await closed;
      const file = await readFile(
        join(directory, "traycer-desktop.log"),
        "utf8",
      );
      return { ...read, file };
    },
  };
}

/** The file's entries, each with the lines `util.inspect` continued it over. */
function entries(file: string): string[] {
  return file.split(/^(?=\[\d{4}-)/m);
}

function loggedLines(text: string, level: "info" | "error"): number[] {
  return Array.from(
    text.matchAll(new RegExp(`${level} line (\\d+)`, "g")),
    (match) => Number(match[1]),
  );
}

function expectEveryLineAndOneClosedNotice(
  file: string,
  outputs: readonly OutputName[],
): void {
  expect(loggedLines(file, "info")).toEqual(ALL_LINES);
  expect(loggedLines(file, "error")).toEqual(ALL_LINES);
  const notices = entries(file).filter((entry) =>
    entry.includes("output closed"),
  );
  expect(
    notices.map((entry) => /output: '(\w+)'/.exec(entry)?.[1]).sort(),
  ).toEqual([...outputs].sort());
  for (const notice of notices) expect(notice).toContain("EPIPE");
  expect(
    entries(file).filter(
      (entry) => entry.includes("uncaughtException") && entry.includes("EPIPE"),
    ),
  ).toEqual([]);
}

describe("printing to an output whose reader has gone", () => {
  it("keeps the log file whole, and still reports other faults, with both outputs closed", async () => {
    const app = await startLoggingApp();
    await app.close("stdout");
    await app.close("stderr");

    await app.log(FIRST_LINES, { failing: ["stdout", "stderr"], open: [] });
    const lastWrites = await app.log(LAST_LINES, { failing: [], open: [] });
    await app.throwUnrelatedFault();
    const { file } = await app.exit();

    expectEveryLineAndOneClosedNotice(file, ["stdout", "stderr"]);
    expect(lastWrites).toEqual({ stdout: 0, stderr: 0 });
    expect(
      entries(file).filter(
        (entry) =>
          entry.includes("uncaughtException") &&
          entry.includes(UNRELATED_FAULT),
      ),
    ).toHaveLength(1);
  });

  it.each<{
    closed: OutputName;
    open: OutputName;
    openLevel: "info" | "error";
  }>([
    { closed: "stderr", open: "stdout", openLevel: "info" },
    { closed: "stdout", open: "stderr", openLevel: "error" },
  ])(
    "keeps printing to $open with only $closed closed",
    async ({ closed, open, openLevel }) => {
      const app = await startLoggingApp();
      await app.close(closed);

      await app.log(FIRST_LINES, { failing: [closed], open: [open] });
      const lastWrites = await app.log(LAST_LINES, {
        failing: [],
        open: [open],
      });
      const output = await app.exit();

      expect(loggedLines(output[open], openLevel)).toEqual(ALL_LINES);
      expectEveryLineAndOneClosedNotice(output.file, [closed]);
      expect(lastWrites).toEqual({ [closed]: 0, [open]: LAST_LINES.length });
    },
  );
});
