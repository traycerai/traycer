"use strict";

// Run with Node, a C compiler and Node headers. No Electron or app data needed.
// Load an older image with a slow destructor, as with libuv in the framework.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const { text } = require("node:stream/consumers");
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

async function run(label, code) {
  const start = performance.now();
  const child = spawn(process.execPath, ["-e", code], {
    cwd: dir,
    env: {},
    timeout: 20000,
    killSignal: "SIGKILL",
  });
  const [[status, signal], stdout, stderr] = await Promise.all([
    once(child, "close"),
    text(child.stdout),
    text(child.stderr),
  ]);
  const elapsed = performance.now() - start;
  const seconds = (elapsed / 1000).toFixed(1);
  console.log(label, seconds + "s", signal ?? status);
  assert.equal(stderr, "");
  return { status, signal, stdout, elapsed };
}

async function main() {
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
  // The ten seconds must start in the exit handler, even when shutdown
  // takes longer than that after registration.
  const [clean, control, guarded] = await Promise.all([
    run(
      "clean after delay",
      guard + "setTimeout(() => { process.exitCode = 7; }, 11000);",
    ),
    run("without guard", stuck),
    run("with guard", stuck + guard),
  ]);
  assert.ok(clean.elapsed > 10000, "clean run must outlast the deadline");
  assert.equal(clean.status, 7);
  assert.equal(control.status, 0);
  assert.equal(control.stdout, "joiningfinished");
  assert.ok(guarded.elapsed >= 9900, "deadline fired early");
  assert.equal(guarded.stdout, "joining");
  assert.equal(guarded.signal, "SIGALRM");
}

process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
