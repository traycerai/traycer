import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// In addition to the per-file temporary home, require local mocks across
// src. Real PID metadata can trigger a host restart, and real paths let
// the command write to the host home. A global PID mock would also
// replace the module in tests of PID metadata itself.

const SRC_ROOT = resolve(__dirname, "..", "..");

function testFilesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules") continue;
      found.push(...testFilesUnder(path));
    } else if (name.endsWith(".test.ts") && path !== __filename) {
      // This file names the command in prose and never executes it.
      found.push(path);
    }
  }
  return found;
}

// Both the command and its runner can reach activation checks. Accept
// local PID metadata mocks at either import depth.
const EXECUTES = ["buildHostUpdateCommand(", "runHostUpdate("];

// Registration tests can execute the command through parseAsync. A bare
// argv literal also matches inert fixtures and command lookups.
const EXECUTES_VIA_ARGV = /parseAsync\([^)]*"host",\s*"update"/s;

// A file that mocks - or stubs out - the module under test never executes the
// real thing. A `vi.spyOn(module, "buildHostUpdateCommand")` counts: it
// replaces the command factory for the whole test just as a module mock does,
// which is how the argv-contract suite parses real `host update` invocations
// without running one.
const MOCKS_ENTRY_POINT =
  /vi\.mock\(\s*["'](?:\.\.\/)*(?:commands\/)?host-update["']|vi\.mock\(\s*["'](?:\.\.\/)*(?:host\/)?update-run["']|\.spyOn\([^,]+,\s*["']buildHostUpdateCommand["']\)/;

const MOCKS_PID_METADATA =
  /vi\.mock\(\s*["'](?:\.\.\/)+(?:host\/)?pid-metadata["']/;

// The SECOND hazard class, and a different one: the pid-metadata mock
// isolates a READ, and nothing about it isolates a WRITE. `host update` on
// the executor takes a real attempt lock, reads and writes a real attempt
// record, and publishes a real dispatch ACK - all under
// `hostHomeDir(environment)`, which no per-module mock intercepts because
// only the PATHS decide where a write lands. A unit test was observed
// publishing the developer's own `~/.traycer/host/update-dispatch-ack.json`
// exactly this way.
const MOCKS_PATHS = /vi\.mock\(\s*["'](?:\.\.\/)+store\/paths["']/;

/** Reaches the real command, by either name or argv, without stubbing it. */
function executesHostUpdate(source: string): boolean {
  const reaches =
    EXECUTES.some((marker) => source.includes(marker)) ||
    EXECUTES_VIA_ARGV.test(source);
  return reaches && !MOCKS_ENTRY_POINT.test(source);
}

describe("every test that executes host update mocks host/pid-metadata", () => {
  it("no test file under src runs the real command against the real pid.json", () => {
    const offenders = testFilesUnder(SRC_ROOT)
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return executesHostUpdate(source) && !MOCKS_PID_METADATA.test(source);
      })
      .map((path) => relative(SRC_ROOT, path));
    expect(offenders).toEqual([]);
  });

  it("no test file under src runs the real command against the real host home", () => {
    const offenders = testFilesUnder(SRC_ROOT)
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return executesHostUpdate(source) && !MOCKS_PATHS.test(source);
      })
      .map((path) => relative(SRC_ROOT, path));
    expect(offenders).toEqual([]);
  });

  it("the gate sees the files it guards", () => {
    // Pin all three entry points so an empty scan cannot pass.
    const guarded = testFilesUnder(SRC_ROOT)
      .filter((path) => {
        const source = readFileSync(path, "utf8");
        return (
          EXECUTES.some((marker) => source.includes(marker)) ||
          EXECUTES_VIA_ARGV.test(source)
        );
      })
      .map((path) => relative(SRC_ROOT, path));
    expect(guarded).toContain(join("host", "__tests__", "update-run.test.ts"));
    expect(guarded).toContain(
      join("commands", "__tests__", "host-update-dispatch-ack-guard.test.ts"),
    );
    // ...and the argv caller, which neither of the two function markers sees.
    expect(guarded).toContain(
      join("commands", "__tests__", "cli-entrypoint-registration.test.ts"),
    );
  });
});
