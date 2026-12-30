"use strict";

// Run with Node, a C compiler and Node headers. No Electron or app data needed.
// Load an older image with a slow destructor, as with libuv in the framework.
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");

const dir = mkdtempSync(join(tmpdir(), "exit-deadline-"));
const headers = join(dirname(process.execPath), "../include/node");

function build(name, source) {
  const flags =
    process.platform === "darwin"
      ? ["-bundle", "-undefined", "dynamic_lookup"]
      : ["-shared", "-fPIC"];
  execFileSync(
    "cc",
    [
      ...flags,
      "-DNAPI_VERSION=8",
      "-I",
      headers,
      source,
      "-o",
      join(dir, name),
    ],
    { stdio: "inherit" },
  );
}

function run(label, code) {
  const start = performance.now();
  const result = spawnSync(process.execPath, ["-e", code], {
    cwd: dir,
    env: {},
    encoding: "utf8",
    timeout: 20000,
    killSignal: "SIGKILL",
  });
  if (result.error) throw result.error;
  const elapsed = performance.now() - start;
  const seconds = (elapsed / 1000).toFixed(1);
  console.log(label, seconds + "s", result.signal ?? result.status);
  assert.equal(result.stderr, "");
  return { ...result, elapsed };
}

try {
  const fixture = join(dir, "slow.c");
  writeFileSync(
    fixture,
    `
#include <node_api.h>
#include <time.h>
#include <errno.h>
#include <unistd.h>

__attribute__((destructor)) static void slow_join(void) {
  write(1, "joining", 7);
  struct timespec left = {14, 0};
  while (nanosleep(&left, &left) && errno == EINTR) {}
  write(1, "finished", 8);
}

NAPI_MODULE_INIT() { return exports; }
`,
  );
  build("slow.node", fixture);
  build("exit_deadline.node", join(__dirname, "exit_deadline.c"));

  const stuck = 'require("./slow.node");';
  const guard = 'require("./exit_deadline.node").register();';
  assert.equal(run("clean", guard + "process.exitCode = 7;").status, 7);
  const control = run("without guard", stuck);
  assert.equal(control.status, 0);
  assert.equal(control.stdout, "joiningfinished");
  const guarded = run("with guard", stuck + guard);
  assert.ok(guarded.elapsed >= 9900, "deadline fired early");
  assert.equal(guarded.stdout, "joining");
  assert.equal(guarded.signal, "SIGALRM");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
