import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  realpathSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";

function runProbes(suffix, pattern) {
  const repo = resolve(import.meta.dirname, "../..");
  const scratch = mkdtempSync(resolve(tmpdir(), "traycer-teardown-"));
  const caller = resolve(scratch, "caller");
  const shared = resolve(scratch, "shared");
  const config = resolve(scratch, "probe.config.mjs");
  try {
    mkdirSync(caller);
    mkdirSync(shared);
    writeFileSync(
      config,
      `import cli from ${JSON.stringify(resolve(repo, "clients/traycer-cli/vitest.config.ts").replaceAll("\\", "/"))};
      export default {
        resolve: cli.resolve,
        test: {
          include: ["*.${suffix}.mjs"],
          isolate: false,
          setupFiles: ${JSON.stringify(["test-worker-environment.ts", "bind-run-root.ts"].map((file) => resolve(repo, "scripts", file)))},
          provide: { traycerRunRoot: ${JSON.stringify(realpathSync.native(shared))}, roots: ${JSON.stringify({ caller, shared })} },
          sequence: {
            setupFiles: "list",
            sequencer: class {
              sort(files) {
                return files.sort((a, b) => a.moduleId.localeCompare(b.moduleId));
              }
            }
          }
        }
      };`,
    );
    const result = spawnSync(
      process.execPath,
      [
        resolve(repo, "node_modules/vitest/vitest.mjs"),
        "run",
        "--root",
        "fixtures/cli-private-home",
        "--config",
        config,
        "--pool",
        "forks",
        "--maxWorkers=1",
        "--fsModuleCachePath",
        resolve(scratch, "cache"),
        "--testNamePattern",
        pattern,
        `.${suffix}.mjs`,
      ],
      {
        cwd: import.meta.dirname,
        env: {
          HOME: caller, // home-use HOME child synthetic teardown caller
          USERPROFILE: caller, // home-use USERPROFILE child synthetic teardown caller
          TMPDIR: shared,
          TEMP: shared,
          TMP: shared,
          XDG_CACHE_HOME: resolve(scratch, "xdg-cache"),
          XDG_DATA_HOME: resolve(scratch, "xdg-data"),
          NO_COLOR: "1",
        },
        encoding: "utf8",
        timeout: 45_000,
        windowsHide: true,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    for (const root of [caller, shared]) {
      if (suffix === "probe") {
        expect(readdirSync(resolve(root, ".traycer/host"))).toEqual([
          "sentinel",
        ]);
      } else {
        expect(readdirSync(root)).not.toContain(".traycer");
      }
    }
    if (suffix === "service") expect(readdirSync(shared)).toContain("checked");
    expect(
      readdirSync(shared).filter((name) => name.startsWith("traycer-home-")),
    ).toEqual([]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

it("isolates teardown cases from a prior worker mock and the caller", () => {
  runProbes("probe", ".*");
}, 60_000);

it("keeps service credentials private after a desktop launch apply in the same worker", () => {
  runProbes(
    "service",
    "a launch apply re-run|linux, job absent.*host service status issues",
  );
}, 60_000);
