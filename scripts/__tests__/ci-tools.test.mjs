// `download` in scripts/ci-tools.cjs: which failed reads it repeats. It runs in
// a child whose only `curl` is a fake that records each call, and whose waits
// are recorded instead of slept.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";

const CI_TOOLS = fileURLToPath(new URL("../ci-tools.cjs", import.meta.url));
const PAYLOAD = "locked tool bytes";
const ENTRY = {
  name: "fixture",
  version: "1.0.0",
  sha256: createHash("sha256").update(PAYLOAD).digest("hex"),
  upstreamUrl: "https://upstream.example.test/releases/tool.tar.gz",
};
const OBJECT_KEY = "tools/fixture/1.0.0/tool.tar.gz";
const MIRROR = "https://mirror.example.test";
const CURL_STDERR = "curl-stderr-marker";

// `http` is what curl prints for `%{http_code}` and `exit` its exit status.
const SERVED = { exit: 0, http: "200", body: PAYLOAD };
const UNAVAILABLE = { exit: 22, http: "503" };

const FAKE_CURL = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const calls = path.join(__dirname, "calls.jsonl");
const seen = fs.existsSync(calls)
  ? fs.readFileSync(calls, "utf8").trim().split("\\n").length
  : 0;
fs.appendFileSync(calls, JSON.stringify(args) + "\\n");
const answers = require("./answers.json");
const answer = answers[Math.min(seen, answers.length - 1)];
if (answer.body !== undefined) {
  fs.writeFileSync(args[args.indexOf("--output") + 1], answer.body);
}
process.stderr.write("curl: ${CURL_STDERR}\\n");
if (args.includes("--write-out")) {
  const format = args[args.indexOf("--write-out") + 1];
  process.stdout.write(format.replace("%{http_code}", answer.http));
}
process.exitCode = answer.exit;
`;

/** Runs one `download`; each curl call takes the next answer, the last repeats. */
function download(answers, mirror) {
  const directory = mkdtempSync(join(tmpdir(), "ci-tools-download-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const file = (name) => join(directory, name);
  const destination = file("tool.tar.gz");

  writeFileSync(file("curl"), FAKE_CURL);
  chmodSync(file("curl"), 0o755);
  writeFileSync(file("answers.json"), JSON.stringify(answers));
  writeFileSync(
    file("record-waits.cjs"),
    `const fs = require("node:fs");
Atomics.wait = (_array, _index, _value, milliseconds) => {
  fs.appendFileSync(${JSON.stringify(file("waits"))}, milliseconds + "\\n");
  return "timed-out";
};
`,
  );
  writeFileSync(
    file("run.cjs"),
    `const { download } = require(${JSON.stringify(CI_TOOLS)});
try {
  console.log("source=" + download(${JSON.stringify(ENTRY)}, ${JSON.stringify(destination)}, ${JSON.stringify(mirror)}));
} catch (error) {
  console.log("threw=" + error.message);
  // As Node prints it uncaught, with any cause.
  console.log(require("node:util").inspect(error));
}
`,
  );

  const run = spawnSync(
    process.execPath,
    ["--require", file("record-waits.cjs"), file("run.cjs")],
    { env: { PATH: directory }, encoding: "utf8", timeout: 30_000 },
  );
  expect(run.status, run.stderr).toBe(0);

  const lines = (name) =>
    existsSync(file(name))
      ? readFileSync(file(name), "utf8").trim().split("\n")
      : [];
  return {
    output: `${run.stdout}${run.stderr}`,
    urls: lines("calls.jsonl").map((line) => {
      const args = JSON.parse(line);
      return args[args.indexOf("--url") + 1];
    }),
    waits: lines("waits").map((milliseconds) => Number(milliseconds) / 1000),
    saved: existsSync(destination) ? readFileSync(destination, "utf8") : null,
  };
}

// The fake curl is a shebang script, which Windows does not execute.
describe.skipIf(process.platform === "win32")("ci-tools download", () => {
  it.each([
    ["an upstream 503", UNAVAILABLE],
    ["a broken upstream connection", { exit: 56, http: "000" }],
  ])("reads upstream again after %s", (_name, failure) => {
    const result = download([failure, SERVED], null);

    expect(result.urls).toEqual([ENTRY.upstreamUrl, ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([2]);
    expect(result.saved).toBe(PAYLOAD);
  });

  it("gives up on a persistent upstream 503 after four reads, printing none of curl's stderr", () => {
    const result = download([UNAVAILABLE], null);

    expect(result.urls).toEqual(Array(4).fill(ENTRY.upstreamUrl));
    expect(result.waits).toEqual([2, 5, 10]);
    expect(result.output).toContain(
      `threw=Both origins failed for ${OBJECT_KEY}`,
    );
    expect(result.output).not.toContain(CURL_STDERR);
    expect(result.saved).toBeNull();
  });

  it.each([
    ["a 404", { exit: 22, http: "404" }],
    ["a timeout", { exit: 28, http: "000" }],
    ["a digest mismatch", { exit: 0, http: "200", body: "other bytes" }],
  ])("reads upstream once on %s", (_name, failure) => {
    const result = download([failure, SERVED], null);

    expect(result.urls).toEqual([ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([]);
    expect(result.output).toContain(
      `threw=Both origins failed for ${OBJECT_KEY}`,
    );
    expect(result.saved).toBeNull();
  });

  it("goes from a mirror 503 straight to upstream", () => {
    const result = download([UNAVAILABLE, SERVED], MIRROR);

    expect(result.urls).toEqual([`${MIRROR}/${OBJECT_KEY}`, ENTRY.upstreamUrl]);
    expect(result.waits).toEqual([]);
    expect(result.saved).toBe(PAYLOAD);
  });
});
