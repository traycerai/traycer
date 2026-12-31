import { useHome } from "../../scripts/test-home";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os"; // home-use homedir read worker isolation checks
import { join } from "node:path";
import { afterAll, afterEach } from "vitest";

// Pin the home directory to a private temp dir for every test file, BEFORE
// the file - or anything it imports - is evaluated. The same guard as
// `clients/traycer-cli/vitest.setup.ts`, which has the full rationale.
//
// This package reaches `~/.traycer` too: the bearer source reads
// `~/.traycer/cli/credentials` (`auth/bearer-source.ts`), and the protocol
// path helpers it imports resolve the host home and the update lock from
// `os.homedir()`. The suite's per-test isolation nests inside the verified file home.
// Keep the first home across file/module resets without trusting an inherited
// environment marker or exposing it to children and assertion diffs.
const originalHomeKey = Symbol.for("traycer.vitest.originalHome");
const previousHome: unknown = Reflect.get(process, originalHomeKey);
const originalHome =
  typeof previousHome === "string" ? previousHome : homedir(); // home-use homedir read initial worker home
Reflect.set(process, originalHomeKey, originalHome);
const testHome = mkdtempSync(join(tmpdir(), "traycer-shared-test-home-"));
useHome(testHome);
const redirectedHome = homedir(); // home-use homedir read verify file sandbox
if (redirectedHome !== testHome || redirectedHome === originalHome) {
  throw new Error(
    "vitest.setup: os.homedir() does not resolve to this file's temp home - refusing to run a suite against the developer's home",
  );
}

afterEach(() => {
  // A test that restores a HOME it captured before this file ran would put
  // the rest of the file back on the developer's home.
  const currentHome = homedir(); // home-use homedir read detect leaked restoration
  if (currentHome === originalHome) {
    throw new Error(
      "vitest.setup: a test put os.homedir() back on the developer's home",
    );
  }
});

afterAll(() => {
  rmSync(testHome, { recursive: true, force: true });
});
