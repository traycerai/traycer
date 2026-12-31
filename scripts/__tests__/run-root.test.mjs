import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { expect, it, vi, onTestFinished } from "vitest";

function launch(spawn, scratch, args) {
  const caller = join(scratch, "caller");
  return spawn(process.execPath, args, {
    env: {
      HOME: caller, // home-use HOME child synthetic launch
      USERPROFILE: caller, // home-use USERPROFILE child synthetic launch
      TMPDIR: scratch,
      TEMP: scratch,
      TMP: scratch,
      XDG_DATA_HOME: join(scratch, "data"),
      XDG_CACHE_HOME: join(scratch, "cache-home"),
      NO_COLOR: "1",
    },
    encoding: "utf8",
    windowsHide: true,
    timeout: 45000,
  });
}
function fixture() {
  const scratch = mkdtempSync(join(tmpdir(), "guard-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
  mkdirSync(join(scratch, "caller"));
  return scratch;
}
const modes = [
  "forks isolated",
  "threads isolated",
  "forks shared",
  "threads shared",
  "vmThreads shared",
  "vmForks shared",
];
it.each([
  ["forks", "isolated", "boundary"],
  ...modes.flatMap((mode) =>
    ["caller", "nested"].map((kind) => [...mode.split(" "), kind]),
  ),
])(
  "%s %s %s",
  (pool, isolation, kind) => {
    const scratch = fixture();
    const result = launch(spawnSync, scratch, [
      join(import.meta.dirname, "fixtures/run-root/launch.mjs"),
      pool,
      isolation,
      kind,
      scratch,
    ]);
    const caller = join(scratch, "caller");
    expect(existsSync(join(caller, ".traycer/host/marker"))).toBe(false);
    if (kind !== "boundary") expect(readdirSync(caller)).toEqual([]);
    expect(result.error).toBeUndefined();
    const output = result.stdout + result.stderr;
    expect(result.status, output).toBe(0);
    expect(output).toContain(kind === "boundary" ? "18 passed" : "1 passed");
  },
  60000,
);

it("a bundled child resolves its own home without worker state", () => {
  const scratch = fixture();
  const file = join(scratch, "child.cjs");
  buildSync({
    stdin: {
      contents:
        'import { traycerDataRoot } from "./protocol/src/config/data-root"; if(Object.hasOwn(globalThis,"__vitest_worker__"))process.exit(2);process.stdout.write(traycerDataRoot());',
      resolveDir: join(import.meta.dirname, "../.."),
    },
    platform: "node",
    bundle: true,
    outfile: file,
  });
  const fake = vi.fn();
  launch(fake, scratch, [file]);
  const caller = join(scratch, "caller");
  expect(fake).toHaveBeenCalledWith(
    process.execPath,
    [file],
    expect.objectContaining({
      env: expect.objectContaining({
        HOME: caller, // home-use HOME child launch assertion
        USERPROFILE: caller, // home-use USERPROFILE child launch assertion
      }),
    }),
  );
  const result = launch(spawnSync, scratch, [file]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe(join(caller, ".traycer"));
});

it("refuses a slash-rooted home on the current Windows drive", () => {
  const { outputFiles } = buildSync({
    entryPoints: [
      join(import.meta.dirname, "../../protocol/src/config/worker-path.ts"),
    ],
    platform: "node",
    format: "cjs",
    write: false,
  });
  const module = { exports: {} };
  const builtins = {
    path: { ...win32, resolve: (path) => win32.resolve("C:\\", path) },
    fs: { lstatSync: () => ({}), realpathSync: { native: (path) => path } },
  };
  runInNewContext(outputFiles[0].text, {
    module,
    process: { getBuiltinModule: (name) => builtins[name] },
    __vitest_worker__: { providedContext: { traycerRunRoot: "C:\\run" } },
  });
  const { checkWorkerPath } = module.exports;
  expect(checkWorkerPath("/run/home")).toBe("/run/home");
  expect(() => checkWorkerPath("/Users/me/.traycer")).toThrow(
    "Run the tests from inside the package.",
  );
});
